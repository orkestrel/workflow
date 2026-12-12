import type { FlowPacerPriority } from '@src/core'

/**
 * Maps each portable {@link FlowPacerPriority} to the priority of the host `postTask` method: the
 * `user` priority to the `'user-blocking'` value, the `normal` priority to the `'user-visible'`
 * value, and the `background` priority to the `'background'` value.
 *
 * @remarks
 * The {@link BrowserPacer} class reads this map to pass the caller's portable priority to the
 * host scheduler.
 */
export const POST_TASK_PRIORITY: Readonly<Record<FlowPacerPriority, string>> = Object.freeze({
	user: 'user-blocking',
	normal: 'user-visible',
	background: 'background',
})
