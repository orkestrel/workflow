import type {
	FlowPacerInterface,
	FlowRunnerInterface,
	FlowRunnerOptions,
	HostOperationFunction,
	HostOperationInterface,
	HostOperationOptions,
	LifecycleInterface,
	LifecycleOptions,
} from './types.js'
import { FlowPacer } from './FlowPacer.js'
import { FlowRunner } from './FlowRunner.js'
import { HostOperation } from './HostOperation.js'
import { Lifecycle } from './Lifecycle.js'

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
 * @returns The pacer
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
 * Creates a {@link HostOperationInterface} over one cancellable host operation.
 *
 * @param start - The function that arms the operation and returns its release
 * @param options - The {@link HostOperationOptions} bag
 * @returns The armed operation, whose `promise` settles one time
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
 * Creates a cancellable host delay that resolves after `ms` milliseconds.
 *
 * @remarks
 * The host timer receives `ms` as given. An abort of the `signal` option clears the timer and
 * rejects with the signal's exact reason.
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
