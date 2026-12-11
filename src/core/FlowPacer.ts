import type { FlowPacerInterface, FlowPacerOptions } from './types.js'
import { pickDefined } from '@orkestrel/contract'
import { createHostDelay } from './factories.js'

/**
 * Represents the portable pacer: each call resolves on a later host turn of a zero-delay or
 * `ms` timer, through the one timer boundary the `createHostDelay` factory arms.
 *
 * @remarks
 * - **Macrotask turn.** The `yield` method waits on a zero-delay timer, not a microtask, so
 *   pending I/O, timers, and rendering run before the caller resumes.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason;
 *   an already-aborted signal arms no timer. A malformed `signal` option rejects with a
 *   `SCHEDULE` {@link WorkflowError} rather than throwing.
 * - **Priority.** The portable default treats every `priority` value the same; a host face can
 *   act on it.
 * - **Range.** The `delay` method passes the `ms` argument to the host timer unchecked, so a
 *   negative or `NaN` value resumes on the next host turn.
 *
 * @example
 * ```ts
 * const pacer = new FlowPacer()
 * await pacer.yield() // resumes on a later host turn
 * await pacer.delay(25) // resumes after at least 25 ms
 * ```
 */
export class FlowPacer implements FlowPacerInterface {
	yield(options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(0, pickDefined({ signal: options?.signal }))
	}

	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}
}
