import type { FlowPacerInterface } from '@src/core'
import { NodePacer } from './NodePacer.js'

/**
 * Creates the Node {@link FlowPacerInterface} whose `yield` waits on `setImmediate` and whose
 * `delay` waits on `setTimeout`.
 *
 * @returns A {@link FlowPacerInterface} backed by the {@link NodePacer} class
 *
 * @example
 * ```ts
 * const pacer = createNodePacer()
 * await pacer.yield() // resumes on a `setImmediate` host turn
 * ```
 */
export function createNodePacer(): FlowPacerInterface {
	return new NodePacer()
}
