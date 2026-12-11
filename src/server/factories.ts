import type { FlowPacerInterface } from '@src/core'
import { NodePacer } from './NodePacer.js'

/**
 * Creates the Node {@link FlowPacerInterface} whose `yield` method resumes the caller on a later
 * host turn and whose `delay` method resumes it after a real timer.
 *
 * @example
 * ```ts
 * const pacer = createNodePacer()
 * await pacer.yield() // resumes on a later host turn
 * ```
 */
export function createNodePacer(): FlowPacerInterface {
	return new NodePacer()
}
