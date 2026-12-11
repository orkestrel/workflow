import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'
import { readHostPair } from './helpers.js'

/**
 * Represents the frame pacer: the `yield` method resumes the caller before the next paint, and
 * the `delay` method resumes it after a real timer.
 *
 * @remarks
 * - **Host turn.** When the host exposes both the `requestAnimationFrame` and
 *   `cancelAnimationFrame` functions, the `yield` method waits on one frame callback; the host
 *   throttles frames while the tab is hidden.
 * - **Fallback.** Where either function is absent, the `yield` method resumes on a later host
 *   turn through a zero-delay timer. The `delay` method always waits on a real timer, unaligned
 *   to frames.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and clears the frame request; an already-aborted signal requests nothing. The caller
 *   signal's listener methods are never called.
 * - **Priority.** The `priority` option is accepted and ignored, because a frame callback has no
 *   priority dimension.
 *
 * @example
 * ```ts
 * const pacer = new FramePacer()
 * await pacer.yield() // resumes before the next paint
 * ```
 */
export class FramePacer implements FlowPacerInterface {
	/** Resumes the caller before the next paint, or on a zero-delay timer where frame requests are absent. */
	yield(options?: FlowPacerOptions): Promise<void> {
		const frame = readHostPair('requestAnimationFrame', 'cancelAnimationFrame')
		const hostOptions = pickDefined({ signal: options?.signal })
		if (frame === undefined) return createHostDelay(0, hostOptions)
		return createHostOperation((complete) => {
			const handle = frame.request(complete)
			return () => frame.clear(handle)
		}, hostOptions).promise
	}

	/** Resumes the caller after the `ms` interval, through the `setTimeout` function. */
	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}
}
