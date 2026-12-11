import type { LogicalDefinition, ReasonInterface } from '@orkestrel/reason'
import type {
	CollectionEntryInterface,
	LifecycleStatus,
	PhaseDefinition,
	TaskDefinition,
	TaskUpdate,
	WorkflowDefinition,
} from '@src/core'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'

/**
 * Creates a reason engine whose one logical reasoner answers the definition with the given id
 * from a substitute definition and every other definition unchanged.
 *
 * @param id - The id of the definition the substitute replaces
 * @param substitute - The definition the reasoner evaluates in place of that id
 * @returns An engine the caller destroys, with one logical reasoner registered under the
 * `substituted` id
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

const TASK_DEFINITION: TaskDefinition = Object.freeze({
	id: 'compile',
	name: 'Compile',
	behavior: 'tsc',
	retries: 2,
	timeout: 5000,
})

const PHASE_DEFINITION: PhaseDefinition = Object.freeze({
	id: 'build',
	name: 'Build',
	tasks: Object.freeze([TASK_DEFINITION]),
	concurrency: 2,
})

/**
 * Holds one frozen definition at each of the three levels, each level nesting the one before: a
 * `compile` task carrying `behavior`, `retries`, and `timeout` fields, a `build` phase carrying
 * that task and a `concurrency` field, and a `release` workflow carrying that phase.
 *
 * @remarks
 * No level declares a `bail` field, so a projection falls back to the workflow policy.
 */
export const DEFINITION_FIXTURE: {
	readonly task: TaskDefinition
	readonly phase: PhaseDefinition
	readonly workflow: WorkflowDefinition
} = Object.freeze({
	task: TASK_DEFINITION,
	phase: PHASE_DEFINITION,
	workflow: Object.freeze({
		id: 'release',
		name: 'Release',
		phases: Object.freeze([PHASE_DEFINITION]),
	}),
})

/**
 * Builds a collection entry whose `patch` method hands each applied patch to an optional handler.
 *
 * @param id - The entry id
 * @param status - The entry status. Default: `pending`
 * @param handler - The handler each applied patch reaches; omit it to drop the patch
 * @returns The entry
 */
export function buildCollectionEntry(
	id: string,
	status: LifecycleStatus = 'pending',
	handler?: (value: TaskUpdate) => void,
): CollectionEntryInterface<TaskUpdate> {
	return {
		id,
		status,
		patch: (value: TaskUpdate) => {
			handler?.(value)
		},
	}
}
