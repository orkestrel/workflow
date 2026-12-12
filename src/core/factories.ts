import type {
	FlowPacerInterface,
	FlowRunnerInterface,
	FlowRunnerOptions,
	HostOperationFunction,
	HostOperationInterface,
	HostOperationOptions,
	LifecycleInterface,
	LifecycleOptions,
	PooledWorkflowRunnerOptions,
	WorkflowDefinition,
	WorkflowInterface,
	WorkflowManagerInterface,
	WorkflowManagerOptions,
	WorkflowOptions,
	WorkflowPersistenceInterface,
	WorkflowPersistenceOptions,
	WorkflowEntryRow,
	WorkflowJournalStoreInterface,
	WorkflowSnapshotRow,
	WorkflowSnapshotStoreInterface,
	WorkflowRegistry,
	WorkflowRunnerEventMap,
	WorkflowRunnerInterface,
	WorkflowRunnerMountOptions,
	WorkflowRunnerOptions,
	WorkflowStorage,
	WorkflowStorageOptions,
} from './types.js'
import type { TableInterface } from '@orkestrel/database'
import type { PoolOptions } from '@orkestrel/pool'
import {
	attempt,
	defaultOption,
	isNonEmptyString,
	isNumber,
	isObject,
	lazyOption,
	optionalOption,
	requiredOption,
	resolveOptions,
	stringShape,
} from '@orkestrel/contract'
import { createInMemoryQueueStore, DatabaseQueueStore } from '@orkestrel/queue'
import { silenceContract, workflowDefinitionContract } from './contracts.js'
import { WorkflowError } from './errors.js'
import { FlowPacer } from './FlowPacer.js'
import { FlowRunner } from './FlowRunner.js'
import {
	admitDefinition,
	buildWorkflowOptionError,
	buildWorkflowOptionFields,
	definitionToSnapshot,
} from './helpers.js'
import { HostOperation } from './HostOperation.js'
import { Lifecycle } from './Lifecycle.js'
import { DatabaseWorkflowJournalStore } from './stores/DatabaseWorkflowJournalStore.js'
import { DatabaseWorkflowSnapshotStore } from './stores/DatabaseWorkflowSnapshotStore.js'
import { InMemoryWorkflowJournalStore } from './stores/InMemoryWorkflowJournalStore.js'
import { InMemoryWorkflowSnapshotStore } from './stores/InMemoryWorkflowSnapshotStore.js'
import {
	isClock,
	isEmitterErrorHandler,
	isEmitterHooks,
	isFlowPacer,
	isLifecycle,
	isSnapshotStore,
	isWorkflowDatabase,
	isWorkflowRegistry,
	isWorkflowStorage,
} from './validators.js'
import { Workflow } from './Workflow.js'
import { WorkflowManager } from './WorkflowManager.js'
import { WorkflowPersistence } from './WorkflowPersistence.js'
import { WorkflowRunner } from './WorkflowRunner.js'

/**
 * Creates a {@link LifecycleInterface} that evaluates the four lifecycle tables one time and
 * answers by lookup.
 *
 * @remarks
 * The `reason` option is a borrowed engine with a logical reasoner registered, which
 * construction never destroys. Default: an engine construction builds and destroys.
 *
 * @param options - The {@link LifecycleOptions} bag
 * @returns The evaluated lifecycle
 * @throws Thrown when a table does not settle or an option is malformed, as a `WorkflowError`
 * instance with the `INVARIANT` code
 *
 * @example
 * ```ts
 * const lifecycle = createLifecycle()
 * lifecycle.transition({ from: 'pending', event: 'start', retryable: true }).to // 'running'
 * lifecycle.settle({ aborted: false, expired: true, rejected: false, retryable: false })
 * // { event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' }
 * ```
 */
export function createLifecycle(options?: LifecycleOptions): LifecycleInterface {
	return new Lifecycle(options)
}

// === Entities

/**
 * Creates a live {@link WorkflowInterface} tree from a definition, every node in the `pending`
 * status.
 *
 * @remarks
 * The definition is admitted whole through the `workflowDefinitionContract` contract. The `bail`
 * option sets the workflow policy and the policy of every phase that declares none; a phase that
 * declares its own keeps it. Default: the definition's `bail` field, else the `DEFAULT_BAIL`
 * constant. The `lifecycle` option defaults to one built evaluator the whole tree shares, and the
 * `now` option to the `Date.now` function; every other option reaches the tree unchanged.
 *
 * @param definition - The {@link WorkflowDefinition} to build the tree from
 * @param options - The {@link WorkflowOptions} bag
 * @returns The live workflow
 * @throws Thrown when the definition is refused, listing every fault under the `context.faults`
 * field and every repeated id under the `context.duplicates` field, or when an option is malformed
 * or unknown, as a `WorkflowError` instance with the `SCHEDULE` code
 *
 * @example
 * ```ts
 * const workflow = createWorkflow(
 * 	{
 * 		id: 'release',
 * 		name: 'Release',
 * 		phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
 * 	},
 * 	{ now: () => 1_700_000_000_000 },
 * )
 * workflow.phase('build')?.task('compile')?.start()
 * workflow.status // 'running'
 * ```
 */
