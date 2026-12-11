import type { LogicalDefinition, ReasonInterface } from '@orkestrel/reason'
import type { RecorderInterface } from '@orkestrel/test'
import type {
	CollectionEntryInterface,
	FlowPacerPriority,
	LifecycleInterface,
	LifecycleStatus,
	PhaseDefinition,
	TaskDefinition,
	TaskUpdate,
	WorkflowDefinition,
	WorkflowEntry,
} from '@src/core'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import { createRecorder } from '@orkestrel/test'
import { createLifecycle } from '@src/core'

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
 * Holds the one built evaluator every entity test passes as its `lifecycle` option, so each tree
 * a test builds decides through the settled tables.
 *
 * @example
 * ```ts
 * createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE }).status // 'pending'
 * ```
 */
export const LIFECYCLE_FIXTURE: LifecycleInterface = createLifecycle()

/**
 * Represents a settable clock a test owns, whose `now` method answers the held time, so a tree
 * under test stamps each value the test chose without reading the host clock.
 *
 * @param value - The time in milliseconds the clock holds at construction
 *
 * @example
 * ```ts
 * const clock = new TestClock(1_000)
 * const workflow = createWorkflow(definition, { now: () => clock.now() })
 * clock.advance(500)
 * clock.now() // 1_500
 * ```
 */
export class TestClock {
	#value: number

	constructor(value: number) {
		this.#value = value
	}

	/** Returns the held time in milliseconds. */
	now(): number {
		return this.#value
	}

	/** Replaces the held time, which can move it backward. */
	set(value: number): void {
		this.#value = value
	}

	/** Moves the held time forward by a span in milliseconds. */
	advance(span: number): void {
		this.#value += span
	}
}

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

/**
 * Lists each portable pacer priority once, so a pacer test drives every priority through one
 * table.
 */
export const PACER_PRIORITIES: readonly FlowPacerPriority[] = Object.freeze([
	'user',
	'normal',
	'background',
])

/**
 * Replaces the `addEventListener` and `removeEventListener` methods of each signal with one
 * recorder handler, so a test reads every call that reaches a caller signal's listener methods.
 *
 * @param signals - The signals whose listener methods the recorder replaces
 * @returns The recorder that holds the arguments of each listener-method call on any of them
 *
 * @example
 * ```ts
 * const controller = new AbortController()
 * const registrations = recordSignalListeners([controller.signal])
 * controller.signal.addEventListener('abort', () => undefined)
 * registrations.count // 1
 * ```
 */
export function recordSignalListeners(
	signals: readonly AbortSignal[],
): RecorderInterface<readonly unknown[]> {
	const registrations = createRecorder<readonly unknown[]>()
	for (const signal of signals) {
		Object.defineProperty(signal, 'addEventListener', { value: registrations.handler })
		Object.defineProperty(signal, 'removeEventListener', { value: registrations.handler })
	}
	return registrations
}

/**
 * Holds one frozen journal entry: the workflow `pause` entry at sequence 9 of the `release` run,
 * written by the `writer-a` owner, which carries every required member and no optional one.
 *
 * @example
 * ```ts
 * isWorkflowEntry({ ...ENTRY_FIXTURE, owner: '' }) // false
 * ```
 */
export const ENTRY_FIXTURE: WorkflowEntry = Object.freeze({
	id: 'release:0000000000000009',
	run: 'release',
	sequence: 9,
	event: 'pause',
	owner: 'writer-a',
	timestamp: 1_009,
	path: Object.freeze([]),
})
