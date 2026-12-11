import type {
	FlowPacerInterface,
	FlowRunnerInterface,
	FlowRunnerOptions,
	HostOperationFunction,
	HostOperationInterface,
	HostOperationOptions,
	LifecycleInterface,
	LifecycleOptions,
	PhaseOptions,
	WorkflowDefinition,
	WorkflowEventMap,
	WorkflowInterface,
	WorkflowManagerInterface,
	WorkflowManagerOptions,
	WorkflowOptions,
} from './types.js'
import type { EmitterErrorHandler, EmitterHooks } from '@orkestrel/emitter'
import {
	defaultOption,
	isBoolean,
	isFunction,
	isObject,
	isRecord,
	lazyOption,
	optionalOption,
	resolveOptions,
} from '@orkestrel/contract'
import { silenceContract, workflowDefinitionContract } from './contracts.js'
import { FlowPacer } from './FlowPacer.js'
import { FlowRunner } from './FlowRunner.js'
import { admitDefinition, buildWorkflowOptionError, definitionToSnapshot } from './helpers.js'
import { HostOperation } from './HostOperation.js'
import { Lifecycle } from './Lifecycle.js'
import { isClock, isLifecycle, isSnapshotStore } from './validators.js'
import { Workflow } from './Workflow.js'
import { WorkflowManager } from './WorkflowManager.js'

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
 * @throws Thrown when a table does not settle or an option is malformed, as an `INVARIANT`
 * `WorkflowError` instance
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
 * field and every repeated id under the `context.duplicates` field, or when an option is
 * malformed or unknown, as a `SCHEDULE` `WorkflowError` instance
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
			// A callback carries no checkable signature beyond callability; the tree admits each nested bag.
			on: optionalOption((value): value is EmitterHooks<WorkflowEventMap> => isObject(value)),
			bail: optionalOption(isBoolean),
			error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
			phases: optionalOption((value): value is Readonly<Record<string, PhaseOptions>> =>
				isRecord(value),
			),
			silence: optionalOption(silenceContract.is),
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
 * @throws Thrown when an option is malformed or unknown, as a `SCHEDULE` `WorkflowError` instance
 * whose `context.door` field names the `createWorkflowManager` factory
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
 * `SCHEDULE` `WorkflowError` instance whose `cause` is the queue error when the queue refused it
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
 * `SCHEDULE` `WorkflowError` instance for a malformed option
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
