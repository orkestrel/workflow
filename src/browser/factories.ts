import type { FlowPacerInterface } from '@src/core'
import { BrowserPacer } from './BrowserPacer.js'
import { FramePacer } from './FramePacer.js'
import { IdlePacer } from './IdlePacer.js'

/**
 * Creates the browser {@link FlowPacerInterface} whose `yield` method resumes the caller in a
 * host task at the requested priority, or on a zero-delay timer where the host posts no task.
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
 * Creates the frame {@link FlowPacerInterface} whose `yield` method resumes the caller before
 * the next paint, or on a zero-delay timer where the host requests no frame.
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
 * Creates the idle {@link FlowPacerInterface} whose `yield` method resumes the caller when the
 * host is idle, or on a zero-delay timer where the host requests no idle callback.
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
