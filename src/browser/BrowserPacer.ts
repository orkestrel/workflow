import type { FlowPacerInterface, FlowPacerOptions } from '@src/core'
import { isFunction, isPromise, isRecord, pickDefined } from '@orkestrel/contract'
import { createHostDelay, createHostOperation } from '@src/core'
import { POST_TASK_PRIORITY } from './constants.js'

/**
 * Represents the browser pacer: `yield` posts a task through `scheduler.postTask` at the mapped
 * priority and falls back to a zero-delay macrotask where that API is absent.
 *
 * @remarks
 * - **Host turn.** When `globalThis` exposes a `scheduler` with a `postTask` method, `yield`
 *   posts one task at the priority `POST_TASK_PRIORITY` maps (`normal` when the option is
 *   absent), through a guard (`isRecord`, `isFunction`) and never an `as`.
 * - **Fallback.** Where the API is absent, `yield` waits on a zero-delay timer, so the call
 *   still resumes on a later host turn without a priority. The `delay` method always waits on a
 *   real timer.
 * - **Abort.** A `signal` option that aborts rejects a pending call with the exact signal reason
 *   and aborts the posted task through an owned controller; the caller signal is never handed
 *   to the host. The core `HostOperation` owns the listener, so the caller signal's listener
 *   methods are never called.
 *
 * @example
 * ```ts
 * const pacer = new BrowserPacer()
 * await pacer.yield({ priority: 'background' }) // resumes in a background host task
 * ```
 */
export class BrowserPacer implements FlowPacerInterface {
	yield(options?: FlowPacerOptions): Promise<void> {
		const post = this.#detect()
		const bag = pickDefined({ signal: options?.signal })
		if (post === undefined) return createHostDelay(0, bag)
		const priority = POST_TASK_PRIORITY[options?.priority ?? 'normal']
		return createHostOperation((complete, fail) => {
			const internal = new AbortController()
			const task = post(complete, { priority, signal: internal.signal })
			if (isPromise(task)) void task.catch(fail)
			return () => internal.abort()
		}, bag).promise
	}

	delay(ms: number, options?: FlowPacerOptions): Promise<void> {
		return createHostDelay(ms, pickDefined({ signal: options?.signal }))
	}

	// Narrows the global `scheduler` to its callable `postTask`, or `undefined` for the fallback.
	#detect(): ((callback: () => void, options: Record<string, unknown>) => unknown) | undefined {
		const candidate: unknown = Reflect.get(globalThis, 'scheduler')
		if (!isRecord(candidate)) return undefined
		const post = candidate.postTask
		if (!isFunction(post)) return undefined
		return (callback, options) => Reflect.apply(post, candidate, [callback, options])
	}
}
