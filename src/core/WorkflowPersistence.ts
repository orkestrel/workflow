import type {
	PhaseInterface,
	TaskInterface,
	WorkflowEntry,
	WorkflowEntryInput,
	WorkflowFault,
	WorkflowInterface,
	WorkflowPersistenceInterface,
	WorkflowPersistenceOptions,
	WorkflowStorage,
} from './types.js'
import {
	errorToMessage,
	isNonEmptyString,
	optionalOption,
	pickDefined,
	requiredOption,
	resolveOptionFields,
	settle,
} from '@orkestrel/contract'
import { JOURNAL_RETRIES } from './constants.js'
import { isWorkflowError } from './errors.js'
import {
	buildClaimError,
	buildEntryId,
	buildWorkflowOptionError,
	computeTaskPath,
	inferCheckpoint,
	matchesTransient,
	phaseSnapshotToDefinition,
	taskSnapshotToDefinition,
} from './helpers.js'
import { isClock, isSequence, isWorkflow, isWorkflowStorage } from './validators.js'

/**
 * Represents the journal writer of one durable run: it appends each entry at the next sequence
 * under the runner's owner token, records the caller's structural edits of the live tree, and
 * caches the fold as a snapshot when the run settles.
 *
 * @remarks
 * - **Order.** Every `record` call joins one write chain, so entries store in call order and a
 *   later entry never stores past an earlier one that failed.
 * - **Claim.** A `CLAIM` rejection of the journal rejects `record` with that error. Any other
 *   rejection reads the run past the last stored sequence once: an entry at the written sequence
 *   under this owner token reads as stored, one under another token rejects `CLAIM`, and an absent
 *   one writes again while the refusal is retryable and fewer than `JOURNAL_RETRIES` writes were
 *   repeated. The coordinator arms no timer.
 * - **Fault.** The first write that fails is kept in `fault`; every later `record` call and the
 *   `finalize` call then resolve `false` without writing, so the journal never holds a gap.
 * - **Edits.** An `add`, `remove`, `move`, or `update` event of the workflow or of a phase is
 *   recorded after it fires, with a `path` of one id for a phase and two for a task; an `add`
 *   carries the definition its snapshot projects and an `update` the update keys its snapshot
 *   carries. A failed edit write stops the run at the runner's next `record` call.
 * - **Stamps.** Each entry `timestamp` reads the `now` clock, so two runs over one fixed clock write
 *   one journal. A replayed result keeps its stored `timestamp`.
 *
 * `sequence` reads `-1` until the opening entry stores, because the opening entry is sequence `0`.
 *
 * @param options - The {@link WorkflowPersistenceOptions} bag
 * @throws Thrown when a field is missing, malformed, or unknown, as a `SCHEDULE`
 * {@link WorkflowError}
 *
 * @example
 * ```ts
 * // RELEASE_TREE: a live workflow tree whose id is `release`
 * const persistence = new WorkflowPersistence({
 * 	workflow: RELEASE_TREE,
 * 	storage: createInMemoryWorkflowStorage(),
 * 	owner: 'runner-a',
 * 	now: () => 1_700_000_000_000,
 * })
 * await persistence.record({ event: 'execute', path: [], snapshot: RELEASE_TREE.snapshot() }) // true
 * persistence.sequence // 0
 * ```
 */
export class WorkflowPersistence implements WorkflowPersistenceInterface {
	readonly #workflow: WorkflowInterface
	readonly #storage: WorkflowStorage
	readonly #owner: string
	readonly #now: () => number
	readonly #detaches = new Map<WorkflowInterface | PhaseInterface, () => void>()
	#sequence: number | undefined
	#fault: WorkflowFault | undefined
	#chain: Promise<unknown> = Promise.resolve()

