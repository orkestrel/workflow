import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import { isFunction, isObject, isPromise, pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'
import { POST_TASK_PRIORITY } from './constants.js'

/**
 * Represents the browser pacer: the `yield` method resumes the caller in a host task at the
 * priority the `priority` option names, and the `delay` method resumes it after a real timer.
 *
 * @remarks
 * - **Host turn.** When the host exposes a `scheduler` object (any object, including a class
 *   instance) with a `postTask` method, the `yield` method posts one task at the priority that
 *   the `POST_TASK_PRIORITY` constant maps (the `normal` priority when the option is absent).
 * - **Fallback.** Where the `postTask` method is absent, the `yield` method resumes on a later
 *   host turn through a zero-delay timer, with no priority. The `delay` method always waits on a
 *   real timer.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and aborts the posted task through a controller the pacer owns; the caller signal never
 *   reaches the host, and its listener methods are never called.
 *
 * @example
 * ```ts
 * const pacer = new BrowserPacer()
 * await pacer.yield({ priority: 'background' }) // resumes in a background host task
 * ```
 */
export class BrowserPacer implements FlowPacerInterface {
	/** Resumes the caller in a host task through the `postTask` method, or on a zero-delay timer. */
	yield(options?: FlowPacerOptions): Promise<void> {
		const post = this.#detect()
		const hostOptions = pickDefined({ signal: options?.signal })
		if (post === undefined) return createHostDelay(0, hostOptions)
		const priority = POST_TASK_PRIORITY[options?.priority ?? 'normal']
		return createHostOperation((complete, fail) => {
			const controller = new AbortController()
			const task = post(complete, { priority, signal: controller.signal })
			if (isPromise(task)) void task.catch(fail)
			return () => controller.abort()
		}, hostOptions).promise
	}

	/** Resumes the caller after the `ms` interval, through the `setTimeout` function. */
	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}

	// Narrows the `scheduler` global (any object, so the real class instance passes) to its callable `postTask` method, or the `undefined` value for the fallback.
	#detect(): ((callback: () => void, options: Record<string, unknown>) => unknown) | undefined {
		const candidate: unknown = Reflect.get(globalThis, 'scheduler')
		if (!isObject(candidate)) return undefined
		const post: unknown = Reflect.get(candidate, 'postTask')
		if (!isFunction(post)) return undefined
		return (callback, options) => Reflect.apply(post, candidate, [callback, options])
	}
}