export function createWorkflow(
	definition: WorkflowDefinition,
	options?: WorkflowOptions,
): WorkflowInterface {
	const resolved = resolveOptions(
		options,
		{
			...buildWorkflowOptionFields(silenceContract.is),
			lifecycle: lazyOption(isLifecycle, () => new Lifecycle()),
			now: defaultOption(isClock, Date.now),
		},
		{
			door: 'createWorkflow',
			refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'createWorkflow', fault),
		},
	)
	const admitted = admitDefinition(
		workflowDefinitionContract,
		definition,
		'SCHEDULE',
		'Workflow definition',
	)
	if (!admitted.success) throw admitted.error
	const { bail, ...mount } = resolved
	return new Workflow(definitionToSnapshot(admitted.value, mount.now(), bail), mount)
}

/**
 * Creates a {@link WorkflowManagerInterface} registry whose trees share one evaluator and one
 * clock.
 *
 * @remarks
 * The `store` option backs the `open` and `save` methods and must carry callable `get`, `set`,
 * and `delete` members. Default: the manager is registry-only. The `lifecycle` option defaults to
 * one built evaluator and the `now` option to the `Date.now` function; the factory passes the
 * resolved bag to the `WorkflowManager` constructor.
 *
 * @param options - The {@link WorkflowManagerOptions} bag
 * @returns The empty manager
 * @throws Thrown when an option is malformed or unknown, as a `WorkflowError` instance with the
 * `SCHEDULE` code whose `context.door` field names the `createWorkflowManager` factory
 *
 * @example
 * ```ts
 * const manager = createWorkflowManager()
 * const workflow = manager.add({ id: 'release', name: 'Release', phases: [] })
 * manager.count // 1
 * ```
 */
export function createWorkflowManager(options?: WorkflowManagerOptions): WorkflowManagerInterface {
	const resolved = resolveOptions(
		options,
		{
			store: optionalOption(isSnapshotStore),
			lifecycle: lazyOption(isLifecycle, () => new Lifecycle()),
			now: defaultOption(isClock, Date.now),
		},
		{
			door: 'createWorkflowManager',
			refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'createWorkflowManager', fault),
		},
	)
	return new WorkflowManager(resolved)
}

// === Generic substrate

/**
 * Creates a one-shot {@link FlowRunnerInterface} over one flow handler.
 *
 * @param options - The {@link FlowRunnerOptions} bag
 * @returns The idle runner
 * @throws Thrown when an option is missing, malformed, or unknown, or the queue refuses one, as a
 * `WorkflowError` instance with the `SCHEDULE` code whose `cause` option is the queue error when
 * the queue refused it
 *
 * @example
 * ```ts
 * const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input * 2 })
 * await runner.execute([1, 2]) // [2, 4]
 * ```
 */
export function createFlowRunner<TInput, TResult>(
	options: FlowRunnerOptions<TInput, TResult>,
): FlowRunnerInterface<TInput, TResult> {
	return new FlowRunner(options)
}

/**
 * Creates a portable {@link FlowPacerInterface} that paces work on the host's timer turns.
 *
 * @example
 * ```ts
 * const pacer = createFlowPacer()
 * await pacer.yield({ priority: 'background' })
 * await pacer.delay(50)
 * ```
 */
export function createFlowPacer(): FlowPacerInterface {
	return new FlowPacer()
}

/**
 * Creates a {@link HostOperationInterface} over one abortable host operation.
 *
 * @param start - The function that arms the operation and returns its release
 * @param options - The {@link HostOperationOptions} bag
 * @returns The armed operation, whose `promise` getter settles one time
 *
 * @example
 * ```ts
 * const operation = createHostOperation((complete) => {
 * 	const handle = setTimeout(complete, 10)
 * 	return () => clearTimeout(handle)
 * })
 * await operation.promise
 * ```
 */
export function createHostOperation(
	start: HostOperationFunction,
	options?: HostOperationOptions,
): HostOperationInterface {
	return new HostOperation(start, options)
}

