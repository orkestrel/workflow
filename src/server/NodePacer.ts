import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'

/**
 * Represents the Node pacer: `yield` resumes on a `setImmediate` host turn and `delay` on a real
 * `setTimeout`, each through the core host operation.
 *
 * @remarks
 * - **Host turn.** The `yield` method waits on `setImmediate`, so pending I/O callbacks run
 *   before the caller resumes; a microtask never decides the turn.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and clears the pending host handle; an already-aborted signal arms nothing. The core
 *   `HostOperation` owns the listener, so the caller signal's listener methods are never called.
 * - **Priority.** Node has no priority primitive, so the `priority` option is accepted and
 *   ignored.
 *
 * @example
 * ```ts
 * const pacer = new NodePacer()
 * await pacer.yield() // resumes on a `setImmediate` host turn
 * await pacer.delay(25) // resumes after at least 25 ms
 * ```
 */
export class NodePacer implements FlowPacerInterface {
	yield(options?: FlowPacerOptions): Promise<void> {
		return createHostOperation(
			(complete) => {
				const handle = setImmediate(complete)
				return () => clearImmediate(handle)
			},
			pickDefined({ signal: options?.signal }),
		).promise
	}

	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}
}
