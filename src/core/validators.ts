import type { ReasonInterface } from '@orkestrel/reason'
import { isFunction, objectOf } from '@orkestrel/contract'

/**
 * Checks whether a value carries a function-valued `reason` member, the one member the lifecycle
 * calls on a borrowed engine.
 *
 * @remarks
 * Reads the `reason` member through the `Reflect.get` function, so a prototype method satisfies the check. A
 * revoked proxy or a throwing accessor yields `false` rather than a throw.
 *
 * @param value - The value to check
 * @returns True if `value` is a non-array object or function whose `reason` member is a
 * function; false otherwise
 *
 * @example
 * ```ts
 * isReasonHolder(createReason({ reasoners: [createLogicalReasoner()] })) // true
 * isReasonHolder({ reason: 'logical' }) // false
 * ```
 */
export function isReasonHolder(value: unknown): value is ReasonInterface {
	return objectOf({ reason: isFunction })(value)
}
