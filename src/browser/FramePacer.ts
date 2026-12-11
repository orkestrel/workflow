import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import type { FrameInterface } from './types.js'
import { isFunction, pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'

/**
 * Represents the frame pacer: `yield` resumes before the next paint through
 * `requestAnimationFrame` and falls back to a zero-delay macrotask where that pair is absent.
 *
 * @remarks
 * - **Host turn.** When `globalThis` exposes both `requestAnimationFrame` and
 *   `cancelAnimationFrame`, `yield` waits on the frame callback, through a guard (`isFunction`)
 *   and never an `as`; the host throttles frames while the tab is hidden.
 * - **Fallback.** Where either member is absent, `yield` waits on a zero-delay timer. The
 *   `delay` method always waits on a real timer, unaligned to frames.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and cancels the frame request; an already-aborted signal requests nothing. The core
 *   `HostOperation` owns the listener, so the caller signal's listener methods are never called.
 * - **Priority.** A frame callback has no priority dimension, so the `priority` option is
 *   accepted and ignored.
 *
 * @example
 * ```ts
 * const pacer = new FramePacer()
 * await pacer.yield() // resumes before the next paint
 * ```
 */
export class FramePacer implements FlowPacerInterface {
	yield(options?: FlowPacerOptions): Promise<void> {
		const frame = this.#detect()
		const bag = pickDefined({ signal: options?.signal })
		if (frame === undefined) return createHostDelay(0, bag)
		return createHostOperation((complete) => {
			const handle = frame.requestAnimationFrame(complete)
			return () => frame.cancelAnimationFrame(handle)
		}, bag).promise
	}

	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}

	// Narrows the animation frame pair off `globalThis`, or `undefined` for the fallback.
	#detect(): FrameInterface | undefined {
		const request: unknown = Reflect.get(globalThis, 'requestAnimationFrame')
		const cancel: unknown = Reflect.get(globalThis, 'cancelAnimationFrame')
		if (!isFunction(request) || !isFunction(cancel)) return undefined
		return {
			requestAnimationFrame: (callback) => Number(Reflect.apply(request, globalThis, [callback])),
			cancelAnimationFrame: (handle) => {
				Reflect.apply(cancel, globalThis, [handle])
			},
		}
	}
}
