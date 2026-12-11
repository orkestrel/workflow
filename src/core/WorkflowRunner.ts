import type {
	FlowPacerInterface,
	LifecycleEvent,
	LifecycleInterface,
	PhaseInterface,
	PhaseOptions,
	PooledWorkflowRunnerOptions,
	SettlementResult,
	TaskActivity,
	TaskActivityInput,
	TaskInterface,
	WorkflowDefinition,
	WorkflowEntryInput,
	WorkflowEventMap,
	WorkflowInterface,
	WorkflowOptions,
	WorkflowPersistenceInterface,
	WorkflowRegistry,
	WorkflowResult,
	WorkflowRunnerEventMap,
	WorkflowRunnerInterface,
	WorkflowRunOptions,
	WorkflowStorage,
} from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import type { BudgetInterface, TokenUsage } from '@orkestrel/budget'
import type { JSONValue, Result } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { PoolInterface, PoolOptions } from '@orkestrel/pool'
import type { QueueContext, QueueInterface } from '@orkestrel/queue'
import type { TimeoutInterface } from '@orkestrel/timeout'
import { createAbort, isAbortSignal } from '@orkestrel/abort'
import { isBudget } from '@orkestrel/budget'
import {
	attempt,
	errorToMessage,
	failure,
	isBoolean,
	isFunction,
	isJSONValue,
	isNonEmptyString,
	isNumber,
	isObject,
	isRecord,
	optionalOption,
	pickDefined,
	preview,
	requiredOption,
	resolveOptionFields,
	resolveOptions,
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
	buildWorkflowOptionError,
	computeRunReadiness,
	definitionToSnapshot,
	matchesRetryable,
	matchesRunBounds,
	matchesTerminal,
	normalizeTaskFailure,
	wrapPoolError,
	wrapQueueError,
} from './helpers.js'
import { TaskController } from './TaskController.js'
import { isClock, isFlowPacer, isLifecycle, isWorkflow, isWorkflowRegistry } from './validators.js'
import { Workflow } from './Workflow.js'