/**
 * Creates an abortable host delay that resolves after `ms` milliseconds.
 *
 * @remarks
 * The host timer receives the `ms` argument as given. An abort of the `signal` option clears the
 * timer and rejects with the signal's exact reason.
 *
 * @param ms - The delay in milliseconds
 * @param options - The {@link HostOperationOptions} bag
 * @returns A promise that resolves after the delay, or rejects with the abort reason or with a
 * `WorkflowError` instance with the `SCHEDULE` code for a malformed option
 *
 * @example
 * ```ts
 * const controller = new AbortController()
 * await createHostDelay(25, { signal: controller.signal })
 * ```
 */
export function createHostDelay(ms: number, options?: HostOperationOptions): Promise<void> {
	return createHostOperation((complete) => {
		const handle = setTimeout(complete, ms)
		return () => clearTimeout(handle)
	}, options).promise
}

// === Stores

/**
 * Creates an empty {@link InMemoryWorkflowJournalStore} journal.
 *
 * @returns The journal, which holds its entries for the life of the instance
 *
 * @example
 * ```ts
 * const journal = createInMemoryWorkflowJournalStore()
 * await journal.load('release') // []
 * ```
 */
export function createInMemoryWorkflowJournalStore(): WorkflowJournalStoreInterface {
	return new InMemoryWorkflowJournalStore()
}

/**
 * Creates a {@link DatabaseWorkflowJournalStore} journal over one `entries` table.
 *
 * @param table - The `entries` table of a database created on the `WORKFLOW_TABLES` constant
 * @returns The journal
 *
 * @example
 * ```ts
 * const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
 * const journal = createDatabaseWorkflowJournalStore(database.table('entries'))
 * ```
 */
export function createDatabaseWorkflowJournalStore(
	table: TableInterface<WorkflowEntryRow>,
): WorkflowJournalStoreInterface {
	return new DatabaseWorkflowJournalStore(table)
}

/**
 * Creates an empty {@link InMemoryWorkflowSnapshotStore} snapshot cache.
 *
 * @returns The cache, which holds its snapshots for the life of the instance
 *
 * @example
 * ```ts
 * const snapshots = createInMemoryWorkflowSnapshotStore()
 * await snapshots.get('release') // undefined
 * ```
 */
export function createInMemoryWorkflowSnapshotStore(): WorkflowSnapshotStoreInterface {
	return new InMemoryWorkflowSnapshotStore()
}

/**
 * Creates a {@link DatabaseWorkflowSnapshotStore} snapshot cache over one `snapshots` table.
 *
 * @param table - The `snapshots` table of a database created on the `WORKFLOW_TABLES` constant
 * @returns The cache
 *
 * @example
 * ```ts
 * const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
 * const snapshots = createDatabaseWorkflowSnapshotStore(database.table('snapshots'))
 * ```
 */
export function createDatabaseWorkflowSnapshotStore(
	table: TableInterface<WorkflowSnapshotRow>,
): WorkflowSnapshotStoreInterface {
	return new DatabaseWorkflowSnapshotStore(table)
}

/**
 * Creates the {@link WorkflowStorage} stores a durable runner composes, bound to the `entries`,
 * `snapshots`, and `jobs` tables of one database.
 *
 * @remarks
 * The `database` option is the injected database, created on the `WORKFLOW_TABLES` constant over
 * any driver; the stores own no driver and never close it. The `jobs` store is the queue
 * package's database store over the `jobs` table.
 *
 * @param options - The {@link WorkflowStorageOptions} bag
 * @returns The frozen stores
 * @throws Thrown when an option is missing, malformed, or unknown, as a `WorkflowError` instance
 * with the `SCHEDULE` code whose `context.door` field names the `createWorkflowStorage` factory, or
 * when the database refuses a table handle, as a `WorkflowError` instance with the `STORAGE` code
 * whose `cause` option is the refusal
 *
 * @example
 * ```ts
 * const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
 * const { journal, snapshots, jobs } = createWorkflowStorage({ database })
 * ```
 */
export function createWorkflowStorage(options: WorkflowStorageOptions): WorkflowStorage {
	const { database } = resolveOptions(
		options,
		{ database: requiredOption(isWorkflowDatabase, { limit: 'a workflow database' }) },
		{
			door: 'createWorkflowStorage',
			refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'createWorkflowStorage', fault),
		},
	)
	const outcome = attempt(() => ({
		entries: database.table('entries'),
		snapshots: database.table('snapshots'),
		jobs: database.table('jobs'),
	}))
	if (!outcome.success) {
		throw new WorkflowError('createWorkflowStorage could not open the workflow tables', {
			code: 'STORAGE',
			cause: outcome.error,
		})
	}
	return Object.freeze({
		journal: new DatabaseWorkflowJournalStore(outcome.value.entries),
		snapshots: new DatabaseWorkflowSnapshotStore(outcome.value.snapshots),
		jobs: new DatabaseQueueStore(outcome.value.jobs),
	})
}

