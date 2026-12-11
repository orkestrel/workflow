import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'

/**
 * Represents the Node pacer: the `yield` method resumes the caller on a later host turn, and
 * the `delay` method resumes it after a real timer.
 *
 * @remarks
 * - **Host turn.** The `yield` method resumes after the I/O callbacks that are pending run, and
 *   a queued microtask runs before the caller resumes.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and clears its pending host handle; an already-aborted signal arms nothing. The caller
 *   signal's listener methods are never called.
 * - **Priority.** The `priority` option is accepted and ignored, because Node has no priority
 *   primitive.
 *
 * @example
 * ```ts
 * const pacer = new NodePacer()
 * await pacer.yield() // resumes on a later host turn
 * await pacer.delay(25) // resumes after at least 25 ms
 * ```
 */
export class NodePacer implements FlowPacerInterface {
	/** Resumes the caller on a later host turn, through the `setImmediate` function. */
	yield(options?: FlowPacerOptions): Promise<void> {
		return createHostOperation(
			(complete) => {
				const handle = setImmediate(complete)
				return () => clearImmediate(handle)
			},
			pickDefined({ signal: options?.signal }),
		).promise
	}

	/** Resumes the caller after the `ms` interval, through the `setTimeout` function. */
	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}
}
