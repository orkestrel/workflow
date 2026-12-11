import type {
	FlowPacerInterface,
	LifecycleEvent,
	LifecycleInterface,
	PhaseInterface,
	RunReadiness,
	SettlementResult,
	TaskActivity,
	TaskActivityInput,
	TaskInterface,
	WorkflowDefinition,
	WorkflowEntryInput,
	WorkflowInterface,
	WorkflowOptions,
	WorkflowPersistenceInterface,
	WorkflowRegistry,
	WorkflowResult,
	WorkflowRunnerEventMap,
	WorkflowRunnerInterface,
	WorkflowRunnerMountOptions,
	WorkflowRunOptions,
	WorkflowStorage,
} from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import type { BudgetInterface, TokenUsage } from '@orkestrel/budget'
import type { JSONValue, Result } from '@orkestrel/contract'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { PoolInterface, PoolOptions } from '@orkestrel/pool'
import type { QueueInterface } from '@orkestrel/queue'
import type { TimeoutInterface } from '@orkestrel/timeout'
import { createAbort, isAbortSignal, linkSignal } from '@orkestrel/abort'
import { isBudget } from '@orkestrel/budget'
import {
	attempt,
	errorToMessage,
	failure,
	isNonEmptyString,
	isNumber,
	isObject,
	optionalOption,
	pickDefined,
	preview,
	requiredOption,
	resolveOptionFields,
	resolveOptions,
	settle,
	success,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { createPool, isPoolError } from '@orkestrel/pool'
import { createQueue, isQueueError } from '@orkestrel/queue'
import { createTimeout, MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { UNBOUNDED_CONCURRENCY } from './constants.js'
import { silenceContract, workflowDefinitionContract } from './contracts.js'
import { WorkflowError } from './errors.js'
import {
	admitDefinition,
	admitHandlerValue,
	buildWorkflowOptionError,
	buildWorkflowOptionFields,
	computeRunReadiness,
	computeSweepEvent,
	computeTaskPath,
	definitionToSnapshot,
	matchesRetryable,
	matchesRunBounds,
	matchesTerminal,
	normalizeTaskFailure,
	rejectFailure,
	wrapPoolError,
	wrapQueueError,
} from './helpers.js'
import { TaskController } from './TaskController.js'
import {
	isClock,
	isEmitterErrorHandler,
	isEmitterHooks,
	isFlowPacer,
	isLifecycle,
	isWorkflow,
	isWorkflowRegistry,
} from './validators.js'
import { Workflow } from './Workflow.js'

/**
 * Represents the shell that runs a live workflow tree: phases in order, the tasks of each phase
 * concurrent through one `@orkestrel/queue` queue, one lease per attempt from one
 * `@orkestrel/pool` pool, and every decision taken from the runner's {@link LifecycleInterface}.
 *
 * @remarks
 * A run passes through four parts, and each part keeps one rule:
 * - **Admission.** The `execute` method builds or takes the tree, reads the `RUN_ADMISSIONS`
 *   subject from its snapshot, the bounds, and the runner's held runs and budgets, and rejects with
 *   the code the table names. An admitted run arms its `timeout` deadline, starts its `budget`
 *   handle, folds both with the caller `signal` into one run signal, and waits on the run queue; a
 *   bound that fires while the run waits settles the run with the `stopped` status at once.
 * - **Attempts.** Each phase queue runs with `retries: 0` and `timeout: 0` options; the runner
 *   launches each attempt through the `TASK_TRANSITIONS` table, arms its deadline and its silence
 *   window, parks on the gates, leases inside the queue attempt over the attempt signal, and
 *   settles through the `ATTEMPT_SETTLEMENTS` table. An attempt applies its settlement only while the task's
 *   `attempts` count still equals its own, and a handler that settles first keeps its outcome.
 * - **Abort handles.** The run handle parents each phase handle, which parents each task handle,
 *   which parents each attempt handle: a bail aborts the phase, and a task `stop` or `skip` event
 *   aborts that task alone.
 * - **Errors.** A queue or pool failure crossing the boundary rejects the run as a
 *   {@link WorkflowError} carrying it as the `cause` property; a handler error is recorded
 *   verbatim as the task failure; an abort settles the run with the `stopped` status and the
 *   `execute` call resolves.
 *
 * @typeParam TResource - The pooled resource each attempt leases
 * @param options - The {@link WorkflowRunnerMountOptions} bag, with every default applied
 * @throws Thrown when a field is missing, malformed, or unknown, when the `storage` field is
 * present, or when the pool or the run queue refuses an option, as a `SCHEDULE`
 * {@link WorkflowError}
 *
 * @example
 * ```ts
 * // RELEASE_DEFINITION: a workflow definition whose one task names the `compile` behavior
 * const runner = new WorkflowRunner({
 * 	pacer: createFlowPacer(),
 * 	lifecycle: createLifecycle(),
 * 	now: () => 1_700_000_000_000,
 * 	pool: { create: () => 'connection' },
 * 	functions: { compile: (controller) => controller.resource },
 * })
 * const result = await runner.execute(RELEASE_DEFINITION)
 * result.status // 'completed'
 * ```
 */
export class WorkflowRunner<TResource> implements WorkflowRunnerInterface {
	readonly #pacer: FlowPacerInterface
	readonly #functions: WorkflowRegistry<TResource>
	readonly #lifecycle: LifecycleInterface
	readonly #now: () => number
	readonly #runs = new Map<string, WorkflowInterface>()
	readonly #deferreds = new Map<WorkflowInterface, PromiseWithResolvers<WorkflowResult>>()
	readonly #dispatched = new Map<WorkflowInterface, Promise<void>>()
	readonly #signals = new Map<WorkflowInterface, AbortSignal>()
	readonly #timeouts = new Map<WorkflowInterface, TimeoutInterface>()
	readonly #budgets = new Map<WorkflowInterface, BudgetInterface<TokenUsage>>()
	// Each run key is written once, by its first fault, and never replaced, so it is a memo.
	readonly #faults = new Map<WorkflowInterface, unknown>()
	readonly #persistences = new Map<WorkflowInterface, WorkflowPersistenceInterface>()
	readonly #queues = new Map<
		PhaseInterface,
		QueueInterface<TaskInterface, LifecycleEvent | undefined>
	>()
	readonly #aborts = new Map<WorkflowInterface | PhaseInterface | TaskInterface, AbortInterface>()
	readonly #launches = new Map<TaskInterface, Promise<unknown>>()
	readonly #detaches = new Map<WorkflowInterface | PhaseInterface | TaskInterface, () => void>()
	#destroying: Promise<void> | undefined
	readonly #emitter: Emitter<WorkflowRunnerEventMap>
	readonly #pool: PoolInterface<TResource>
	readonly #queue: QueueInterface<string, void>

	constructor(options: WorkflowRunnerMountOptions<TResource>) {
		const resolved = resolveOptionFields(
			options,
			{
				on: optionalOption(isEmitterHooks<WorkflowRunnerEventMap>),
				error: optionalOption(isEmitterErrorHandler),
				pacer: requiredOption(isFlowPacer),
				// A registry guard checks callability only, so the guard names the resource its handlers read.
				functions: requiredOption((value): value is WorkflowRegistry<TResource> =>
					isWorkflowRegistry(value),
				),
				storage: optionalOption((value): value is WorkflowStorage => isObject(value)),
				lifecycle: requiredOption(isLifecycle),
				concurrency: optionalOption(isNumber),
				owner: optionalOption(isNonEmptyString),
				now: requiredOption(isClock),
				// The pool checks its own option bag, so this guard checks the outer shape only.
				pool: requiredOption((value): value is PoolOptions<TResource> => isObject(value)),
			},
			{
				door: 'new WorkflowRunner',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new WorkflowRunner', fault),
			},
		)
		if (resolved.storage !== undefined) {
			throw new WorkflowError(
				'new WorkflowRunner refused the options.storage field: durable runs are not wired in this version; omit options.storage',
				{ code: 'SCHEDULE', context: { door: 'new WorkflowRunner', option: 'storage' } },
			)
		}
		this.#pacer = resolved.pacer
		this.#functions = resolved.functions
		this.#lifecycle = resolved.lifecycle
		this.#now = resolved.now
		const queue = attempt(() =>
			createQueue<string, void>({
				handler: this.#dispatch.bind(this),
				concurrency: resolved.concurrency ?? UNBOUNDED_CONCURRENCY,
			}),
		)
		if (!queue.success) throw isQueueError(queue.error) ? wrapQueueError(queue.error) : queue.error
		const pool = attempt(() => createPool(resolved.pool))
		if (!pool.success) {
			void queue.value.destroy()
			throw isPoolError(pool.error) ? wrapPoolError(pool.error) : pool.error
		}
		this.#emitter = new Emitter<WorkflowRunnerEventMap>(
			pickDefined({ on: resolved.on, error: resolved.error }),
		)
		this.#queue = queue.value
		this.#pool = pool.value
	}

	get emitter(): EmitterInterface<WorkflowRunnerEventMap> {
		return this.#emitter
	}

	/**
	 * Runs a workflow to its terminal {@link WorkflowResult}, as
	 * {@link WorkflowRunnerInterface.execute} states.
	 *
	 * @remarks
	 * An aborted attempt settles at the abort, but its lease returns only when its handler settles,
	 * so a handler that ignores its signal keeps its lease, and runs outside the phase
	 * `concurrency` count, until it settles.
	 *
	 * A run that settles early while it waits on a capped run queue keeps its workflow id held
	 * until the queue reaches its entry, so an `execute` call for that id in the meantime rejects
	 * with the `CLAIM` code by the `runAdmission-7` rule.
	 */
	execute(definition: WorkflowDefinition, options?: WorkflowRunOptions): Promise<WorkflowResult>
	execute(
		workflow: WorkflowInterface,
		options?: Omit<WorkflowRunOptions, keyof WorkflowOptions>,
	): Promise<WorkflowResult>
	execute(
		subject: WorkflowDefinition | WorkflowInterface,
		options?: WorkflowRunOptions,
	): Promise<WorkflowResult> {
		return rejectFailure(attempt(() => this.#admit(subject, options)))
	}

	restore(): Promise<readonly WorkflowResult[]> {
		return Promise.resolve([])
	}

	destroy(): Promise<void> {
		if (this.#destroying !== undefined) return this.#destroying
		// Publishing first lets a listener the teardown abort triggers read the same barrier.
		const barrier = Promise.withResolvers<void>()
		this.#destroying = barrier.promise
		void this.#teardown().then(barrier.resolve, barrier.reject)
		return barrier.promise
	}

	// Aborts runs before the run queue's cleanup, so each in-flight run drains and settles with the `stopped` status.
	async #teardown(): Promise<void> {
		for (const abort of this.#aborts.values()) abort.abort()
		const queueOutcome = await settle(() => this.#queue.destroy())
		await Promise.allSettled(Array.from(this.#deferreds.values(), (deferred) => deferred.promise))
		const poolOutcome = await settle(() => this.#pool.destroy())
		this.#emitter.destroy()
		if (!queueOutcome.success && !poolOutcome.success) {
			throw new WorkflowError('WorkflowRunner.destroy failed in the run queue and in the pool', {
				code: 'SCHEDULE',
				cause: new AggregateError(
					[queueOutcome.error, poolOutcome.error],
					'Run queue and pool teardown',
				),
				context: pickDefined({
					queue: isQueueError(queueOutcome.error) ? queueOutcome.error.code : undefined,
					pool: isPoolError(poolOutcome.error) ? poolOutcome.error.code : undefined,
				}),
			})
		}
		if (!queueOutcome.success) {
			throw isQueueError(queueOutcome.error)
				? wrapQueueError(queueOutcome.error)
				: queueOutcome.error
		}
		if (!poolOutcome.success) {
			throw isPoolError(poolOutcome.error) ? wrapPoolError(poolOutcome.error) : poolOutcome.error
		}
	}

	#admit(
		subject: WorkflowDefinition | WorkflowInterface,
		options: WorkflowRunOptions | undefined,
	): Promise<WorkflowResult> {
		const resolved = resolveOptions(
			options,
			{
				...buildWorkflowOptionFields(silenceContract.is),
				signal: optionalOption(isAbortSignal),
				timeout: optionalOption(isNumber),
				budget: optionalOption((value): value is BudgetInterface<TokenUsage> => isBudget(value)),
			},
			{
				door: 'WorkflowRunner.execute',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'WorkflowRunner.execute', fault),
			},
		)
		const workflow = isWorkflow(subject) ? subject : this.#build(subject, resolved)
		const snapshot = workflow.snapshot()
		const { signal, timeout, budget } = resolved
		const holder = Array.from(this.#budgets).find(([, held]) => held === budget)?.[0]
		const tree = computeRunReadiness(
			snapshot,
			workflow.destroyed || this.#destroying !== undefined,
			Object.keys(this.#functions),
		)
		const valid = matchesRunBounds(snapshot, timeout, MAX_TIMEOUT_MS) && holder === undefined
		const admission = this.#lifecycle.admit({
			tree,
			valid,
			claim: this.#runs.has(workflow.id) ? 'lost' : 'claimed',
			// A budget at its ceiling aborts on its `start` call, so it reads as a bound that already fired.
			aborted:
				signal?.aborted === true || budget?.signal.aborted === true || budget?.exhausted === true,
		})
		if (!admission.admitted) {
			throw new WorkflowError(this.#describe(workflow, admission.rule, tree, valid, holder), {
				code: admission.code ?? 'INVARIANT',
				context: pickDefined({
					workflow: workflow.id,
					rule: admission.rule,
					tree,
					holder: holder?.id,
				}),
			})
		}
		const run = createAbort({ id: workflow.id })
		const deadline =
			timeout === undefined ? undefined : createTimeout({ id: workflow.id, ms: timeout })
		// Each bound arms a fresh signal on its `start` call, so the fold reads the signals after it.
		deadline?.start()
		budget?.start()
		const folded = linkSignal(
			linkSignal(linkSignal(run.signal, signal), deadline?.signal),
			budget?.signal,
		)
		const deferred = Promise.withResolvers<WorkflowResult>()
		this.#runs.set(workflow.id, workflow)
		this.#deferreds.set(workflow, deferred)
		this.#aborts.set(workflow, run)
		this.#signals.set(workflow, folded)
		if (deadline !== undefined) this.#timeouts.set(workflow, deadline)
		if (budget !== undefined) this.#budgets.set(workflow, budget)
		this.#watch(workflow, folded)
		this.#record(workflow, { event: 'execute', path: [], snapshot })
		this.#emitter.emit('start', workflow)
		if (admission.stopped) {
			this.#stop(workflow)
			this.#runs.delete(workflow.id)
			return deferred.promise
		}
		const enqueued = rejectFailure(
			attempt(() => this.#queue.enqueue(workflow.id, { id: workflow.id })),
		)
		void enqueued.then(this.#leave.bind(this, workflow), this.#evict.bind(this, workflow))
		return deferred.promise
	}

	// Names the refused field, the rule, and what a run admits, so one message carries the remedy.
	#describe(
		workflow: WorkflowInterface,
		rule: string,
		tree: RunReadiness,
		valid: boolean,
		holder: WorkflowInterface | undefined,
	): string {
		const subject = `Run of workflow ${preview(workflow.id)} is refused by rule ${rule}`
		if (tree === 'destroyed') {
			return `${subject}: the workflow or this runner is destroyed; run an undestroyed tree on a runner whose destroy method was not called`
		}
		if (tree === 'running' || tree === 'terminal') {
			return `${subject}: the tree status is ${preview(workflow.status)}; run a tree whose status is 'pending'`
		}
		if (tree === 'empty') {
			return `${subject}: no phases[].tasks list holds a task; add a task to a phase`
		}
		if (tree === 'unresolved') {
			return `${subject}: a phases[].tasks[].behavior field names no registered behavior; name one of ${preview(Object.keys(this.#functions))} or omit the field`
		}
		if (holder !== undefined) {
			return `${subject}: the options.budget handle ${preview(this.#budgets.get(holder)?.id)} is held by in-flight run ${preview(holder.id)}; pass a budget no in-flight run holds`
		}
		if (!valid) {
			return `${subject}: options.timeout or a phases[].concurrency, phases[].tasks[].timeout, or phases[].tasks[].retries field is out of range; pass a timeout integer from 1 through ${MAX_TIMEOUT_MS}, a positive safe integer concurrency, and a non-negative safe integer retries`
		}
		return `${subject}: an in-flight run of this runner holds workflow id ${preview(workflow.id)}; run another workflow id or execute again after that run settles`
	}

	// Builds the tree as `createWorkflow` does, over the runner's evaluator and clock.
	#build(
		input: WorkflowDefinition,
		options: Omit<WorkflowRunOptions, 'signal' | 'timeout' | 'budget'>,
	): WorkflowInterface {
		const definition = admitDefinition(
			workflowDefinitionContract,
			input,
			'SCHEDULE',
			'Workflow definition',
		)
		if (!definition.success) throw definition.error
		const { on, error, phases, silence } = options
		return new Workflow(definitionToSnapshot(definition.value, this.#now(), options.bail), {
			...pickDefined({ on, error, phases, silence }),
			lifecycle: this.#lifecycle,
			now: this.#now,
		})
	}

	#watch(workflow: WorkflowInterface, folded: AbortSignal): void {
		const abort = this.#abort.bind(this, workflow)
		const pause = this.#pace.bind(this, workflow, 'pause')
		const resume = this.#pace.bind(this, workflow, 'resume')
		const stop = this.#stop.bind(this, workflow)
		workflow.emitter.on('stop', abort)
		workflow.emitter.on('skip', abort)
		workflow.emitter.on('pause', pause)
		workflow.emitter.on('resume', resume)
		folded.addEventListener('abort', stop, { once: true })
		this.#detaches.set(workflow, () => {
			workflow.emitter.off('stop', abort)
			workflow.emitter.off('skip', abort)
			workflow.emitter.off('pause', pause)
			workflow.emitter.off('resume', resume)
			folded.removeEventListener('abort', stop)
		})
	}

	#detach(entity: WorkflowInterface | PhaseInterface | TaskInterface): void {
		this.#detaches.get(entity)?.()
		this.#detaches.delete(entity)
	}

	// Aborts the entity's handle, which every handle under it descends from, and each phase queue it covers.
	#abort(entity: WorkflowInterface | PhaseInterface | TaskInterface): void {
		this.#aborts.get(entity)?.abort()
		for (const [phase, queue] of this.#queues) {
			if (phase === entity || phase.workflow === entity) {
				void queue.abort().then(undefined, this.#fault.bind(this, phase.workflow))
			}
		}
	}

	#pace(workflow: WorkflowInterface, event: 'pause' | 'resume'): void {
		this.#record(workflow, { event, path: [] })
		for (const phase of this.#queues.keys()) {
			if (phase.workflow === workflow) this.#hold(phase)
		}
	}

	#hold(phase: PhaseInterface): void {
		const queue = this.#queues.get(phase)
		if (queue === undefined) return
		if (phase.workflow.paused || phase.paused) queue.pause()
		else queue.resume()
	}

	// Forces the workflow to the `stopped` status and aborts its phase queues; a run the run queue still holds settles here.
	#stop(workflow: WorkflowInterface): void {
		if (!this.#signals.has(workflow)) return
		if (!matchesTerminal(workflow.status)) {
			workflow.stop()
			this.#record(workflow, { event: 'stop', path: [] })
		}
		this.#abort(workflow)
		if (!this.#dispatched.has(workflow)) {
			this.#finish(workflow)
			this.#settle(workflow)
		}
	}

	// Records the first fault of a live run, wrapped when a queue or a pool raised it, and aborts the run.
	#fault(workflow: WorkflowInterface, error: unknown): void {
		if (!this.#deferreds.has(workflow) || this.#faults.has(workflow)) return
		const wrapped = isQueueError(error) ? wrapQueueError(error) : error
		this.#faults.set(workflow, isPoolError(wrapped) ? wrapPoolError(wrapped) : wrapped)
		this.#aborts.get(workflow)?.abort(error)
	}

	#dispatch(id: string): Promise<void> {
		const workflow = this.#runs.get(id)
		// A run a bound settled while it waited holds no deferred, so its entry does nothing.
		if (workflow === undefined || !this.#deferreds.has(workflow)) return Promise.resolve()
		const dispatch = this.#advance(workflow, 0).then(
			this.#finish.bind(this, workflow),
			this.#crash.bind(this, workflow),
		)
		this.#dispatched.set(workflow, dispatch)
		return dispatch
	}

	// Settles a run after the run queue releases its id, so the caller can run that id again.
	#leave(workflow: WorkflowInterface): void {
		this.#runs.delete(workflow.id)
		this.#settle(workflow)
	}

	// Settles a run whose run-queue entry rejected: after its phase loop when dispatched, else at once.
	#evict(workflow: WorkflowInterface, error: unknown): void {
		this.#runs.delete(workflow.id)
		const dispatch = this.#dispatched.get(workflow)
		if (dispatch !== undefined) {
			void dispatch.then(this.#settle.bind(this, workflow))
			return
		}
		if (this.#destroying === undefined) this.#fault(workflow, error)
		this.#abort(workflow)
		this.#finish(workflow)
		this.#settle(workflow)
	}

	#crash(workflow: WorkflowInterface, error: unknown): void {
		this.#fault(workflow, error)
		this.#finish(workflow)
	}

	#finish(workflow: WorkflowInterface): void {
		if (!this.#signals.has(workflow)) return
		this.#sweep(workflow, workflow.phases.phases())
		this.#detach(workflow)
		this.#timeouts.get(workflow)?.clear()
		this.#timeouts.delete(workflow)
		this.#signals.delete(workflow)
		this.#aborts.delete(workflow)
		this.#budgets.delete(workflow)
		this.#finalize(workflow)
	}

	#settle(workflow: WorkflowInterface): void {
		const deferred = this.#deferreds.get(workflow)
		if (deferred === undefined) return
		this.#deferreds.delete(workflow)
		this.#dispatched.delete(workflow)
		if (this.#faults.has(workflow)) {
			const fault = this.#faults.get(workflow)
			this.#faults.delete(workflow)
			deferred.reject(fault)
			return
		}
		const result: WorkflowResult = Object.freeze({
			workflow,
			status: workflow.status,
			results: workflow.results(),
		})
		deferred.resolve(result)
		this.#emitter.emit('finish', result)
	}

	// Re-reads the live phase list at each boundary, so an accepted append runs in the same run.
	#advance(workflow: WorkflowInterface, index: number): Promise<void> {
		const signal = this.#signals.get(workflow)
		const phase = workflow.phases.phases()[index]
		if (
			signal === undefined ||
			signal.aborted ||
			phase === undefined ||
			matchesTerminal(workflow.status)
		) {
			return Promise.resolve()
		}
		const boundary =
			index === 0
				? Promise.resolve()
				: this.#pacer.yield({ signal }).catch(this.#absorb.bind(this, signal))
		return boundary
			.then(this.#start.bind(this, workflow, phase, signal))
			.then(this.#advance.bind(this, workflow, index + 1))
	}

	// Drops a pacer rejection the run abort caused; any other rejection faults the run.
	#absorb(signal: AbortSignal, error: unknown): void {
		if (!signal.aborted) throw error
	}

	#start(workflow: WorkflowInterface, phase: PhaseInterface, signal: AbortSignal): Promise<void> {
		if (signal.aborted || matchesTerminal(phase.status)) return Promise.resolve()
		const tasks = phase.tasks.tasks()
		// A phase with no task derives the `pending` status forever, so the runner moves it through the `skip` row.
		if (tasks.length === 0) {
			const transition = this.#lifecycle.transition({
				from: phase.status,
				event: 'skip',
				retryable: false,
			})
			if (transition.accepted) {
				phase.skip()
				this.#record(workflow, { event: 'skip', path: [phase.id], rule: transition.rule })
			}
			return Promise.resolve()
		}
		const construction = attempt(() =>
			createQueue<TaskInterface, LifecycleEvent | undefined>({
				handler: this.#conduct.bind(this),
				concurrency: phase.concurrency ?? UNBOUNDED_CONCURRENCY,
				retries: 0,
				timeout: 0,
			}),
		)
		if (!construction.success) return Promise.reject(construction.error)
		const queue = construction.value
		if (workflow.paused || phase.paused) queue.pause()
		this.#queues.set(phase, queue)
		this.#aborts.set(phase, createAbort({ id: `${workflow.id}/${phase.id}`, signal }))
		const hold = this.#hold.bind(this, phase)
		const abort = this.#abort.bind(this, phase)
		const append = this.#append.bind(this, phase)
		phase.emitter.on('pause', hold)
		phase.emitter.on('resume', hold)
		phase.emitter.on('stop', abort)
		phase.emitter.on('skip', abort)
		phase.emitter.on('add', append)
		this.#detaches.set(phase, () => {
			phase.emitter.off('pause', hold)
			phase.emitter.off('resume', hold)
			phase.emitter.off('stop', abort)
			phase.emitter.off('skip', abort)
			phase.emitter.off('add', append)
		})
		for (const task of tasks) {
			if (task.status === 'pending') void this.#launch(phase, task)
		}
		return this.#drain(phase).then(this.#conclude.bind(this, phase))
	}

	#append(phase: PhaseInterface, task: TaskInterface): void {
		if (task.status === 'pending' && this.#queues.has(phase)) void this.#launch(phase, task)
	}

	#drain(phase: PhaseInterface): Promise<void> {
		const chains = phase.tasks.tasks().flatMap((task) => {
			const chain = this.#launches.get(task)
			return chain === undefined ? [] : [chain]
		})
		if (chains.length === 0) return Promise.resolve()
		return Promise.allSettled(chains).then(this.#drain.bind(this, phase))
	}

	#conclude(phase: PhaseInterface): Promise<void> {
		const queue = this.#queues.get(phase)
		this.#detach(phase)
		this.#queues.delete(phase)
		this.#aborts.get(phase)?.abort()
		this.#aborts.delete(phase)
		this.#sweep(phase.workflow, [phase])
		return queue === undefined ? Promise.resolve() : queue.destroy()
	}

	// Registers the task handle at the first launch, so every retry of the task shares it.
	#launch(phase: PhaseInterface, task: TaskInterface): Promise<unknown> {
		const queue = this.#queues.get(phase)
		const parent = this.#aborts.get(phase)
		if (queue === undefined || parent === undefined) return Promise.resolve()
		const first = !this.#launches.has(task)
		if (first) {
			this.#aborts.set(
				task,
				createAbort({ id: `${phase.workflow.id}/${phase.id}/${task.id}`, signal: parent.signal }),
			)
			const abort = this.#abort.bind(this, task)
			task.emitter.on('stop', abort)
			task.emitter.on('skip', abort)
			this.#detaches.set(task, () => {
				task.emitter.off('stop', abort)
				task.emitter.off('skip', abort)
			})
		}
		const chain = rejectFailure(
			attempt(() => queue.enqueue(task, { id: `${task.id}:${task.attempts + 1}` })),
		).then(this.#relaunch.bind(this, phase, task), this.#forfeit.bind(this, task))
		if (first) this.#launches.set(task, chain)
		return chain
	}

	#relaunch(
		phase: PhaseInterface,
		task: TaskInterface,
		event: LifecycleEvent | undefined,
	): Promise<unknown> | undefined {
		if (event === 'start') return this.#launch(phase, task)
		this.#drop(task)
		return undefined
	}

	// A queue refusal under an aborted task handle is an unparked entry; anything else is a fault.
	#forfeit(task: TaskInterface, error: unknown): void {
		if (!isQueueError(error) || this.#aborts.get(task)?.aborted !== true) {
			this.#fault(task.workflow, error)
		}
		this.#drop(task)
	}

	#drop(task: TaskInterface): void {
		this.#detach(task)
		this.#aborts.delete(task)
		this.#launches.delete(task)
	}

	async #conduct(task: TaskInterface): Promise<LifecycleEvent | undefined> {
		const abort = this.#aborts.get(task)
		if (abort === undefined || abort.aborted || matchesTerminal(task.status)) return undefined
		const transition = this.#lifecycle.transition({
			from: task.status,
			event: 'start',
			retryable: matchesRetryable(task.attempts, task.retries),
		})
		if (!transition.accepted) {
			throw new WorkflowError(
				`Task ${preview(task.id)} refuses attempt ${task.attempts + 1} by rule ${transition.rule} while ${preview(task.status)}; a task launches only from a status the TASK_TRANSITIONS table admits`,
				{ code: 'INVARIANT', context: { task: task.id, rule: transition.rule } },
			)
		}
		task.start()
		const ordinal = task.attempts
		this.#record(task.workflow, {
			event: 'start',
			path: computeTaskPath(task),
			attempt: ordinal,
			rule: transition.rule,
		})
		const handle = createAbort({ id: `${abort.id}:${ordinal}`, signal: abort.signal })
		const deadline =
			task.timeout === undefined
				? undefined
				: createTimeout({ id: `${abort.id}:${ordinal}`, ms: task.timeout, signal: handle.signal })
		const signal = linkSignal(handle.signal, deadline?.signal)
		const silence =
			task.silence === undefined
				? undefined
				: createTimeout({ id: `${abort.id}:${ordinal}:silence`, ms: task.silence, signal })
		const arm = this.#arm.bind(this, silence, task.lapse.bind(task))
		task.emitter.on('report', arm)
		task.emitter.on('pulse', arm)
		deadline?.start()
		arm()
		try {
			const handled = await this.#lease(task, ordinal, signal)
			if (task.attempts !== ordinal) return undefined
			// A handler that settled first keeps its outcome, so a later sibling bail cannot change it.
			const settlement = this.#lifecycle.settle({
				aborted: handled === undefined && abort.aborted,
				expired: handled === undefined && deadline?.expired === true,
				rejected: handled === undefined || !handled.success,
				retryable: matchesRetryable(task.attempts, task.retries),
			})
			return this.#apply(task, settlement, handled ?? failure(signal.reason))
		} finally {
			task.emitter.off('report', arm)
			task.emitter.off('pulse', arm)
			silence?.clear()
			handle.abort()
			deadline?.clear()
		}
	}

	// Parks on the gates before leasing, so a paused task holds no resource, and returns the lease
	// when the handler's own promise settles, so the `pool.max` bound counts every live handler.
	async #lease(
		task: TaskInterface,
		ordinal: number,
		signal: AbortSignal,
	): Promise<Result<JSONValue, unknown> | undefined> {
		const options = {
			signal,
			task,
			attempt: ordinal,
			results: task.workflow.results.bind(task.workflow),
			report: this.#report.bind(this, task, ordinal, signal),
			pulse: this.#pulse.bind(this, task, ordinal, signal),
		}
		await new TaskController({ ...options, resource: undefined }).wait()
		if (signal.aborted) return undefined
		const lease = await settle(() => this.#pool.acquire(signal))
		if (!lease.success) {
			if (signal.aborted) return undefined
			throw lease.error
		}
		const release = lease.value.release.bind(lease.value)
		const controller = new TaskController<TResource>({ ...options, resource: lease.value.value })
		const invoked = this.#invoke(task.behavior, controller)
		void invoked.then(release)
		return this.#race(invoked, signal)
	}

	// Resolves the `undefined` value when the signal aborts before the handler settles.
	#race(
		invoked: Promise<Result<JSONValue, unknown>>,
		signal: AbortSignal,
	): Promise<Result<JSONValue, unknown> | undefined> {
		const abandon = Promise.withResolvers<undefined>()
		if (signal.aborted) abandon.resolve(undefined)
		else signal.addEventListener('abort', this.#abandon.bind(this, abandon), { once: true })
		return Promise.race([invoked, abandon.promise])
	}

	#abandon(abandon: PromiseWithResolvers<undefined>): void {
		abandon.resolve(undefined)
	}

	#invoke(
		behavior: string | undefined,
		controller: TaskController<TResource>,
	): Promise<Result<JSONValue, unknown>> {
		if (behavior === undefined) return Promise.resolve(success(null))
		const handler = Object.hasOwn(this.#functions, behavior) ? this.#functions[behavior] : undefined
		if (handler === undefined) {
			return Promise.resolve(
				failure(
					new WorkflowError(
						`Behavior ${preview(behavior)} is not registered in the options.functions registry; register it there or name one of ${preview(Object.keys(this.#functions))}`,
						{ code: 'TRANSITION', context: { behavior } },
					),
				),
			)
		}
		return rejectFailure(attempt(() => Promise.resolve(handler(controller)))).then(
			(value) => admitHandlerValue(value, controller.task.id, controller.attempt),
			failure,
		)
	}

	#report(
		task: TaskInterface,
		ordinal: number,
		signal: AbortSignal,
		input: TaskActivityInput,
	): Result<TaskActivity, WorkflowError> {
		if (signal.aborted || task.attempts !== ordinal) {
			return failure(
				new WorkflowError(
					`Attempt ${ordinal} of task ${preview(task.id)} no longer owns the task, because its signal aborted or attempt ${task.attempts} started; report only from the attempt that holds the task`,
					{ code: 'TRANSITION', context: { task: task.id, attempt: ordinal } },
				),
			)
		}
		return task.report(input)
	}

	#pulse(task: TaskInterface, ordinal: number, signal: AbortSignal): boolean {
		if (signal.aborted || task.attempts !== ordinal) return false
		return task.pulse()
	}

	// Arms or re-arms the window; an expiry installs a fresh signal, so the lapse registers again.
	#arm(silence: TimeoutInterface | undefined, lapse: () => void): void {
		if (silence === undefined) return
		silence.start()
		silence.signal.addEventListener('abort', lapse, { once: true })
	}

	#apply(
		task: TaskInterface,
		settlement: SettlementResult,
		outcome: Result<JSONValue, unknown>,
	): LifecycleEvent | undefined {
		const { event } = settlement
		const transition = this.#lifecycle.transition({
			from: task.status,
			event,
			retryable: matchesRetryable(task.attempts, task.retries),
		})
		if (!transition.accepted) return undefined
		// The next attempt launches through the same table from the phase queue.
		if (event === 'start') return event
		if (event === 'complete' && outcome.success) task.complete(outcome.value)
		else if (event === 'fail') {
			task.fail(
				normalizeTaskFailure({
					origin: settlement.origin ?? 'handler',
					message:
						settlement.origin === 'timeout' || outcome.success
							? `Attempt ${task.attempts} of task ${preview(task.id)} passed its ${task.timeout ?? 0} ms deadline`
							: errorToMessage(outcome.error),
				}),
			)
		}
		this.#enact(task, event, transition.rule)
		if (event === 'fail' && task.phase.bail) this.#abort(task.phase)
		return event
	}

	// Settles each task no attempt holds: a running task as an aborted attempt, a pending one by its cause.
	#sweep(workflow: WorkflowInterface, phases: readonly PhaseInterface[]): void {
		for (const task of phases.flatMap((phase) => phase.tasks.tasks())) {
			if (this.#launches.has(task)) continue
			const event =
				task.status === 'running'
					? this.#lifecycle.settle({
							aborted: true,
							expired: false,
							rejected: false,
							retryable: false,
						}).event
					: computeSweepEvent(workflow.status, task.phase.status)
			const transition = this.#lifecycle.transition({ from: task.status, event, retryable: false })
			if (transition.accepted) this.#enact(task, event, transition.rule)
		}
	}

	// Moves a task by `stop` or `skip` and records any accepted event with its result.
	#enact(task: TaskInterface, event: LifecycleEvent, rule: string): void {
		if (event === 'stop') task.stop()
		else if (event === 'skip') task.skip()
		this.#record(task.workflow, {
			event,
			path: computeTaskPath(task),
			rule,
			...pickDefined({ result: task.result }),
		})
	}

	#record(workflow: WorkflowInterface, entry: WorkflowEntryInput): void {
		const persistence = this.#persistences.get(workflow)
		if (persistence === undefined) return
		void persistence.record(entry).then(undefined, this.#fault.bind(this, workflow))
	}

	#finalize(workflow: WorkflowInterface): void {
		const persistence = this.#persistences.get(workflow)
		if (persistence === undefined) return
		this.#persistences.delete(workflow)
		const detach = persistence.detach.bind(persistence)
		void persistence.finalize().then(detach, detach)
	}
}
