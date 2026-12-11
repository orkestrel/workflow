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
	WorkflowEntryEvent,
	WorkflowJournalStoreInterface,
	WorkflowSnapshot,
	WorkflowSnapshotStoreInterface,
} from '@src/core'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import { createRecorder, waitForAbort, waitForDelay } from '@orkestrel/test'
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

/**
 * Scripts how a {@link ScriptedJournalStore} refuses the saves it receives.
 *
 * @remarks
 * - `refusal` is the error a scripted save rejects with; omit it to pass every save through.
 * - `event` scripts only the saves of entries with that event. Default: every save.
 * - `refusals` bounds how many scripted saves reject, counted in arrival order. Default: every one.
 * - `stored` writes the entry through the inner store before the refusal, so the outcome reads as
 *   unknown to the writer. Default: false.
 * - `owner` replaces the owner of that stored copy, so another writer holds the sequence.
 * - `unreadable` is the error every `load` call rejects with.
 * - `delay` is the host timer delay, in milliseconds, a scripted save waits before it refuses.
 *   Default: no wait.
 * - `gate` ends that wait early when it aborts, so a case refuses the write at the moment work
 *   the writer runs without waiting on the write proceeds.
 */
export interface JournalScript {
	readonly refusal?: Error
	readonly event?: WorkflowEntryEvent
	readonly refusals?: number
	readonly stored?: boolean
	readonly owner?: string
	readonly unreadable?: Error
	readonly delay?: number
	readonly gate?: AbortSignal
}

/**
 * Wraps a journal store so a case scripts refused saves and unreadable loads, and records each
 * `save` and `load` call.
 *
 * @example
 * ```ts
 * // BUSY_ERROR: a `STORAGE` workflow error whose cause marks the refusal as retryable
 * const inner = createInMemoryWorkflowStorage()
 * const journal = new ScriptedJournalStore(inner.journal, { refusal: BUSY_ERROR, refusals: 1 })
 * const storage = { ...inner, journal } // the first save rejects, every later save stores
 * journal.saves.count // 0
 * ```
 */
export class ScriptedJournalStore implements WorkflowJournalStoreInterface {
	/** Records the entry of each `save` call, refused or not. */
	readonly saves: RecorderInterface<[WorkflowEntry]> = createRecorder<[WorkflowEntry]>()
	/** Records the run id of each `load` call. */
	readonly loads: RecorderInterface<[string]> = createRecorder<[string]>()
	readonly #inner: WorkflowJournalStoreInterface
	readonly #script: JournalScript

	constructor(inner: WorkflowJournalStoreInterface, script: JournalScript) {
		this.#inner = inner
		this.#script = script
	}

	async save(entry: WorkflowEntry): Promise<void> {
		this.saves.handler(entry)
		const {
			refusal,
			event,
			refusals = Number.POSITIVE_INFINITY,
			stored,
			owner,
			delay,
			gate,
		} = this.#script
		const scripted = this.saves.calls.filter(
			([saved]) => event === undefined || saved.event === event,
		)
		const matched = event === undefined || entry.event === event
		if (refusal === undefined || !matched || scripted.length > refusals)
			return this.#inner.save(entry)
		const waits = [
			...(delay === undefined ? [] : [waitForDelay(delay)]),
			...(gate === undefined ? [] : [waitForAbort(gate)]),
		]
		if (waits.length > 0) await Promise.race(waits)
		if (stored === true) await this.#inner.save({ ...entry, owner: owner ?? entry.owner })
		throw refusal
	}

	load(run: string, after?: number): Promise<readonly WorkflowEntry[]> {
		this.loads.handler(run)
		const { unreadable } = this.#script
		return unreadable === undefined ? this.#inner.load(run, after) : Promise.reject(unreadable)
	}

	remove(run: string): Promise<void> {
		return this.#inner.remove(run)
	}

	clear(): Promise<void> {
		return this.#inner.clear()
	}
}

/**
 * Wraps a snapshot store so every `set` call rejects with one refusal while reads and deletes
 * pass through.
 *
 * @example
 * ```ts
 * // FULL_DISK_ERROR: the error each snapshot write rejects with
 * const inner = createInMemoryWorkflowStorage()
 * const storage = { ...inner, snapshots: new RefusingSnapshotStore(inner.snapshots, FULL_DISK_ERROR) }
 * ```
 */
export class RefusingSnapshotStore implements WorkflowSnapshotStoreInterface {
	readonly #inner: WorkflowSnapshotStoreInterface
	readonly #refusal: Error

	constructor(inner: WorkflowSnapshotStoreInterface, refusal: Error) {
		this.#inner = inner
		this.#refusal = refusal
	}

	get(id: string): Promise<WorkflowSnapshot | undefined> {
		return this.#inner.get(id)
	}

	set(): Promise<void> {
		return Promise.reject(this.#refusal)
	}

	delete(id: string): Promise<void> {
		return this.#inner.delete(id)
	}
}
