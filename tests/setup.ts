import type { LogicalDefinition, ReasonInterface } from '@orkestrel/reason'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'

/**
 * Creates a reason engine whose one logical reasoner answers the definition with the given id
 * from a substitute definition and every other definition unchanged.
 *
 * @param id - The id of the definition the substitute replaces
 * @param substitute - The definition the reasoner evaluates in place of that id
 * @returns An engine the caller destroys, registered as the `substituted` reasoner with `bail`
 * set to `false`
 */
export function createSubstitutedReason(
	id: string,
	substitute: LogicalDefinition,
): ReasonInterface {
	const logical = createLogicalReasoner()
	return createReason({
		reasoners: [
			{
				id: 'substituted',
				reasoning: 'logical',
				supports: (definition) => logical.supports(definition),
				validate: (definition) => logical.validate(definition),
				reason: (subject, definition) =>
					logical.reason(subject, definition.id === id ? substitute : definition),
			},
		],
		bail: false,
	})
}
