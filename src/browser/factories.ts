import type { FlowPacerInterface } from '@src/core'
import { BrowserPacer } from './BrowserPacer.js'
import { FramePacer } from './FramePacer.js'
import { IdlePacer } from './IdlePacer.js'

/**
 * Creates the browser {@link FlowPacerInterface} whose `yield` posts a task through
 * `scheduler.postTask` at the requested priority and falls back to a zero-delay macrotask.
 *
 * @returns A {@link FlowPacerInterface} backed by the {@link BrowserPacer} class
 *
 * @example
 * ```ts
 * const pacer = createBrowserPacer()
 * await pacer.yield({ priority: 'background' })
 * ```
 */
export function createBrowserPacer(): FlowPacerInterface {
	return new BrowserPacer()
}

/**
 * Creates the frame {@link FlowPacerInterface} whose `yield` resumes before the next paint
 * through `requestAnimationFrame` and falls back to a zero-delay macrotask.
 *
 * @returns A {@link FlowPacerInterface} backed by the {@link FramePacer} class
 *
 * @example
 * ```ts
 * const pacer = createFramePacer()
 * await pacer.yield() // resumes before the next paint
 * ```
 */
export function createFramePacer(): FlowPacerInterface {
	return new FramePacer()
}

/**
 * Creates the idle {@link FlowPacerInterface} whose `yield` resumes when the host is idle through
 * `requestIdleCallback` and falls back to a zero-delay macrotask.
 *
 * @returns A {@link FlowPacerInterface} backed by the {@link IdlePacer} class
 *
 * @example
 * ```ts
 * const pacer = createIdlePacer()
 * await pacer.yield() // resumes when the host is idle
 * ```
 */
export function createIdlePacer(): FlowPacerInterface {
	return new IdlePacer()
}
