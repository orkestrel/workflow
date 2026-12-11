import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'
import { readHostPair } from './helpers.js'

/**
 * Represents the idle pacer: the `yield` method resumes the caller when the host is idle, and
 * the `delay` method resumes it after a real timer.
 *
 * @remarks
 * - **Host turn.** When the host exposes both the `requestIdleCallback` and `cancelIdleCallback`
 *   functions, the `yield` method waits on one idle callback.
 * - **Fallback.** Where either function is absent, the `yield` method resumes on a later host
 *   turn through a zero-delay timer. The `delay` method always waits on a real timer.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and clears the idle callback; an already-aborted signal requests nothing. The caller
 *   signal's listener methods are never called.
 * - **Priority.** The `priority` option is accepted and ignored, because idle scheduling has no
 *   priority dimension.
 *
 * @example
 * ```ts
 * const pacer = new IdlePacer()
 * await pacer.yield() // resumes when the host is idle
 * ```
 */
export class IdlePacer implements FlowPacerInterface {
	/** Resumes the caller when the host is idle, or on a zero-delay timer where idle callbacks are absent. */
	yield(options?: FlowPacerOptions): Promise<void> {
		const idle = readHostPair('requestIdleCallback', 'cancelIdleCallback')
		const hostOptions = pickDefined({ signal: options?.signal })
		if (idle === undefined) return createHostDelay(0, hostOptions)
		return createHostOperation((complete) => {
			const handle = idle.request(complete)
			return () => idle.clear(handle)
		}, hostOptions).promise
	}

	/** Resumes the caller after the `ms` interval, through the `setTimeout` function. */
	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}
}