/**
 * Creates the {@link WorkflowStorage} stores held in memory, for a runner that needs no
 * durability.
 *
 * @returns The frozen stores, each empty
 *
 * @example
 * ```ts
 * const { journal, snapshots, jobs } = createInMemoryWorkflowStorage()
 * await journal.load('release') // []
 * ```
 */
export function createInMemoryWorkflowStorage(): WorkflowStorage {
	return Object.freeze({
		journal: new InMemoryWorkflowJournalStore(),
		snapshots: new InMemoryWorkflowSnapshotStore(),
		jobs: createInMemoryQueueStore(stringShape()),
	})
}

// === Runner

/**
 * Creates the {@link WorkflowPersistenceInterface} journal writer of one durable run over a live
 * tree and its storage.
 *
 * @param options - The {@link WorkflowPersistenceOptions} bag
 * @returns The writer, observing the tree's structural edits
 * @throws Thrown when a field is missing, malformed, or unknown, as a `WorkflowError` instance with
 * the `SCHEDULE` code
 *
 * @example
 * ```ts
 * // RELEASE_TREE: a live workflow tree whose id is `release`
 * const persistence = createWorkflowPersistence({
 * 	workflow: RELEASE_TREE,
 * 	storage: createInMemoryWorkflowStorage(),
 * 	owner: 'runner-a',
 * 	now: () => 1_700_000_000_000,
 * })
 * persistence.sequence // undefined
 * ```
 */
export function createWorkflowPersistence(
	options: WorkflowPersistenceOptions,
): WorkflowPersistenceInterface {
	return new WorkflowPersistence(options)
}

/**
 * Creates a {@link WorkflowRunnerInterface} that runs live workflow trees, without a pool or with
 * one, over one evaluator, one clock, and one pacer.
 *
 * @remarks
 * Resolves the {@link WorkflowRunnerMountOptions} bag the `WorkflowRunner` constructor takes, with
 * these defaults:
 * - `pacer` option: Default: the `createFlowPacer()` call.
 * - `functions` option: Default: an empty registry.
 * - `lifecycle` option: Default: one built evaluator.
 * - `now` option: Default: the `Date.now` function.
 * - `owner` field: Default: a random universally unique identifier (UUID).
 * - `pool` option: Default: a stand-in pool whose `create` hook returns the `undefined` value and
 *   whose record count is unbounded, so every handler reads the `controller.resource` field as the
 *   `undefined` value.
 *
 * @param options - The {@link WorkflowRunnerOptions} or {@link PooledWorkflowRunnerOptions} bag
 * @returns The runner, holding no run
 * @throws Thrown when an option is malformed or unknown, or when the pool or the run queue refuses
 * an option, as a `WorkflowError` instance with the `SCHEDULE` code
 *
 * @example Run a workflow
 * ```ts
 * import { createWorkflowRunner } from '@orkestrel/workflow'
 *
 * const runner = createWorkflowRunner({ functions: { compile: () => 'built' } })
 * const result = await runner.execute({
 * 	id: 'release',
 * 	name: 'Release',
 * 	phases: [
 * 		{
 * 			id: 'build',
 * 			name: 'Build',
 * 			tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
 * 		},
 * 	],
 * })
 * result.status // 'completed'
 * ```
 */
export function createWorkflowRunner(options?: WorkflowRunnerOptions): WorkflowRunnerInterface
export function createWorkflowRunner<TResource>(
	options: PooledWorkflowRunnerOptions<TResource>,
): WorkflowRunnerInterface
export function createWorkflowRunner(
	options?: WorkflowRunnerOptions | PooledWorkflowRunnerOptions<unknown>,
): WorkflowRunnerInterface {
	const resolved: WorkflowRunnerMountOptions<unknown> = resolveOptions(
		options,
		{
			on: optionalOption(isEmitterHooks<WorkflowRunnerEventMap>),
			error: optionalOption(isEmitterErrorHandler),
			pacer: lazyOption(isFlowPacer, createFlowPacer),
			functions: defaultOption(
				(value): value is WorkflowRegistry<unknown> => isWorkflowRegistry(value),
				{},
			),
			storage: optionalOption(isWorkflowStorage),
			lifecycle: lazyOption(isLifecycle, () => new Lifecycle()),
			concurrency: optionalOption(isNumber),
			owner: lazyOption(isNonEmptyString, () => globalThis.crypto.randomUUID()),
			now: defaultOption(isClock, Date.now),
			pool: defaultOption((value): value is PoolOptions<unknown> => isObject(value), {
				create: () => undefined,
			}),
		},
		{
			door: 'createWorkflowRunner',
			refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'createWorkflowRunner', fault),
		},
	)
	return new WorkflowRunner<unknown>(resolved)
}
