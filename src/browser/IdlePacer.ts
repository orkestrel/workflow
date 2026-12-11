import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import type { IdleInterface } from './types.js'
import { isFunction, pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'

/**
 * Represents the idle pacer: `yield` resumes when the host is idle through
 * `requestIdleCallback` and falls back to a zero-delay macrotask where that pair is absent.
 *
 * @remarks
 * - **Host turn.** When `globalThis` exposes both `requestIdleCallback` and
 *   `cancelIdleCallback`, `yield` waits on the idle callback, through a guard (`isFunction`)
 *   and never an `as`.
 * - **Fallback.** Where either member is absent, `yield` waits on a zero-delay timer. The
 *   `delay` method always waits on a real timer.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and cancels the idle callback; an already-aborted signal requests nothing. The core
 *   `HostOperation` owns the listener, so the caller signal's listener methods are never called.
 * - **Priority.** Idle scheduling has no priority dimension, so the `priority` option is
 *   accepted and ignored.
 *
 * @example
 * ```ts
 * const pacer = new IdlePacer()
 * await pacer.yield() // resumes when the host is idle
 * ```
 */
export class IdlePacer implements FlowPacerInterface {
	yield(options?: FlowPacerOptions): Promise<void> {
		const idle = this.#detect()
		const bag = pickDefined({ signal: options?.signal })
		if (idle === undefined) return createHostDelay(0, bag)
		return createHostOperation((complete) => {
			const handle = idle.requestIdleCallback(complete)
			return () => idle.cancelIdleCallback(handle)
		}, bag).promise
	}

	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}

	// Narrows the idle callback pair off `globalThis`, or `undefined` for the fallback.
	#detect(): IdleInterface | undefined {
		const request: unknown = Reflect.get(globalThis, 'requestIdleCallback')
		const cancel: unknown = Reflect.get(globalThis, 'cancelIdleCallback')
		if (!isFunction(request) || !isFunction(cancel)) return undefined
		return {
			requestIdleCallback: (callback) => Number(Reflect.apply(request, globalThis, [callback])),
			cancelIdleCallback: (handle) => {
				Reflect.apply(cancel, globalThis, [handle])
			},
		}
	}
}