	constructor(options: WorkflowPersistenceOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				workflow: requiredOption(isWorkflow),
				storage: requiredOption(isWorkflowStorage),
				owner: requiredOption(isNonEmptyString),
				now: requiredOption(isClock),
				sequence: optionalOption(isSequence),
			},
			{
				door: 'new WorkflowPersistence',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new WorkflowPersistence', fault),
			},
		)
		this.#workflow = resolved.workflow
		this.#storage = resolved.storage
		this.#owner = resolved.owner
		this.#now = resolved.now
		this.#sequence = resolved.sequence
		this.#observe(resolved.workflow)
		for (const phase of resolved.workflow.phases.phases()) this.#observe(phase)
	}

	get sequence(): number {
		return this.#sequence ?? -1
	}

	get fault(): WorkflowFault | undefined {
		return this.#fault
	}

	record(entry: WorkflowEntryInput): Promise<boolean> {
		const written = this.#chain.then(this.#write.bind(this, entry))
		this.#chain = written.then(undefined, this.#absorb.bind(this))
		return written
	}

	finalize(): Promise<boolean> {
		this.detach()
		const cached = this.#chain.then(this.#cache.bind(this))
		this.#chain = cached
		return cached
	}

	detach(): void {
		for (const detach of this.#detaches.values()) detach()
		this.#detaches.clear()
	}

	// Keeps a chain resolving after a rejected write; the `fault` field keeps what the write lost.
	#absorb(): boolean {
		return false
	}

	// Records an edit the caller made; a failed write stays in `fault` and stops the run at its next write.
	#note(entry: WorkflowEntryInput): void {
		void this.record(entry).then(undefined, this.#absorb.bind(this))
	}

	async #write(input: WorkflowEntryInput): Promise<boolean> {
		if (this.#fault !== undefined) return false
		const run = this.#workflow.id
		const sequence = (this.#sequence ?? -1) + 1
		const entry: WorkflowEntry = {
			...input,
			id: buildEntryId(run, sequence),
			run,
			sequence,
			owner: this.#owner,
			timestamp: this.#now(),
		}
		return this.#commit(entry, 0)
	}

	// Writes one entry; a refusal other than a lost claim reads the run before it writes again.
	async #commit(entry: WorkflowEntry, retry: number): Promise<boolean> {
		const saved = await settle(() => this.#storage.journal.save(entry))
		if (saved.success) return this.#advance(entry)
		if (isWorkflowError(saved.error) && saved.error.code === 'CLAIM') {
			throw this.#lose(entry, saved.error)
		}
		const read = await settle(() =>
			this.#sequence === undefined
				? this.#storage.journal.load(entry.run)
				: this.#storage.journal.load(entry.run, this.#sequence),
		)
		if (!read.success) {
			this.#lose(entry, saved.error)
			return false
		}
		const stored = read.value.find((candidate) => candidate.sequence === entry.sequence)
		if (stored?.owner === this.#owner) return this.#advance(entry)
		if (stored !== undefined) throw this.#lose(entry, buildClaimError(entry.id, saved.error))
		if (retry < JOURNAL_RETRIES && matchesTransient(saved.error)) {
			return this.#commit(entry, retry + 1)
		}
		this.#lose(entry, saved.error)
		return false
	}

	#advance(entry: WorkflowEntry): boolean {
		this.#sequence = entry.sequence
		return true
	}

	// Keeps the first failed write as the fault and returns the error the failure carries.
	#lose(entry: WorkflowEntry, error: unknown): unknown {
		this.#fault ??= Object.freeze({
			checkpoint: inferCheckpoint(entry),
			message: errorToMessage(error),
			...pickDefined({
				task: entry.path.length === 2 ? entry.path[1] : undefined,
				attempt: entry.attempt,
			}),
		})
		return error
	}

	// Caches the fold at the last stored sequence, after every earlier write settled.
	async #cache(): Promise<boolean> {
		const sequence = this.#sequence
		if (this.#fault !== undefined || sequence === undefined) return false
		const set = await settle(() =>
			this.#storage.snapshots.set({ ...this.#workflow.snapshot(), sequence }),
		)
		if (set.success) return true
		this.#fault ??= Object.freeze({ checkpoint: 'final', message: errorToMessage(set.error) })
		return false
	}

	#observe(node: WorkflowInterface | PhaseInterface): void {
		if (this.#detaches.has(node)) return
		const add = this.#add.bind(this)
		const remove = this.#remove.bind(this)
		const move = this.#move.bind(this)
		const update = this.#update.bind(this)
		if ('tasks' in node) {
			node.emitter.on('add', add)
			node.emitter.on('remove', remove)
			node.emitter.on('move', move)
			node.emitter.on('update', update)
			this.#detaches.set(node, () => {
				node.emitter.off('add', add)
				node.emitter.off('remove', remove)
				node.emitter.off('move', move)
				node.emitter.off('update', update)
			})
			return
		}
		node.emitter.on('add', add)
		node.emitter.on('remove', remove)
		node.emitter.on('move', move)
		node.emitter.on('update', update)
		this.#detaches.set(node, () => {
			node.emitter.off('add', add)
			node.emitter.off('remove', remove)
			node.emitter.off('move', move)
			node.emitter.off('update', update)
		})
	}

	#add(node: PhaseInterface | TaskInterface, index: number): void {
		if ('tasks' in node) {
			this.#observe(node)
			this.#note({
				event: 'add',
				path: [node.id],
				definition: phaseSnapshotToDefinition(node.snapshot()),
				index,
			})
			return
		}
		this.#note({
			event: 'add',
			path: computeTaskPath(node),
			definition: taskSnapshotToDefinition(node.snapshot()),
			index,
		})
	}

	#remove(node: PhaseInterface | TaskInterface): void {
		if ('tasks' in node) {
			this.#detaches.get(node)?.()
			this.#detaches.delete(node)
			this.#note({ event: 'remove', path: [node.id] })
			return
		}
		this.#note({ event: 'remove', path: computeTaskPath(node) })
	}

	#move(node: PhaseInterface | TaskInterface, index: number): void {
		const path = 'tasks' in node ? [node.id] : computeTaskPath(node)
		this.#note({ event: 'move', path, index })
	}

	// Patches only keys the update contracts admit; they refuse a present `undefined` value, so no key is cleared.
	#update(node: PhaseInterface | TaskInterface): void {
		if ('tasks' in node) {
			const { name, description, concurrency, bail } = node.snapshot()
			this.#note({
				event: 'update',
				path: [node.id],
				patch: pickDefined({ name, description, concurrency, bail }),
			})
			return
		}
		const { name, description } = node.snapshot()
		this.#note({
			event: 'update',
			path: computeTaskPath(node),
			patch: pickDefined({ name, description }),
		})
	}
}