/**
 * Represents the shell that runs a live workflow tree: phases in order, the tasks of each phase
 * concurrent through one `@orkestrel/queue` queue, one lease per attempt from one
 * `@orkestrel/pool` pool, and every decision taken from the runner's {@link LifecycleInterface}.
 *
 * @remarks
 * - **Admission.** `execute` builds or takes the tree, reads the `RUN_ADMISSIONS` subject from
 *   its snapshot, the bounds, and the runner's held runs, and rejects with the code the table
 *   names. An admitted run arms its `timeout`, starts its `budget`, folds both with the caller
 *   `signal` into one run signal, and waits on the run queue.
 * - **Attempts.** Each phase queue runs with `retries: 0` and `timeout: 0`; the runner launches
 *   each attempt through `TASK_TRANSITIONS`, arms its deadline and silence timer, leases inside
 *   the queue attempt over the attempt signal, and settles through `ATTEMPT_SETTLEMENTS`. An
 *   attempt applies its settlement only while the task's `attempts` count still equals its own.
 * - **Abort handles.** The run handle parents each phase handle, which parents each task handle,
 *   which parents each attempt handle: a bail aborts the phase, and a task `stop` or `skip` aborts
 *   that task alone.
 * - **Errors.** A queue, pool, or timeout failure crossing the boundary rejects the run as a
 *   {@link WorkflowError} carrying it as `cause`; a handler error is recorded verbatim as the
 *   task failure; an abort settles the run `stopped` and `execute` resolves.
 * - **Persistence seam.** Every checkpoint calls one private method, which does nothing while no
 *   {@link WorkflowPersistenceInterface} is registered for the run.
 *
 * @typeParam TResource - The pooled resource each attempt leases
 * @param options - The {@link PooledWorkflowRunnerOptions} bag, with the `pacer`, `lifecycle`,
 * and `now` fields required
 * @throws Thrown when a field is missing, malformed, or unknown, when `storage` is present, or when
 * the pool or the run queue refuses an option, as a `SCHEDULE` {@link WorkflowError}
 *
 * @example
 * ```ts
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
	readonly #emitter: Emitter<WorkflowRunnerEventMap>
	readonly #pacer: FlowPacerInterface
	readonly #functions: WorkflowRegistry<TResource>
	readonly #lifecycle: LifecycleInterface
	readonly #now: () => number
	readonly #pool: PoolInterface<TResource>
	readonly #queue: QueueInterface<string, void>
	readonly #runs = new Map<string, WorkflowInterface>()
	readonly #deferreds = new Map<WorkflowInterface, PromiseWithResolvers<WorkflowResult>>()
	readonly #dispatched = new Set<WorkflowInterface>()
	readonly #aborts = new Map<WorkflowInterface, AbortInterface>()
	readonly #signals = new Map<WorkflowInterface, AbortSignal>()
	readonly #timeouts = new Map<WorkflowInterface, TimeoutInterface>()
	readonly #faults = new Map<WorkflowInterface, unknown>()
	readonly #persistences = new Map<WorkflowInterface, WorkflowPersistenceInterface>()
	readonly #queues = new Map<
		PhaseInterface,
		QueueInterface<TaskInterface, LifecycleEvent | undefined>
	>()
	readonly #phases = new Map<PhaseInterface, AbortInterface>()
	readonly #tasks = new Map<TaskInterface, AbortInterface>()
	readonly #launches = new Map<TaskInterface, Promise<unknown>>()
	readonly #silences = new Map<TaskInterface, TimeoutInterface>()
	readonly #detaches = new Map<WorkflowInterface | PhaseInterface | TaskInterface, () => void>()
	#destroying: Promise<void> | undefined

	constructor(options: PooledWorkflowRunnerOptions<TResource>) {
		const resolved = resolveOptionFields(
			options,
			{
				// A callback carries no checkable signature beyond callability; the substrates check the numbers.
				on: optionalOption((value): value is EmitterHooks<WorkflowRunnerEventMap> =>
					isObject(value),
				),
				error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
				pacer: requiredOption(isFlowPacer),
				functions: requiredOption((value): value is WorkflowRegistry<TResource> =>
					isWorkflowRegistry(value),
				),
				storage: optionalOption((value): value is WorkflowStorage => isObject(value)),
				lifecycle: requiredOption(isLifecycle),
				concurrency: optionalOption(isNumber),
				owner: optionalOption(isNonEmptyString),
				now: requiredOption(isClock),
				pool: requiredOption((value): value is PoolOptions<TResource> => isObject(value)),
			},
			{
				door: 'new WorkflowRunner',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new WorkflowRunner', fault),
			},
		)
		if (resolved.storage !== undefined) {
			throw new WorkflowError('Durable runs are not wired; omit the storage option', {
				code: 'SCHEDULE',
				context: { door: 'new WorkflowRunner' },
			})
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
		this.#queue = queue.value
		this.#pool = pool.value
		this.#emitter = new Emitter<WorkflowRunnerEventMap>(
			pickDefined({ on: resolved.on, error: resolved.error }),
		)
	}

	get emitter(): EmitterInterface<WorkflowRunnerEventMap> {
		return this.#emitter
	}

	execute(definition: WorkflowDefinition, options?: WorkflowRunOptions): Promise<WorkflowResult>
	execute(
		workflow: WorkflowInterface,
		options?: Omit<WorkflowRunOptions, keyof WorkflowOptions>,
	): Promise<WorkflowResult>
	execute(
		subject: WorkflowDefinition | WorkflowInterface,
		options?: WorkflowRunOptions,
	): Promise<WorkflowResult> {
		const admitted = attempt(() => this.#admit(subject, options))
		return admitted.success ? admitted.value : Promise.reject(admitted.error)
	}

	restore(): Promise<readonly WorkflowResult[]> {
		return Promise.resolve([])
	}

	destroy(): Promise<void> {
		if (this.#destroying !== undefined) return this.#destroying
		this.#destroying = this.#teardown()
		return this.#destroying
	}

	// Aborts runs before the run queue's cleanup, so each in-flight run drains and settles `stopped`.
	async #teardown(): Promise<void> {
		for (const abort of this.#aborts.values()) abort.abort()
		const queued = await this.#queue.destroy().then(
			() => undefined,
			(error: unknown) => failure(error),
		)
		await Promise.allSettled(Array.from(this.#deferreds.values(), (deferred) => deferred.promise))
		const pooled = await this.#pool.destroy().then(
			() => undefined,
			(error: unknown) => failure(error),
		)
		this.#emitter.destroy()
		if (queued !== undefined) {
			throw isQueueError(queued.error) ? wrapQueueError(queued.error) : queued.error
		}
		if (pooled !== undefined) {
			throw isPoolError(pooled.error) ? wrapPoolError(pooled.error) : pooled.error
		}
	}

	#admit(
		subject: WorkflowDefinition | WorkflowInterface,
		options: WorkflowRunOptions | undefined,
	): Promise<WorkflowResult> {
		const resolved = resolveOptions(
			options,
			{
				// A callback carries no checkable signature beyond callability; the tree admits each nested bag.
				on: optionalOption((value): value is EmitterHooks<WorkflowEventMap> => isObject(value)),
				bail: optionalOption(isBoolean),
				error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
				phases: optionalOption((value): value is Readonly<Record<string, PhaseOptions>> =>
					isRecord(value),
				),
				silence: optionalOption(silenceContract.is),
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
		const admission = this.#lifecycle.admit({
			tree: computeRunReadiness(
				snapshot,
				workflow.destroyed || this.#destroying !== undefined,
				Object.keys(this.#functions),
			),
			valid: matchesRunBounds(snapshot, timeout, MAX_TIMEOUT_MS),
			claim: this.#runs.has(workflow.id) ? 'lost' : 'claimed',
			// A budget at its ceiling aborts on `start`, so it reads as a bound that already fired.
			aborted:
				signal?.aborted === true || budget?.signal.aborted === true || budget?.exhausted === true,
		})
		if (!admission.admitted) {
			throw new WorkflowError(`Run of workflow ${preview(workflow.id)} is refused`, {
				code: admission.code ?? 'INVARIANT',
				context: { workflow: workflow.id, rule: admission.rule },
			})
		}
		const run = createAbort({ id: workflow.id })
		const deadline =
			timeout === undefined ? undefined : createTimeout({ id: workflow.id, ms: timeout })
		// Starting first folds the signal each bound arms on `start`, which can replace the one read earlier.
		deadline?.start()
		budget?.start()
		const folded = AbortSignal.any([
			run.signal,
			...(signal === undefined ? [] : [signal]),
			...(deadline === undefined ? [] : [deadline.signal]),
			...(budget === undefined ? [] : [budget.signal]),
		])
		const deferred = Promise.withResolvers<WorkflowResult>()
		this.#runs.set(workflow.id, workflow)
		this.#deferreds.set(workflow, deferred)
		this.#aborts.set(workflow, run)
		this.#signals.set(workflow, folded)
		if (deadline !== undefined) this.#timeouts.set(workflow, deadline)
		this.#watch(workflow)
		folded.addEventListener('abort', this.#halt.bind(this, workflow), { once: true })
		this.#persist(workflow, { event: 'execute', path: [], snapshot })
		this.#emitter.emit('start', workflow)
		if (admission.stopped) {
			this.#halt(workflow)
			this.#finish(workflow)
			return deferred.promise
		}
		const queued = attempt(() => this.#queue.enqueue(workflow.id, { id: workflow.id }))
		const entry = queued.success ? queued.value : Promise.reject(queued.error)
		void entry.catch(this.#unqueued.bind(this, workflow))
		return deferred.promise
	}

	// Mirrors `createWorkflow`, so a definition run builds its tree over the runner's evaluator and clock.
	#build(
		definition: WorkflowDefinition,
		options: Omit<WorkflowRunOptions, 'signal' | 'timeout' | 'budget'>,
	): WorkflowInterface {
		const admitted = admitDefinition(
			workflowDefinitionContract,
			definition,
			'SCHEDULE',
			'Workflow definition',
		)
		if (!admitted.success) throw admitted.error
		const { on, error, phases, silence } = options
		return new Workflow(definitionToSnapshot(admitted.value, this.#now(), options.bail), {
			...pickDefined({ on, error, phases, silence }),
			lifecycle: this.#lifecycle,
			now: this.#now,
		})
	}

	#watch(workflow: WorkflowInterface): void {
		const interrupt = this.#interrupt.bind(this, workflow)
		const pause = this.#pace.bind(this, workflow, 'pause')
		const resume = this.#pace.bind(this, workflow, 'resume')
		workflow.emitter.on('stop', interrupt)
		workflow.emitter.on('skip', interrupt)
		workflow.emitter.on('destroy', interrupt)
		workflow.emitter.on('pause', pause)
		workflow.emitter.on('resume', resume)
		this.#detaches.set(workflow, this.#unwatch.bind(this, workflow, interrupt, pause, resume))
	}

	#unwatch(
		workflow: WorkflowInterface,
		interrupt: () => void,
		pause: () => void,
		resume: () => void,
	): void {
		workflow.emitter.off('stop', interrupt)
		workflow.emitter.off('skip', interrupt)
		workflow.emitter.off('destroy', interrupt)
		workflow.emitter.off('pause', pause)
		workflow.emitter.off('resume', resume)
	}

	#interrupt(workflow: WorkflowInterface): void {
		this.#aborts.get(workflow)?.abort()
	}

	#pace(workflow: WorkflowInterface, event: 'pause' | 'resume'): void {
		this.#persist(workflow, { event, path: [] })
		for (const phase of this.#queues.keys()) {
			if (phase.workflow === workflow) this.#gate(phase)
		}
	}

	#gate(phase: PhaseInterface): void {
		const queue = this.#queues.get(phase)
		if (queue === undefined) return
		if (phase.workflow.paused || phase.paused) queue.pause()
		else queue.resume()
	}

	// Forces the workflow `stopped` and unparks each phase queue, so pending entries reject and drain.
	#halt(workflow: WorkflowInterface): void {
		if (!this.#signals.has(workflow)) return
		if (!matchesTerminal(workflow.status)) {
			workflow.stop()
			this.#persist(workflow, { event: 'stop', path: [] })
		}
		for (const [phase, queue] of this.#queues) {
			if (phase.workflow === workflow) {
				void queue.abort().then(undefined, this.#fault.bind(this, workflow))
			}
		}
	}

	#fault(workflow: WorkflowInterface, error: unknown): void {
		if (!this.#deferreds.has(workflow)) return
		if (!this.#faults.has(workflow)) this.#faults.set(workflow, error)
		this.#aborts.get(workflow)?.abort(error)
	}

	#dispatch(id: string): Promise<void> {
		const workflow = this.#runs.get(id)
		if (workflow === undefined || !this.#deferreds.has(workflow)) return Promise.resolve()
		this.#dispatched.add(workflow)
		return this.#phase(workflow, 0).then(
			this.#finish.bind(this, workflow),
			this.#crash.bind(this, workflow),
		)
	}

	// Settles a run the run queue refused before dispatch: `stopped` under destroy, else a fault.
	#unqueued(workflow: WorkflowInterface, error: unknown): void {
		if (this.#dispatched.has(workflow)) return
		if (this.#destroying === undefined) {
			this.#fault(workflow, isQueueError(error) ? wrapQueueError(error) : error)
		}
		this.#aborts.get(workflow)?.abort()
		this.#finish(workflow)
	}

	#crash(workflow: WorkflowInterface, error: unknown): void {
		this.#fault(workflow, error)
		this.#finish(workflow)
	}

	#finish(workflow: WorkflowInterface): void {
		const deferred = this.#deferreds.get(workflow)
		if (deferred === undefined) return
		this.#sweep(workflow, workflow.phases.phases())
		this.#detaches.get(workflow)?.()
		this.#detaches.delete(workflow)
		this.#timeouts.get(workflow)?.clear()
		this.#timeouts.delete(workflow)
		this.#signals.delete(workflow)
		this.#aborts.delete(workflow)
		this.#dispatched.delete(workflow)
		this.#deferreds.delete(workflow)
		this.#runs.delete(workflow.id)
		this.#persist(workflow)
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
	#phase(workflow: WorkflowInterface, index: number): Promise<void> {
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
		const paced =
			index === 0
				? Promise.resolve()
				: this.#pacer.yield({ signal }).catch(this.#paced.bind(this, signal))
		return paced
			.then(this.#open.bind(this, workflow, phase, signal))
			.then(this.#phase.bind(this, workflow, index + 1))
	}

	#paced(signal: AbortSignal, error: unknown): void {
		if (!signal.aborted) throw error
	}

	#open(workflow: WorkflowInterface, phase: PhaseInterface, signal: AbortSignal): Promise<void> {
		if (signal.aborted || matchesTerminal(phase.status)) return Promise.resolve()
		const tasks = phase.tasks.tasks()
		// A phase with no task derives `pending` forever, so the runner closes it by force.
		if (tasks.length === 0) {
			phase.skip()
			this.#persist(workflow, { event: 'skip', path: [phase.id] })
			return Promise.resolve()
		}
		const created = attempt(() =>
			createQueue<TaskInterface, LifecycleEvent | undefined>({
				handler: this.#attempt.bind(this),
				concurrency: phase.concurrency ?? UNBOUNDED_CONCURRENCY,
				retries: 0,
				timeout: 0,
			}),
		)
		if (!created.success) {
			return Promise.reject(
				isQueueError(created.error) ? wrapQueueError(created.error) : created.error,
			)
		}
		const queue = created.value
		if (workflow.paused || phase.paused) queue.pause()
		this.#queues.set(phase, queue)
		this.#phases.set(phase, createAbort({ id: `${workflow.id}/${phase.id}`, signal }))
		const gate = this.#gate.bind(this, phase)
		const cut = this.#cut.bind(this, phase)
		const append = this.#append.bind(this, phase)
		phase.emitter.on('pause', gate)
		phase.emitter.on('resume', gate)
		phase.emitter.on('stop', cut)
		phase.emitter.on('skip', cut)
		phase.emitter.on('add', append)
		this.#detaches.set(phase, this.#unopen.bind(this, phase, gate, cut, append))
		for (const task of tasks) {
			if (task.status === 'pending') void this.#launch(phase, task)
		}
		return this.#drained(phase).then(this.#close.bind(this, phase))
	}

	#unopen(
		phase: PhaseInterface,
		gate: () => void,
		cut: () => void,
		append: (task: TaskInterface) => void,
	): void {
		phase.emitter.off('pause', gate)
		phase.emitter.off('resume', gate)
		phase.emitter.off('stop', cut)
		phase.emitter.off('skip', cut)
		phase.emitter.off('add', append)
	}

	// Aborts the phase handle, which every task handle of the phase descends from.
	#cut(phase: PhaseInterface): void {
		this.#phases.get(phase)?.abort()
		void this.#queues.get(phase)?.abort().then(undefined, this.#fault.bind(this, phase.workflow))
	}

	#append(phase: PhaseInterface, task: TaskInterface): void {
		if (task.status === 'pending' && this.#queues.has(phase)) void this.#launch(phase, task)
	}

	#drained(phase: PhaseInterface): Promise<void> {
		const launches = phase.tasks.tasks().flatMap((task) => {
			const launch = this.#launches.get(task)
			return launch === undefined ? [] : [launch]
		})
		if (launches.length === 0) return Promise.resolve()
		return Promise.allSettled(launches).then(this.#drained.bind(this, phase))
	}

	#close(phase: PhaseInterface): Promise<void> {
		const queue = this.#queues.get(phase)
		this.#detaches.get(phase)?.()
		this.#detaches.delete(phase)
		this.#queues.delete(phase)
		this.#phases.get(phase)?.abort()
		this.#phases.delete(phase)
		this.#sweep(phase.workflow, [phase])
		if (queue === undefined) return Promise.resolve()
		return queue.destroy().catch(this.#wrap.bind(this))
	}

	#wrap(error: unknown): never {
		throw isQueueError(error) ? wrapQueueError(error) : error
	}

	// Registers the task handle once per task, so every retry of the task shares it.
	#launch(phase: PhaseInterface, task: TaskInterface): Promise<unknown> {
		const queue = this.#queues.get(phase)
		const parent = this.#phases.get(phase)
		if (queue === undefined || parent === undefined) return Promise.resolve()
		if (!this.#tasks.has(task)) {
			this.#tasks.set(
				task,
				createAbort({ id: `${phase.workflow.id}/${phase.id}/${task.id}`, signal: parent.signal }),
			)
			const cancel = this.#cancel.bind(this, task)
			task.emitter.on('stop', cancel)
			task.emitter.on('skip', cancel)
			this.#detaches.set(task, this.#uncancel.bind(this, task, cancel))
		}
		const entered = attempt(() => queue.enqueue(task, { id: `${task.id}:${task.attempts + 1}` }))
		const launch = (entered.success ? entered.value : Promise.reject(entered.error)).then(
			this.#relaunch.bind(this, phase, task),
			this.#unlaunched.bind(this, task),
		)
		this.#launches.set(task, launch)
		return launch
	}

	#cancel(task: TaskInterface): void {
		this.#tasks.get(task)?.abort()
	}

	#uncancel(task: TaskInterface, cancel: () => void): void {
		task.emitter.off('stop', cancel)
		task.emitter.off('skip', cancel)
	}

	#relaunch(
		phase: PhaseInterface,
		task: TaskInterface,
		event: LifecycleEvent | undefined,
	): Promise<unknown> | undefined {
		if (event === 'start') return this.#launch(phase, task)
		this.#release(task)
		return undefined
	}

	// A queue refusal under an aborted task handle is an unparked entry; anything else is a fault.
	#unlaunched(task: TaskInterface, error: unknown): void {
		const aborted = this.#tasks.get(task)?.aborted === true
		if (!isQueueError(error)) this.#fault(task.workflow, error)
		else if (!aborted) this.#fault(task.workflow, wrapQueueError(error))
		this.#release(task)
	}

	#release(task: TaskInterface): void {
		this.#detaches.get(task)?.()
		this.#detaches.delete(task)
		this.#tasks.delete(task)
		this.#launches.delete(task)
	}

	async #attempt(task: TaskInterface, context: QueueContext): Promise<LifecycleEvent | undefined> {
		const abort = this.#tasks.get(task)
		if (abort === undefined || abort.aborted || matchesTerminal(task.status)) return undefined
		const launch = this.#lifecycle.transition({
			from: task.status,
			event: 'start',
			retryable: matchesRetryable(task.attempts, task.retries),
		})
		if (!launch.accepted) {
			throw new WorkflowError(`Task ${preview(task.id)} refuses another attempt`, {
				code: 'INVARIANT',
				context: { task: task.id, rule: launch.rule },
			})
		}
		task.start()
		const count = task.attempts
		const path = [task.phase.id, task.id]
		this.#persist(task.workflow, { event: 'start', path, attempt: count, rule: launch.rule })
		const own = createAbort({
			id: `${abort.id}:${count}`,
			signal: AbortSignal.any([abort.signal, context.signal]),
		})
		const deadline =
			task.timeout === undefined
				? undefined
				: createTimeout({ id: `${abort.id}:${count}`, ms: task.timeout, signal: own.signal })
		const signal =
			deadline === undefined ? own.signal : AbortSignal.any([own.signal, deadline.signal])
		const rearm = this.#arm.bind(this, task, signal)
		task.emitter.on('report', rearm)
		task.emitter.on('pulse', rearm)
		deadline?.start()
		this.#arm(task, signal)
		try {
			const outcome = await this.#lease(task, count, signal)
			if (task.attempts !== count) return undefined
			const settlement = this.#lifecycle.settle({
				aborted: abort.aborted,
				expired: deadline?.expired === true,
				rejected: !outcome.success,
				retryable: matchesRetryable(task.attempts, task.retries),
			})
			return this.#apply(task, settlement, outcome)
		} finally {
			task.emitter.off('report', rearm)
			task.emitter.off('pulse', rearm)
			this.#silences.get(task)?.clear()
			this.#silences.delete(task)
			own.abort()
			deadline?.clear()
		}
	}

	// Releases the lease on every settle path, so an aborted or rejected attempt holds no resource.
	async #lease(
		task: TaskInterface,
		count: number,
		signal: AbortSignal,
	): Promise<Result<JSONValue, unknown>> {
		const leased = await this.#pool.acquire(signal).then(success, failure)
		if (!leased.success) {
			if (signal.aborted) return failure(signal.reason)
			throw isPoolError(leased.error) ? wrapPoolError(leased.error) : leased.error
		}
		try {
			const controller = new TaskController<TResource>({
				signal,
				task,
				attempt: count,
				resource: leased.value.value,
				results: () => task.workflow.results(),
				report: this.#report.bind(this, task, count, signal),
				pulse: this.#pulse.bind(this, task, count, signal),
			})
			await controller.wait()
			if (signal.aborted) return failure(signal.reason)
			return await this.#call(task, controller, signal)
		} finally {
			leased.value.release()
		}
	}

	#call(
		task: TaskInterface,
		controller: TaskController<TResource>,
		signal: AbortSignal,
	): Promise<Result<JSONValue, unknown>> {
		const called = attempt(() => this.#invoke(task.behavior, controller))
		const outcome = called.success
			? Promise.resolve(called.value).then(this.#admitValue.bind(this), failure)
			: Promise.resolve(failure(called.error))
		const aborted = Promise.withResolvers<Result<JSONValue, unknown>>()
		if (signal.aborted) aborted.resolve(failure(signal.reason))
		else signal.addEventListener('abort', this.#abandon.bind(this, aborted, signal), { once: true })
		return Promise.race([outcome, aborted.promise])
	}

	#invoke(
		behavior: string | undefined,
		controller: TaskController<TResource>,
	): Promise<JSONValue> | JSONValue {
		if (behavior === undefined) return null
		const handler = Object.hasOwn(this.#functions, behavior) ? this.#functions[behavior] : undefined
		if (handler === undefined) {
			throw new WorkflowError(`Behavior ${preview(behavior)} is not registered`, {
				code: 'TRANSITION',
				context: { behavior },
			})
		}
		return handler(controller)
	}

	#admitValue(value: unknown): Result<JSONValue, unknown> {
		if (isJSONValue(value)) return success(value)
		return failure(
			new WorkflowError('Handler returned a value that is not plain JSON data', {
				code: 'MUTATION',
			}),
		)
	}

	#abandon(aborted: PromiseWithResolvers<Result<JSONValue, unknown>>, signal: AbortSignal): void {
		aborted.resolve(failure(signal.reason))
	}

	#report(
		task: TaskInterface,
		count: number,
		signal: AbortSignal,
		input: TaskActivityInput,
	): Result<TaskActivity, WorkflowError> {
		if (signal.aborted || task.attempts !== count) {
			return failure(
				new WorkflowError(`Attempt ${count} of task ${preview(task.id)} no longer owns the task`, {
					code: 'TRANSITION',
					context: { task: task.id, attempt: count },
				}),
			)
		}
		return task.report(input)
	}

	#pulse(task: TaskInterface, count: number, signal: AbortSignal): boolean {
		if (signal.aborted || task.attempts !== count) return false
		return task.pulse()
	}

	// Re-arms the silence window on each report or pulse; expiry records the lapse on the task.
	#arm(task: TaskInterface, signal: AbortSignal): void {
		this.#silences.get(task)?.clear()
		this.#silences.delete(task)
		if (task.silence === undefined || signal.aborted) return
		const timer = createTimeout({ id: `${task.id}:silence`, ms: task.silence, signal })
		timer.signal.addEventListener('abort', this.#lapse.bind(this, task, timer), { once: true })
		this.#silences.set(task, timer)
		timer.start()
	}

	#lapse(task: TaskInterface, timer: TimeoutInterface): void {
		if (timer.expired && this.#silences.get(task) === timer) task.lapse()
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
					message: outcome.success ? 'Attempt deadline expired' : errorToMessage(outcome.error),
				}),
			)
		} else if (event === 'stop') task.stop()
		else if (event === 'skip') task.skip()
		this.#persist(task.workflow, {
			event,
			path: [task.phase.id, task.id],
			rule: transition.rule,
			...pickDefined({ result: task.result }),
		})
		if (event === 'fail' && task.phase.bail) this.#cut(task.phase)
		return event
	}

	// Settles each task no attempt holds: `stop` under a stopped workflow or phase, else `skip`.
	#sweep(workflow: WorkflowInterface, phases: readonly PhaseInterface[]): void {
		for (const task of phases.flatMap((phase) => phase.tasks.tasks())) {
			if (this.#launches.has(task)) continue
			const event =
				workflow.status === 'stopped' || task.phase.status === 'stopped' ? 'stop' : 'skip'
			const transition = this.#lifecycle.transition({ from: task.status, event, retryable: false })
			if (!transition.accepted) continue
			if (event === 'stop') task.stop()
			else task.skip()
			this.#persist(workflow, { event, path: [task.phase.id, task.id], rule: transition.rule })
		}
	}

	// The one persistence seam: an entry records a checkpoint; no entry finalizes the run.
	#persist(workflow: WorkflowInterface, entry?: WorkflowEntryInput): void {
		const persistence = this.#persistences.get(workflow)
		if (persistence === undefined) return
		if (entry !== undefined) {
			void persistence.record(entry).then(undefined, this.#fault.bind(this, workflow))
			return
		}
		this.#persistences.delete(workflow)
		const detach = persistence.detach.bind(persistence)
		void persistence.finalize().then(detach, detach)
	}
}
