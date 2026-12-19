import type {
	AdmissionSubject,
	FlowPacerInterface,
	LifecycleEvent,
	LifecycleInterface,
	PhaseInterface,
	SettlementResult,
	TaskActivity,
	TaskActivityInput,
	TaskFailure,
	TaskInterface,
	WorkflowDefinition,
	WorkflowEntry,
	WorkflowEntryInput,
	WorkflowEventMap,
	WorkflowFault,
	WorkflowInterface,
	WorkflowOptions,
	WorkflowPersistenceInterface,
	WorkflowPersistenceOptions,
	WorkflowRegistry,
	WorkflowResult,
	WorkflowRunnerEventMap,
	WorkflowRunnerInterface,
	WorkflowRunnerMountOptions,
	WorkflowRunOptions,
	WorkflowSnapshot,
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
	renderList,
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
import { isWorkflowError, WorkflowError } from './errors.js'
import {
	admitDefinition,
	admitHandlerValue,
	buildFault,
	buildReplayFailure,
	buildSequenceFailure,
	buildWorkflowOptionError,
	buildWorkflowOptionFields,
	buildWorkflowResult,
	collectTasks,
	computeReplayBase,
	computeRunReadiness,
	computeSweepEvent,
	computeTaskPath,
	definitionToSnapshot,
	foldEntry,
	matchesRetryable,
	matchesRunBounds,
	matchesSequence,
	matchesStructural,
	matchesTerminal,
	normalizeTaskFailure,
	rejectFailure,
	wrapJournalError,
	wrapPoolError,
	wrapQueueError,
	wrapSnapshotError,
} from './helpers.js'
import { TaskController } from './TaskController.js'
import {
	isClock,
	isEmitterErrorHandler,
	isEmitterHooks,
	isFlowPacer,
	isLifecycle,
	isPhaseDefinition,
	isPhaseUpdate,
	isTaskDefinition,
	isTaskUpdate,
	isWorkflow,
	isWorkflowRegistry,
	isWorkflowStorage,
} from './validators.js'
import { Workflow } from './Workflow.js'
import { WorkflowPersistence } from './WorkflowPersistence.js'

/**
 * Represents the shell that runs a live workflow tree: phases in order, the tasks of each phase
 * concurrent through one `@orkestrel/queue` queue, one lease per attempt from one
 * `@orkestrel/pool` pool, and every decision taken from the runner's {@link LifecycleInterface}.
 *
 * @remarks
 * A run passes through these parts, and each part keeps one rule:
 * - **Admission.** The `execute` method builds or takes the tree, reads the subject of the
 *   `RUN_ADMISSIONS` table from its snapshot, the bounds, and the runner's held runs and budgets,
 *   and rejects with the code the table names. An admitted run arms its `timeout` deadline, starts
 *   its `budget` handle, folds both with the caller's `signal` option into one run signal, and
 *   waits on the run queue; a bound that fires while the run waits settles the run with the
 *   `stopped` status at once.
 * - **Attempts.** Each phase queue runs with the `retries: 0` and `timeout: 0` options; the runner
 *   launches each attempt through the `TASK_TRANSITIONS` table, arms its deadline and its silence
 *   window, parks on the gates, leases inside the queue attempt over the attempt signal, and
 *   settles through the `ATTEMPT_SETTLEMENTS` table. An attempt applies its settlement only while
 *   the task's `attempts` count still equals its own, and a handler that settles first keeps its
 *   outcome.
 * - **Abort handles.** The run handle parents each phase handle, which parents each task handle,
 *   which parents each attempt handle: a bail aborts the phase, and a task `stop` or `skip` event
 *   aborts that task alone.
 * - **Errors.** A queue or pool failure crossing the boundary rejects the run as a
 *   {@link WorkflowError} carrying it as the `cause` property; a handler error is recorded
 *   verbatim as the task failure; an abort settles the run with the `stopped` status and the
 *   `execute` call resolves.
 * - **Durability.** With the `storage` option, one {@link WorkflowPersistence} writer per run
 *   journals the opening claim before the run queue saves its job, each attempt `start` entry
 *   before its lease, each settlement before the attempt's queue entry settles, and each status the
 *   runner or the caller forces, each `pause` or `resume` event of the workflow dispatch gate,
 *   and the final snapshot in order. A failed write before the final snapshot aborts the run, and a
 *   run not yet terminal settles with the `stopped` status; every failed write, the run queue's job
 *   removal included, settles the run with a `durable` field of the `false` value and the `fault`
 *   field it names. A lost opening claim rejects. The `restore` method reads the job store once and
 *   rebuilds each outstanding run from its snapshot cache and journal.
 *
 * @typeParam TResource - The pooled resource each attempt leases
 * @param options - The {@link WorkflowRunnerMountOptions} bag, with every default applied
 * @throws Thrown when a field is missing, malformed, or unknown, or when the pool or the run queue
 * refuses an option, as a `SCHEDULE` {@link WorkflowError}
 *
 * @example
 * ```ts
 * // RELEASE_DEFINITION: a workflow definition whose one task names the `compile` behavior
 * const runner = new WorkflowRunner({
 * 	pacer: createFlowPacer(),
 * 	lifecycle: createLifecycle(),
 * 	now: () => 1_700_000_000_000,
 * 	owner: 'runner-a',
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
	readonly #durability: Pick<WorkflowPersistenceOptions, 'storage' | 'owner'> | undefined
	readonly #runs = new Map<string, WorkflowInterface>()
	readonly #deferreds = new Map<WorkflowInterface, PromiseWithResolvers<WorkflowResult>>()
	readonly #dispatched = new Map<WorkflowInterface, Promise<unknown>>()
	readonly #finals = new Map<WorkflowInterface, Promise<boolean>>()
	readonly #signals = new Map<WorkflowInterface, AbortSignal>()
	readonly #timeouts = new Map<WorkflowInterface, TimeoutInterface>()
	readonly #budgets = new Map<WorkflowInterface, BudgetInterface<TokenUsage>>()
	// Each run key is written once, by its first fault, and never replaced: a per-run registry entry.
	readonly #faults = new Map<WorkflowInterface, unknown>()
	readonly #persistences = new Map<WorkflowInterface, WorkflowPersistenceInterface>()
	readonly #queues = new Map<
		PhaseInterface,
		QueueInterface<TaskInterface, LifecycleEvent | undefined>
	>()
	readonly #aborts = new Map<WorkflowInterface | PhaseInterface | TaskInterface, AbortInterface>()
	readonly #launches = new Map<TaskInterface, Promise<unknown>>()
	readonly #subscriptions = new Map<
		WorkflowInterface | PhaseInterface | TaskInterface,
		ReadonlyArray<() => void>
	>()
	#destroying: Promise<void> | undefined
	// A latch every lease shares for the runner's life; only a rejected start clears it.
	#starting: Promise<void> | undefined
	readonly #emitter: Emitter<WorkflowRunnerEventMap>
	readonly #pool: PoolInterface<TResource>
	readonly #queue: QueueInterface<string, unknown>

	constructor(options: WorkflowRunnerMountOptions<TResource>) {
		const resolved = resolveOptionFields(
			options,
			{
				on: optionalOption(isEmitterHooks<WorkflowRunnerEventMap>),
				error: optionalOption(isEmitterErrorHandler),
				pacer: requiredOption(isFlowPacer, { limit: 'a flow pacer' }),
				// A registry guard checks callability only, so the guard names the resource its handlers read.
				functions: requiredOption(
					(value): value is WorkflowRegistry<TResource> => isWorkflowRegistry(value),
					{ limit: 'a record of functions' },
				),
				storage: optionalOption(isWorkflowStorage),
				lifecycle: requiredOption(isLifecycle, { limit: 'a lifecycle' }),
				concurrency: optionalOption(isNumber),
				owner: requiredOption(isNonEmptyString, { limit: 'a non-empty string' }),
				now: requiredOption(isClock, { limit: 'a function' }),
				// The pool checks its own option bag, so this guard checks the outer shape only.
				pool: requiredOption((value): value is PoolOptions<TResource> => isObject(value), {
					limit: 'an object',
				}),
			},
			{
				door: 'new WorkflowRunner',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new WorkflowRunner', fault),
			},
		)
		this.#pacer = resolved.pacer
		this.#functions = resolved.functions
		this.#lifecycle = resolved.lifecycle
		this.#now = resolved.now
		const { storage, owner } = resolved
		this.#durability = storage === undefined ? undefined : { storage, owner }
		const queue = attempt(() =>
			createQueue<string, unknown>({
				handler: this.#dispatch.bind(this),
				concurrency: resolved.concurrency ?? UNBOUNDED_CONCURRENCY,
				...pickDefined({ store: storage?.jobs }),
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
	 *
	 * With storage, the opening `execute` entry claims the run before the run queue saves its job,
	 * so a duplicate `execute` call from another runner loses the claim without touching the shared
	 * job row. A crash between the claim and the job save leaves a run that the `restore` method
	 * never finds and whose id stays claimed until the caller makes the `journal.remove(id)` and
	 * `snapshots.delete(id)` calls. The run queue removes a run's job only after the run's final
	 * entry and snapshot store, under the `destroy` method too, so a crash after the job save leaves
	 * a run that the `restore` method finds. A run that loses its claim after it opened settles with
	 * the `stopped` status and a `fault` field, and resolves.
	 *
	 * The method rejects the returned promise; it never throws synchronously.
	 *
	 * @throws Thrown when the definition or an option is refused, as a `SCHEDULE`
	 * {@link WorkflowError}. Thrown when the `RUN_ADMISSIONS` table refuses the run, with the code
	 * the table names. Thrown when another writer holds the opening claim, as a `CLAIM`
	 * {@link WorkflowError}. Thrown when a queue or the pool fails mid-run, as a
	 * {@link WorkflowError} carrying that failure as the `cause` property.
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

	/**
	 * Recovers every outstanding run from storage, as {@link WorkflowRunnerInterface.restore}
	 * states.
	 *
	 * @remarks
	 * The method reads the job store once and skips a run this runner already holds. It reads every
	 * run's snapshot cache and its journal past the cached `sequence` field before any run starts,
	 * one store call each, with no transaction held open across a yield. Each run then folds the
	 * task, gate, and forced-status entries as data, re-admits each structural entry through the
	 * entity that owns it, and builds one tree from the fold. A replayed task result keeps its
	 * stored `timestamp` field.
	 *
	 * - A run whose entry does not replay, or whose rebuilt tree the `RUN_ADMISSIONS` table refuses
	 *   (for example, an unregistered behavior or a destroyed runner), resolves with that tree, a
	 *   `durable` field of the `false` value, and an `initial` fault, and keeps its rows and its job.
	 * - A rebuilt tree that already reads terminal, after a crash that followed its final entry,
	 *   writes the `restore` claim, emits the `start` and `finish` events, caches its snapshot, and
	 *   removes its job; it resolves with a `durable` field of the `true` value, or of the `false`
	 *   value with a `final` fault when a write fails.
	 * - A run whose `restore` claim another writer holds resolves with a `durable` field of the
	 *   `false` value and an `initial` fault.
	 *
	 * The method takes over every job in the store, a run another live runner holds included: the
	 * writer that loses the next sequence reads the `CLAIM` code and settles with a fault, and the
	 * takeover policy is the caller's. That claim holds while each live runner holds its own `owner`
	 * token: two writers on one token and one clock stamp can read a refused write as stored. Two
	 * concurrent calls on one runner can each report a faulted result for a run the other adopted.
	 *
	 * @returns The results of every recovered run, in job order, after each settles
	 * @throws Thrown when the job store cannot be read, as a `STORAGE` {@link WorkflowError}. Thrown
	 * when a run's snapshot cache or journal cannot be read, as a `STORAGE` {@link WorkflowError},
	 * or when its rows hold no snapshot to replay from, or when the {@link Workflow} constructor
	 * refuses the tree its rows fold into, as a `RESTORE` {@link WorkflowError}; the first such run
	 * in job order rejects before any run starts. Thrown when a recovered run fails in a queue or
	 * the pool, with that run's error after every run settles.
	 */
	restore(): Promise<readonly WorkflowResult[]> {
		const durability = this.#durability
		if (durability === undefined) return Promise.resolve([])
		return this.#recover(durability)
	}

	/**
	 * Tears down the runner, as {@link WorkflowRunnerInterface.destroy} states.
	 *
	 * @remarks
	 * The method aborts every run and awaits each settlement, and so each durable run's final entry
	 * and snapshot, before the run queue's cleanup removes the run's job.
	 *
	 * @returns The stable teardown barrier
	 * @throws Thrown when the run queue or the pool fails to tear down: a job-store failure as a
	 * `STORAGE` {@link WorkflowError}, any other failure as a `SCHEDULE` {@link WorkflowError}
	 */
	destroy(): Promise<void> {
		if (this.#destroying !== undefined) return this.#destroying
		// Publishing first lets a listener the teardown abort triggers read the same barrier.
		const barrier = Promise.withResolvers<void>()
		this.#destroying = barrier.promise
		void this.#destroy().then(barrier.resolve, barrier.reject)
		return barrier.promise
	}

	// Aborts runs and awaits each settlement before the run queue's cleanup, so a job leaves the store only after its run's final writes.
	async #destroy(): Promise<void> {
		for (const abort of this.#aborts.values()) abort.abort()
		await Promise.allSettled(Array.from(this.#deferreds.values(), (deferred) => deferred.promise))
		const queueOutcome = await settle(() => this.#queue.destroy())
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
		const assessment = this.#assess(workflow, snapshot, false, timeout, holder !== undefined)
		const admission = this.#lifecycle.admit({
			...assessment,
			// A budget at its ceiling aborts on its `start` call, so it reads as a bound that already fired.
			aborted:
				signal?.aborted === true || budget?.signal.aborted === true || budget?.exhausted === true,
		})
		if (!admission.admitted) {
			throw new WorkflowError(this.#describe(workflow, admission.rule, assessment, holder, false), {
				code: admission.code ?? 'INVARIANT',
				context: pickDefined({
					workflow: workflow.id,
					rule: admission.rule,
					tree: assessment.tree,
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
		const link = linkSignal(
			linkSignal(linkSignal(run.signal, signal), deadline?.signal),
			budget?.signal,
		)
		if (deadline !== undefined) this.#timeouts.set(workflow, deadline)
		if (budget !== undefined) this.#budgets.set(workflow, budget)
		const settlement = this.#enroll(workflow, run, link)
		const durability = this.#durability
		const persistence =
			durability === undefined ? undefined : this.#bind(workflow, undefined, durability)
		if (persistence === undefined) {
			this.#emitter.emit('start', workflow)
			this.#open(workflow, admission.stopped)
			return settlement
		}
		const opening = { ...snapshot, sequence: 0 }
		void this.#claim(workflow, persistence, { event: 'execute', path: [], snapshot: opening }, () =>
			this.#open(workflow, admission.stopped),
		)
		return settlement
	}

	// Reads the `RUN_ADMISSIONS` subject of one tree but its `aborted` axis: the tree readiness, the bounds, and this runner's claim on the id.
	#assess(
		workflow: WorkflowInterface,
		snapshot: WorkflowSnapshot,
		recovered: boolean,
		timeout: number | undefined,
		held: boolean,
	): Omit<AdmissionSubject, 'aborted'> {
		return {
			tree: computeRunReadiness(
				snapshot,
				workflow.destroyed || this.#destroying !== undefined,
				Object.keys(this.#functions),
				recovered,
			),
			valid: matchesRunBounds(snapshot, timeout, MAX_TIMEOUT_MS) && !held,
			claim: this.#runs.has(workflow.id) ? 'lost' : 'claimed',
		}
	}

	#enroll(
		workflow: WorkflowInterface,
		run: AbortInterface,
		signal: AbortSignal,
	): Promise<WorkflowResult> {
		const deferred = Promise.withResolvers<WorkflowResult>()
		this.#runs.set(workflow.id, workflow)
		this.#deferreds.set(workflow, deferred)
		this.#aborts.set(workflow, run)
		this.#signals.set(workflow, signal)
		this.#watch(workflow, signal)
		return deferred.promise
	}

	// Binds one journal writer to a run's tree and registers it, so each later write of the run goes through it.
	#bind(
		workflow: WorkflowInterface,
		sequence: number | undefined,
		durability: Pick<WorkflowPersistenceOptions, 'storage' | 'owner'>,
	): WorkflowPersistenceInterface {
		const persistence = new WorkflowPersistence({
			workflow,
			storage: durability.storage,
			owner: durability.owner,
			now: this.#now,
			...pickDefined({ sequence }),
		})
		this.#persistences.set(workflow, persistence)
		return persistence
	}

	// Journals the claim before the run queue saves its job; a refused claim settles the run here.
	async #claim(
		workflow: WorkflowInterface,
		persistence: WorkflowPersistenceInterface,
		entry: WorkflowEntryInput,
		proceed: () => unknown,
	): Promise<void> {
		const claim = await settle(() => persistence.record(entry))
		// Only a lost opening claim rejects its run; a lost `restore` claim settles with the fault it names.
		if (!claim.success && entry.event === 'execute') this.#fault(workflow, claim.error)
		// A run that settled while its claim was pending neither starts nor saves a job.
		if (!claim.success || !claim.value || !this.#signals.has(workflow)) {
			this.#withdraw(workflow)
			return
		}
		this.#emitter.emit('start', workflow)
		proceed()
	}

	#open(workflow: WorkflowInterface, stopped: boolean): void {
		if (stopped) {
			this.#withdraw(workflow)
			return
		}
		const job = rejectFailure(attempt(() => this.#queue.enqueue(workflow.id, { id: workflow.id })))
		void job.then(this.#leave.bind(this, workflow), this.#evict.bind(this, workflow))
	}

	// Settles a run that never reached the run queue with the `stopped` status and frees its workflow id.
	#withdraw(workflow: WorkflowInterface): void {
		this.#stop(workflow)
		this.#runs.delete(workflow.id)
	}

	// The run queue's `restore` method swallows each re-added entry's promise, so the runner reads
	// the job store once and enqueues each id itself.
	async #recover(
		durability: Pick<WorkflowPersistenceOptions, 'storage' | 'owner'>,
	): Promise<readonly WorkflowResult[]> {
		const { storage } = durability
		const jobs = await settle(() => storage.jobs.load())
		if (!jobs.success) {
			throw new WorkflowError('WorkflowRunner.restore could not read the run queue job store', {
				code: 'STORAGE',
				cause: jobs.error,
				context: { operation: 'load' },
			})
		}
		const ids = [...new Set(jobs.value.map((job) => job.input))].filter((id) => !this.#runs.has(id))
		// Every run's rows are read before any run starts, so an unreadable run starts none.
		const reads = await Promise.allSettled(ids.map((id) => this.#read(storage, id)))
		const refusal = reads.find((read) => read.status === 'rejected')
		if (refusal !== undefined) throw refusal.reason
		// Every tree is built before any run is adopted, so a tree the `Workflow` constructor refuses starts none.
		const trees = reads.flatMap((read) =>
			read.status === 'fulfilled' ? [this.#revive(...read.value)] : [],
		)
		const outcomes = await Promise.allSettled(trees.map((tree) => this.#adopt(durability, ...tree)))
		const rejection = outcomes.find((outcome) => outcome.status === 'rejected')
		if (rejection !== undefined) throw rejection.reason
		return Object.freeze(
			outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value] : [])),
		)
	}

	// Reads one run's snapshot cache and the journal past it; each read is one store call.
	async #read(
		storage: WorkflowStorage,
		id: string,
	): Promise<readonly [WorkflowSnapshot, readonly WorkflowEntry[]]> {
		const cache = await settle(() => storage.snapshots.get(id))
		if (!cache.success) throw wrapSnapshotError(cache.error, 'get', id)
		const after = cache.value?.sequence
		const journal = await settle(() =>
			after === undefined ? storage.journal.load(id) : storage.journal.load(id, after),
		)
		if (!journal.success) throw wrapJournalError(journal.error, 'load', id)
		const base = computeReplayBase(cache.value, journal.value)
		if (base === undefined) {
			throw new WorkflowError(
				`Run ${preview(id)} holds a job but no snapshot cache and no opening execute entry at sequence 0; remove its job, journal, and snapshot rows`,
				{ code: 'RESTORE', context: { workflow: id } },
			)
		}
		return base
	}

	// Rebuilds one run's tree from the rows it read, the fold of its journal past the base snapshot,
	// beside the refusal of the first entry that did not replay; a tree the constructor refuses throws.
	#revive(
		base: WorkflowSnapshot,
		entries: readonly WorkflowEntry[],
	): readonly [WorkflowInterface, number, WorkflowError | undefined] {
		const [fold, refusal] = entries.reduce<readonly [WorkflowSnapshot, WorkflowError | undefined]>(
			(state, entry) => (state[1] === undefined ? this.#replay(state[0], entry) : state),
			[base, undefined],
		)
		const workflow = new Workflow(fold, { lifecycle: this.#lifecycle, now: this.#now })
		return [workflow, fold.sequence, refusal]
	}

	#replay(
		snapshot: WorkflowSnapshot,
		entry: WorkflowEntry,
	): readonly [WorkflowSnapshot, WorkflowError | undefined] {
		const outcome = matchesStructural(entry.event)
			? this.#readmit(snapshot, entry)
			: foldEntry(snapshot, entry, this.#lifecycle)
		return outcome.success ? [outcome.value, undefined] : [snapshot, outcome.error]
	}

	// Re-admits one structural edit through the entity that owns it, over a tree stamped at the entry time.
	#readmit(
		snapshot: WorkflowSnapshot,
		entry: WorkflowEntry,
	): Result<WorkflowSnapshot, WorkflowError> {
		if (!matchesSequence(snapshot, entry)) return buildSequenceFailure(snapshot, entry)
		const replay = attempt(() => {
			const tree = new Workflow(snapshot, {
				lifecycle: this.#lifecycle,
				now: () => entry.timestamp,
			})
			const [phaseId, taskId] = entry.path
			const phase = phaseId === undefined ? undefined : tree.phase(phaseId)
			const outcome =
				phaseId === undefined
					? buildReplayFailure(entry, 'it names no node; a structural entry names a phase id')
					: taskId === undefined
						? this.#edit(tree, phaseId, entry)
						: phase === undefined
							? buildReplayFailure(
									entry,
									`it names no phase; name one of ${renderList(
										tree.phases.phases().map((candidate) => preview(candidate.id)),
									)}`,
								)
							: this.#change(phase, taskId, entry)
			return outcome.success
				? success({ ...tree.snapshot(), sequence: entry.sequence })
				: failure(outcome.error)
		})
		if (replay.success) return replay.value
		return isWorkflowError(replay.error) && replay.error.code === 'RESTORE'
			? failure(replay.error)
			: buildReplayFailure(entry, errorToMessage(replay.error))
	}

	#edit(
		tree: WorkflowInterface,
		id: string,
		entry: WorkflowEntry,
	): Result<PhaseInterface, WorkflowError> {
		const { event, definition, index, patch } = entry
		if (event === 'add' && isPhaseDefinition(definition) && definition.id === id) {
			return tree.add(definition, index)
		}
		if (event === 'remove') return tree.remove(id)
		if (event === 'move' && index !== undefined) return tree.move(id, index)
		if (event === 'update' && isPhaseUpdate(patch)) return tree.update(id, patch)
		return buildReplayFailure(entry, 'it carries no phase definition, index, or patch')
	}

	#change(
		phase: PhaseInterface,
		id: string,
		entry: WorkflowEntry,
	): Result<TaskInterface, WorkflowError> {
		const { event, definition, index, patch } = entry
		if (event === 'add' && isTaskDefinition(definition) && definition.id === id) {
			return phase.add(definition, index)
		}
		if (event === 'remove') return phase.remove(id)
		if (event === 'move' && index !== undefined) return phase.move(id, index)
		if (event === 'update' && isTaskUpdate(patch)) return phase.update(id, patch)
		return buildReplayFailure(entry, 'it carries no task definition, index, or patch')
	}

	// Admits a recovered tree through the `RUN_ADMISSIONS` table, reading a `running` tree as ready;
	// a tree whose journal did not replay settles with its refusal and starts nothing.
	#adopt(
		durability: Pick<WorkflowPersistenceOptions, 'storage' | 'owner'>,
		workflow: WorkflowInterface,
		sequence: number,
		refusal: WorkflowError | undefined,
	): Promise<WorkflowResult> {
		if (refusal !== undefined) {
			return Promise.resolve(buildWorkflowResult(workflow, false, buildFault('initial', refusal)))
		}
		const assessment = this.#assess(workflow, workflow.snapshot(), true, undefined, false)
		const admission = this.#lifecycle.admit({ ...assessment, aborted: false })
		// A tree that already reads terminal crashed after its final entry, so its claim only retires its job.
		const retired = assessment.tree === 'terminal' && assessment.claim === 'claimed'
		if (!admission.admitted && !retired) {
			const message = this.#describe(workflow, admission.rule, assessment, undefined, true)
			return Promise.resolve(buildWorkflowResult(workflow, false, buildFault('initial', message)))
		}
		const run = createAbort({ id: workflow.id })
		const settlement = this.#enroll(workflow, run, run.signal)
		void this.#claim(
			workflow,
			this.#bind(workflow, sequence, durability),
			{ event: 'restore', path: [] },
			retired
				? this.#retire.bind(this, workflow)
				: this.#reopen.bind(this, workflow, admission.stopped),
		)
		return settlement
	}

	// Continues a claimed recovered run: settles each task under a forced phase as the live sweep
	// does, fails each `running` task with no attempt left, then opens the run.
	#reopen(workflow: WorkflowInterface, stopped: boolean): void {
		const forced = workflow.phases
			.phases()
			.filter((phase) => phase.snapshot().override !== undefined)
		this.#sweep(workflow, forced)
		this.#reap(workflow)
		this.#open(workflow, stopped)
	}

	// Caches the snapshot of a recovered terminal tree, then removes its job, which no run-queue entry holds.
	async #retire(workflow: WorkflowInterface): Promise<void> {
		const cache = await this.#finish(workflow)
		const storage = this.#durability?.storage
		const removal =
			cache === true && storage !== undefined
				? await settle(() => storage.jobs.remove(workflow.id))
				: undefined
		this.#runs.delete(workflow.id)
		this.#publish(
			workflow,
			removal?.success === false ? buildFault('final', removal.error) : undefined,
			removal?.success === true,
		)
	}

	// Fails each recovered `running` task with no attempt left, through the lifecycle, with the `recovery` origin.
	#reap(workflow: WorkflowInterface): void {
		for (const task of collectTasks(workflow.phases.phases())) {
			if (task.status !== 'running' || matchesRetryable(task.attempts, task.retries)) continue
			const transition = this.#lifecycle.transition({
				from: task.status,
				event: 'fail',
				retryable: false,
			})
			if (!transition.accepted) continue
			const message = `Attempt ${task.attempts} of task ${preview(task.id)} was running when its run stopped, and the task has no attempt left`
			void this.#fail(task, { origin: 'recovery', message }, transition.rule)
		}
	}

	// Names the refused field, the rule, and what a run admits, so one message carries the remedy
	// of the door that refused it: the `execute` method or the `restore` method.
	#describe(
		workflow: WorkflowInterface,
		rule: string,
		subject: Omit<AdmissionSubject, 'aborted'>,
		holder: WorkflowInterface | undefined,
		recovered: boolean,
	): string {
		const prefix = `Run of workflow ${preview(workflow.id)} is refused by rule ${rule}`
		const removal = `remove the run's job, journal, and snapshot rows to drop it`
		if (subject.tree === 'destroyed') {
			return `${prefix}: the workflow or this runner is destroyed; ${recovered ? 'call the restore method on' : 'run an undestroyed tree on'} a runner whose destroy method was not called`
		}
		if ((subject.tree === 'running' || subject.tree === 'terminal') && !recovered) {
			return `${prefix}: the tree status is ${preview(workflow.status)}; run a tree whose status is 'pending'`
		}
		if (subject.tree === 'empty') {
			return `${prefix}: no phases[].tasks list holds a task; ${recovered ? removal : 'add a task to a phase'}`
		}
		if (subject.tree === 'unresolved') {
			const registered = renderList(Object.keys(this.#functions).map((name) => preview(name)))
			const remedy = recovered
				? `register the behavior beside ${registered} in the options.functions registry before calling restore, or ${removal}`
				: `name one of ${registered} or omit the field`
			return `${prefix}: a phases[].tasks[].behavior field names no registered behavior; ${remedy}`
		}
		if (holder !== undefined) {
			return `${prefix}: the options.budget handle ${preview(this.#budgets.get(holder)?.id)} is held by in-flight run ${preview(holder.id)}; pass a budget no in-flight run holds`
		}
		if (!subject.valid) {
			return `${prefix}: options.timeout or a phases[].concurrency, phases[].tasks[].timeout, or phases[].tasks[].retries field is out of range; ${recovered ? removal : `pass a timeout integer from 1 through ${MAX_TIMEOUT_MS}, a positive safe integer concurrency, and a non-negative safe integer retries`}`
		}
		return `${prefix}: an in-flight run of this runner holds workflow id ${preview(workflow.id)}; ${recovered ? 'call the restore method again' : 'run another workflow id or execute again'} after that run settles`
	}

	// Builds the tree as the `createWorkflow` factory does, over the runner's evaluator and clock.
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

	#watch(workflow: WorkflowInterface, signal: AbortSignal): void {
		const pause = this.#pace.bind(this, workflow, 'pause')
		const resume = this.#pace.bind(this, workflow, 'resume')
		const stop = this.#stop.bind(this, workflow)
		const observe = this.#observe.bind(this)
		const forget = this.#forget.bind(this)
		workflow.emitter.on('pause', pause)
		workflow.emitter.on('resume', resume)
		workflow.emitter.on('add', observe)
		workflow.emitter.on('remove', forget)
		signal.addEventListener('abort', stop, { once: true })
		this.#subscriptions.set(workflow, [
			this.#listen(workflow),
			() => {
				workflow.emitter.off('pause', pause)
				workflow.emitter.off('resume', resume)
				workflow.emitter.off('add', observe)
				workflow.emitter.off('remove', forget)
				signal.removeEventListener('abort', stop)
			},
		])
		for (const phase of workflow.phases.phases()) this.#observe(phase)
	}

	// Follows a phase's forced statuses and task edits from run start, so a phase or task the caller
	// forces before the phase starts journals its status.
	#observe(phase: PhaseInterface): void {
		const follow = this.#follow.bind(this)
		const forget = this.#forget.bind(this)
		phase.emitter.on('add', follow)
		phase.emitter.on('remove', forget)
		this.#subscribe(phase, this.#listen(phase))
		this.#subscribe(phase, () => {
			phase.emitter.off('add', follow)
			phase.emitter.off('remove', forget)
		})
		for (const task of phase.tasks.tasks()) this.#follow(task)
	}

	// Journals a task status the caller forces, until the runner's own move or the run's end detaches it.
	#follow(task: TaskInterface): void {
		if (matchesTerminal(task.status) || this.#subscriptions.has(task)) return
		this.#subscriptions.set(task, [this.#listen(task)])
	}

	// Attaches the `stop` and `skip` listeners that journal a status forced on the entity, and returns their release.
	#listen(entity: WorkflowInterface | PhaseInterface | TaskInterface): () => void {
		// The three event maps declare one `stop` and `skip` signature, so one emitter view serves each level.
		const emitter: EmitterInterface<Pick<WorkflowEventMap, 'stop' | 'skip'>> = entity.emitter
		const stop = this.#force.bind(this, entity, 'stop')
		const skip = this.#force.bind(this, entity, 'skip')
		emitter.on('stop', stop)
		emitter.on('skip', skip)
		return () => {
			emitter.off('stop', stop)
			emitter.off('skip', skip)
		}
	}

	// Detaches a removed phase or task, and each task a removed phase holds.
	#forget(node: PhaseInterface | TaskInterface): void {
		if ('tasks' in node) {
			for (const task of node.tasks.tasks()) this.#detach(task)
		}
		this.#detach(node)
	}

	// Adds a release beside any the entity already holds, so one detach runs both.
	#subscribe(entity: PhaseInterface, release: () => void): void {
		this.#subscriptions.set(entity, [...(this.#subscriptions.get(entity) ?? []), release])
	}

	#detach(entity: WorkflowInterface | PhaseInterface | TaskInterface): void {
		for (const release of this.#subscriptions.get(entity) ?? []) release()
		this.#subscriptions.delete(entity)
	}

	// Journals a status a `stop` or `skip` call forced, then aborts the handles under it. A workflow or
	// phase status derived from the children carries no override and replays from them; a task
	// listener hears only the caller, because the runner detaches it before its own move.
	#force(entity: WorkflowInterface | PhaseInterface | TaskInterface, event: 'stop' | 'skip'): void {
		const [workflow, path, forced] =
			'phases' in entity
				? [entity, [], entity.snapshot().override !== undefined]
				: 'tasks' in entity
					? [entity.workflow, [entity.id], entity.snapshot().override !== undefined]
					: [entity.workflow, computeTaskPath(entity), true]
		if (forced) void this.#record(workflow, { event, path })
		this.#abort(entity)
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
		void this.#record(workflow, { event, path: [] })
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
		// The workflow `stop` listener journals the forced status.
		if (!matchesTerminal(workflow.status)) workflow.stop()
		this.#abort(workflow)
		if (!this.#dispatched.has(workflow)) {
			void this.#finish(workflow)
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

	#dispatch(id: string): Promise<unknown> {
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
			// The dispatch settles after the final writes and before the run queue destroys, so a rejection
			// here is the job removal, which leaves the job behind, under the `destroy` method too.
			void dispatch.then(this.#publish.bind(this, workflow, buildFault('final', error)))
			return
		}
		if (this.#destroying === undefined) this.#fault(workflow, error)
		this.#abort(workflow)
		void this.#finish(workflow)
		this.#settle(workflow)
	}

	#crash(workflow: WorkflowInterface, error: unknown): Promise<unknown> {
		this.#fault(workflow, error)
		return this.#finish(workflow)
	}

	// Returns the final snapshot write, so the run queue removes a durable run's job after it.
	#finish(workflow: WorkflowInterface): Promise<unknown> {
		if (!this.#signals.has(workflow)) return this.#finals.get(workflow) ?? Promise.resolve()
		this.#sweep(workflow, workflow.phases.phases())
		this.#detach(workflow)
		for (const phase of workflow.phases.phases()) this.#forget(phase)
		this.#timeouts.get(workflow)?.clear()
		this.#timeouts.delete(workflow)
		this.#signals.delete(workflow)
		this.#aborts.delete(workflow)
		this.#budgets.delete(workflow)
		const persistence = this.#persistences.get(workflow)
		if (persistence === undefined) return Promise.resolve()
		const final = persistence.finalize()
		this.#finals.set(workflow, final)
		return final
	}

	// Settles at once without storage, and after the final snapshot write with it.
	#settle(workflow: WorkflowInterface): void {
		const final = this.#finals.get(workflow)
		if (final === undefined) this.#publish(workflow, undefined, undefined)
		else void final.then(this.#publish.bind(this, workflow, undefined))
	}

	// Resolves the run with its result, or rejects it with its fault; a failed job removal settles a durable run not durable.
	#publish(workflow: WorkflowInterface, removal: WorkflowFault | undefined, final: unknown): void {
		const deferred = this.#deferreds.get(workflow)
		if (deferred === undefined) return
		const persistence = this.#persistences.get(workflow)
		this.#deferreds.delete(workflow)
		this.#dispatched.delete(workflow)
		this.#persistences.delete(workflow)
		this.#finals.delete(workflow)
		if (this.#faults.has(workflow)) {
			const fault = this.#faults.get(workflow)
			this.#faults.delete(workflow)
			deferred.reject(fault)
			return
		}
		const fault = persistence?.fault ?? removal
		const result = buildWorkflowResult(
			workflow,
			persistence === undefined ? undefined : final === true && fault === undefined,
			fault,
		)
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

	#start(
		workflow: WorkflowInterface,
		phase: PhaseInterface,
		signal: AbortSignal,
	): Promise<unknown> {
		if (signal.aborted || matchesTerminal(phase.status)) return Promise.resolve()
		const tasks = phase.tasks.tasks()
		// A phase with no task derives the `pending` status forever, so the runner moves it through the `skip` row.
		if (tasks.length === 0) {
			const transition = this.#lifecycle.transition({
				from: phase.status,
				event: 'skip',
				retryable: false,
			})
			if (!transition.accepted) return Promise.resolve()
			// The phase listeners detach first, so the runner's own skip writes no second entry.
			this.#detach(phase)
			phase.skip()
			return this.#record(workflow, { event: 'skip', path: [phase.id], rule: transition.rule })
		}
		// A recovered bailing phase that holds a failed task launches nothing, as the live bail stops each sibling.
		if (phase.bail && tasks.some((task) => task.status === 'failed')) return this.#conclude(phase)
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
		const append = this.#append.bind(this, phase)
		phase.emitter.on('pause', hold)
		phase.emitter.on('resume', hold)
		phase.emitter.on('add', append)
		this.#subscribe(phase, () => {
			phase.emitter.off('pause', hold)
			phase.emitter.off('resume', hold)
			phase.emitter.off('add', append)
		})
		// A recovered `running` task holds no attempt yet, so it launches beside the pending ones.
		for (const task of tasks) {
			if (!matchesTerminal(task.status)) void this.#launch(phase, task)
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
		const startWrite = this.#record(task.workflow, {
			event: 'start',
			path: computeTaskPath(task),
			attempt: ordinal,
			rule: transition.rule,
		})
		// The `start` entry precedes the lease; a failed write has already aborted the run.
		if (this.#persistences.has(task.workflow) && !(await startWrite)) return undefined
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
			const outcome = await this.#lease(task, ordinal, signal)
			if (task.attempts !== ordinal) return undefined
			// A handler that settled first keeps its outcome, so a later sibling bail cannot change it.
			const settlement = this.#lifecycle.settle({
				aborted: outcome === undefined && abort.aborted,
				expired: outcome === undefined && deadline?.expired === true,
				rejected: outcome === undefined || !outcome.success,
				retryable: matchesRetryable(task.attempts, task.retries),
			})
			const [event, settlementWrite] = this.#apply(
				task,
				settlement,
				outcome ?? failure(signal.reason),
			)
			// The settlement entry precedes the queue entry's settle, which the next phase waits on; a run
			// without storage skips the wait, so its settle takes no extra microtask turn.
			if (this.#persistences.has(task.workflow)) await settlementWrite
			return event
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
		const start = await settle(() => this.#warm(signal))
		if (signal.aborted) return undefined
		if (!start.success) throw start.error
		const lease = await settle(() => this.#pool.acquire(signal))
		if (!lease.success) {
			if (signal.aborted) return undefined
			throw lease.error
		}
		if (signal.aborted) {
			lease.value.release()
			return undefined
		}
		const release = lease.value.release.bind(lease.value)
		const controller = new TaskController<TResource>({ ...options, resource: lease.value.value })
		const call = this.#invoke(task.behavior, controller)
		void call.then(release)
		return this.#race(call, signal)
	}

	// Under a `min` floor, queued acquires never create before the `start()` call, so the first lease starts the
	// pool; the wait ends at the attempt abort, which leaves the pending start to the pool.
	#warm(signal: AbortSignal): Promise<void> {
		if (this.#starting === undefined) {
			const starting = this.#pool.start()
			this.#starting = starting
			void starting.then(undefined, () => {
				this.#starting = undefined
			})
		}
		const abandon = Promise.withResolvers<undefined>()
		if (signal.aborted) abandon.resolve(undefined)
		else signal.addEventListener('abort', this.#abandon.bind(this, abandon), { once: true })
		return Promise.race([this.#starting, abandon.promise])
	}

	#race(
		call: Promise<Result<JSONValue, unknown>>,
		signal: AbortSignal,
	): Promise<Result<JSONValue, unknown> | undefined> {
		const abandon = Promise.withResolvers<undefined>()
		if (signal.aborted) abandon.resolve(undefined)
		else signal.addEventListener('abort', this.#abandon.bind(this, abandon), { once: true })
		return Promise.race([call, abandon.promise])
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
						`Behavior ${preview(behavior)} is not registered in the options.functions registry; register it there or name one of ${renderList(Object.keys(this.#functions).map((name) => preview(name)))}`,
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
	): readonly [LifecycleEvent | undefined, Promise<boolean>] {
		const { event } = settlement
		const transition = this.#lifecycle.transition({
			from: task.status,
			event,
			retryable: matchesRetryable(task.attempts, task.retries),
		})
		if (!transition.accepted) return [undefined, Promise.resolve(true)]
		// The next attempt launches through the same table from the phase queue, whose `start` entry records it.
		if (event === 'start') return [event, Promise.resolve(true)]
		if (event === 'complete' && outcome.success) task.complete(outcome.value)
		const write =
			event === 'fail'
				? this.#fail(
						task,
						{
							origin: settlement.origin ?? 'handler',
							message:
								settlement.origin === 'timeout' || outcome.success
									? `Attempt ${task.attempts} of task ${preview(task.id)} passed its ${task.timeout ?? 0} ms deadline`
									: errorToMessage(outcome.error),
						},
						transition.rule,
					)
				: this.#enact(task, event, transition.rule)
		if (event === 'fail' && task.phase.bail) this.#abort(task.phase)
		return [event, write]
	}

	// Fails a task with its normalized failure and records the `fail` entry with its result.
	#fail(task: TaskInterface, cause: TaskFailure, rule: string): Promise<boolean> {
		task.fail(normalizeTaskFailure(cause))
		return this.#enact(task, 'fail', rule)
	}

	// Settles each task no attempt holds: a running task as an aborted attempt, a pending one by its cause.
	#sweep(workflow: WorkflowInterface, phases: readonly PhaseInterface[]): void {
		for (const task of collectTasks(phases)) {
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
			if (transition.accepted) void this.#enact(task, event, transition.rule)
		}
	}

	// Moves a task by a `stop` or `skip` event and records any accepted event with its result; the
	// task listener detaches first, so the runner's own move writes no second entry.
	#enact(task: TaskInterface, event: LifecycleEvent, rule: string): Promise<boolean> {
		this.#detach(task)
		if (event === 'stop') task.stop()
		else if (event === 'skip') task.skip()
		return this.#record(task.workflow, {
			event,
			path: computeTaskPath(task),
			rule,
			...pickDefined({ result: task.result }),
		})
	}

	// Journals one entry of a durable run in call order; a failed write aborts the run, which settles with the fault.
	#record(workflow: WorkflowInterface, entry: WorkflowEntryInput): Promise<boolean> {
		const persistence = this.#persistences.get(workflow)
		if (persistence === undefined || this.#finals.has(workflow)) return Promise.resolve(true)
		return persistence
			.record(entry)
			.then(this.#confirm.bind(this, workflow), this.#refuse.bind(this, workflow))
	}

	// Confirms a stored write, and refuses the run's next step when the write did not store.
	#confirm(workflow: WorkflowInterface, stored: boolean): boolean {
		return stored || this.#refuse(workflow)
	}

	// Refuses the run's next step by aborting its handle after a write it could not store.
	#refuse(workflow: WorkflowInterface): boolean {
		this.#aborts.get(workflow)?.abort()
		return false
	}
}
