import type { LifecycleInterface, LifecycleOptions } from './types.js'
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
