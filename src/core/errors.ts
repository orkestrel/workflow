import type { WorkflowErrorCode, WorkflowErrorOptions } from './types.js'
import { holds, INTRINSICS, isFunction, isObject } from '@orkestrel/contract'

/**
 * Represents an error the workflow runtime raises for an operation it refuses — a
 * {@link WorkflowErrorCode} (`TRANSITION`, `RESTORE`, `MUTATION`, `SCHEDULE`, `INVARIANT`, or
 * `CLAIM`) beside an optional `context` naming the node or the parameter at fault.
 *
 * @remarks
 * Raised for an illegal lifecycle transition (`TRANSITION`), a structurally invalid
 * {@link import('./types.js').WorkflowSnapshot} boundary (`RESTORE`), a refused structural or
 * activity edit (`MUTATION`), work that cannot be scheduled (`SCHEDULE`), a broken internal
 * invariant (`INVARIANT`), or a journal entry whose id another writer already stored (`CLAIM`).
 * A `catch` branches on `error.code` and never parses the message. The constructor takes the
 * message first, then one {@link WorkflowErrorOptions} object carrying `code` and `context`.
 *
 * @example
 * ```ts
 * throw new WorkflowError('Phase build is not pending', {
 * 	code: 'MUTATION',
 * 	context: { phase: 'build' },
 * })
 * ```
 */
export class WorkflowError extends Error {
	readonly code: WorkflowErrorCode
	readonly context?: Readonly<Record<string, unknown>>

	constructor(message: string, options: WorkflowErrorOptions) {
		super(message)
		INTRINSICS.define(this, Symbol.for('@orkestrel/workflow.WorkflowError'), { value: this })
		this.name = 'WorkflowError'
		this.code = options.code
		if (options.context !== undefined) this.context = options.context
	}
}

/**
 * Narrows an unknown caught value to a {@link WorkflowError}.
 *
 * @remarks
 * Accepts the own self-brand across package copies and subclasses without requiring a name.
 * Requires the global Error prototype boundary, a declared code, and an optional object or
 * callable context. Refuses transparent proxies and contains malformed reads.
 *
 * @param value - The value to test (typically a `catch` binding)
 * @returns True if `value` is a {@link WorkflowError}; false otherwise
 *
 * @example
 * ```ts
 * try {
 * 	task.complete('done')
 * } catch (error) {
 * 	if (isWorkflowError(error) && error.code === 'TRANSITION') retry()
 * }
 * ```
 */
export function isWorkflowError(value: unknown): value is WorkflowError {
	return holds(() => {
		if (!(value instanceof Error) || INTRINSICS.prototype(value) === Error.prototype) return false
		const brand = INTRINSICS.describe(value, Symbol.for('@orkestrel/workflow.WorkflowError'))
		if (brand === undefined || brand.value !== value) return false
		const code: unknown = INTRINSICS.reflect.read(value, 'code')
		const context: unknown = INTRINSICS.reflect.read(value, 'context')
		return (
			(code === 'TRANSITION' ||
				code === 'RESTORE' ||
				code === 'MUTATION' ||
				code === 'SCHEDULE' ||
				code === 'INVARIANT' ||
				code === 'CLAIM') &&
			(context === undefined || isObject(context) || isFunction(context))
		)
	})
}
