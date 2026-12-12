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
	buildFault,
	buildWorkflowOptionError,
	computeNodePath,
	inferCheckpoint,
	matchesRetryableRefusal,
	phaseSnapshotToDefinition,
	taskSnapshotToDefinition,
} from './helpers.js'
import { isClock, isSequence, isWorkflow, isWorkflowStorage } from './validators.js'

/**
 * Represents the journal writer of one durable run: the coordinator appends each entry at the
 * next sequence under the runner's owner token, records the caller's structural edits of the live
 * tree, and caches the live tree's snapshot at the last stored sequence when the run settles.
 *
 * @remarks
 * - **Order.** Every `record` call joins one write chain, so entries store in call order and a
 *   later entry never stores past an earlier one that failed.
 * - **Claim.** A `CLAIM` rejection of the journal rejects the `record` call with that error. On any
 *   other rejection, the coordinator reads the run past the last stored sequence after each failed
 *   write: an entry at the written sequence under this owner token and the written entry's
 *   `timestamp` field reads as stored, any other entry there rejects with the `CLAIM` code, and an
 *   absent entry is written again while the refusal is retryable and fewer than the
 *   `JOURNAL_RETRIES` constant writes were repeated. The coordinator arms no timer.
 * - **Owner.** The `owner` option must name one live writer at a time: two writers on one token
 *   and one clock stamp can read a refused write as stored. A restart under one fixed token and one
 *   fixed `now` clock stamp reads an earlier settled run's row as stored after a refusal other
 *   than `CLAIM`, so the `record` call resolves `true` for an entry it never stored.
 * - **Fault.** The `fault` property keeps the first write that fails; every later `record` call
 *   and the `finalize` call then resolve the `false` value without writing, so this writer stores
 *   no entry after a failed one.
 * - **Edits.** The coordinator records an `add`, `remove`, `move`, or `update` event of the
 *   workflow or of a phase after the event fires, with a `path` field of one id for a phase and
 *   two for a task; an `add` entry carries the definition its snapshot projects, and an `update`
 *   entry carries the update keys its snapshot holds. A failed edit write stops the run at the
 *   runner's next `record` call.
 * - **Stamps.** Each entry's `timestamp` field reads the `now` clock, so two runs over one fixed
 *   clock write one journal.
 *
 * @param options - The {@link WorkflowPersistenceOptions} bag
 * @throws Thrown when a field is missing, malformed, or unknown, as a `SCHEDULE`
 * {@link import('./errors.js').WorkflowError}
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
	readonly #subscriptions = new Map<WorkflowInterface | PhaseInterface, () => void>()
	#sequence: number | undefined
	#fault: WorkflowFault | undefined
	#chain: Promise<unknown> = Promise.resolve()

	constructor(options: WorkflowPersistenceOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				workflow: requiredOption(isWorkflow, { limit: 'a workflow' }),
				storage: requiredOption(isWorkflowStorage, { limit: 'a workflow storage' }),
				owner: requiredOption(isNonEmptyString, { limit: 'a non-empty string' }),
				now: requiredOption(isClock, { limit: 'a function' }),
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

	get sequence(): number | undefined {
		return this.#sequence
	}

	get fault(): WorkflowFault | undefined {
		return this.#fault
	}

	record(entry: WorkflowEntryInput): Promise<boolean> {
		const written = this.#chain.then(this.#write.bind(this, entry))
		// The chain resolves after a rejected write; the `fault` field keeps what the write lost.
		this.#chain = written.then(undefined, () => false)
		return written
	}

	finalize(): Promise<boolean> {
		this.detach()
		const cached = this.#chain.then(this.#cache.bind(this))
		this.#chain = cached
		return cached
	}

	detach(): void {
		for (const unsubscribe of this.#subscriptions.values()) unsubscribe()
		this.#subscriptions.clear()
	}

	// Records an edit the caller made; a failed write stays in the `fault` property and stops the run at its next write.
	#note(entry: WorkflowEntryInput): void {
		void this.record(entry).then(undefined, () => false)
	}

	async #write(input: WorkflowEntryInput): Promise<boolean> {
		if (this.#fault !== undefined) return false
		const run = this.#workflow.id
		const sequence = this.#sequence === undefined ? 0 : this.#sequence + 1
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
	async #commit(entry: WorkflowEntry, retries: number): Promise<boolean> {
		const saved = await settle(() => this.#storage.journal.save(entry))
		if (saved.success) return this.#advance(entry)
		if (isWorkflowError(saved.error) && saved.error.code === 'CLAIM') {
			this.#keep(entry, saved.error)
			throw saved.error
		}
		const read = await settle(() =>
			this.#sequence === undefined
				? this.#storage.journal.load(entry.run)
				: this.#storage.journal.load(entry.run, this.#sequence),
		)
		if (!read.success) {
			this.#keep(entry, saved.error)
			return false
		}
		const stored = read.value.find((candidate) => candidate.sequence === entry.sequence)
		// The owner names the writer and the clock stamp names the write, so an earlier run's row under this owner is a lost claim.
		if (stored?.owner === this.#owner && stored.timestamp === entry.timestamp) {
			return this.#advance(entry)
		}
		if (stored !== undefined) {
			const lost = buildClaimError(entry.id, saved.error)
			this.#keep(entry, lost)
			throw lost
		}
		if (retries < JOURNAL_RETRIES && matchesRetryableRefusal(saved.error)) {
			return this.#commit(entry, retries + 1)
		}
		this.#keep(entry, saved.error)
		return false
	}

	#advance(entry: WorkflowEntry): boolean {
		this.#sequence = entry.sequence
		return true
	}

	// Keeps the first failed write as the fault.
	#keep(entry: WorkflowEntry, error: unknown): void {
		this.#fault ??= buildFault(inferCheckpoint(entry), error, entry)
	}

	// Caches the live tree's snapshot at the last stored sequence, after every earlier write settled.
	async #cache(): Promise<boolean> {
		const sequence = this.#sequence
		if (this.#fault !== undefined || sequence === undefined) return false
		const set = await settle(() =>
			this.#storage.snapshots.set({ ...this.#workflow.snapshot(), sequence }),
		)
		if (set.success) return true
		this.#fault ??= buildFault('final', set.error)
		return false
	}

	#observe(node: WorkflowInterface | PhaseInterface): void {
		if (this.#subscriptions.has(node)) return
		this.#subscriptions.set(node, this.#subscribe(node.emitter))
	}

	// Registers the four edit handlers on one workflow or phase emitter and returns their removal.
	#subscribe(emitter: {
		on(
			event: 'add' | 'move',
			handler: (node: PhaseInterface | TaskInterface, index: number) => void,
		): void
		on(event: 'remove' | 'update', handler: (node: PhaseInterface | TaskInterface) => void): void
		off(
			event: 'add' | 'move',
			handler: (node: PhaseInterface | TaskInterface, index: number) => void,
		): void
		off(event: 'remove' | 'update', handler: (node: PhaseInterface | TaskInterface) => void): void
	}): () => void {
		const add = this.#add.bind(this)
		const remove = this.#remove.bind(this)
		const move = this.#move.bind(this)
		const update = this.#update.bind(this)
		emitter.on('add', add)
		emitter.on('remove', remove)
		emitter.on('move', move)
		emitter.on('update', update)
		return () => {
			emitter.off('add', add)
			emitter.off('remove', remove)
			emitter.off('move', move)
			emitter.off('update', update)
		}
	}

	#add(node: PhaseInterface | TaskInterface, index: number): void {
		if ('tasks' in node) this.#observe(node)
		this.#note({
			event: 'add',
			path: computeNodePath(node),
			definition:
				'tasks' in node
					? phaseSnapshotToDefinition(node.snapshot())
					: taskSnapshotToDefinition(node.snapshot()),
			index,
		})
	}

	#remove(node: PhaseInterface | TaskInterface): void {
		if ('tasks' in node) {
			this.#subscriptions.get(node)?.()
			this.#subscriptions.delete(node)
		}
		this.#note({ event: 'remove', path: computeNodePath(node) })
	}

	#move(node: PhaseInterface | TaskInterface, index: number): void {
		this.#note({ event: 'move', path: computeNodePath(node), index })
	}

	// Patches only keys the update contracts admit; they refuse a present `undefined` value, so no key is cleared.
	#update(node: PhaseInterface | TaskInterface): void {
		if ('tasks' in node) {
			const { name, description, concurrency, bail } = node.snapshot()
			const patch = pickDefined({ name, description, concurrency, bail })
			this.#note({ event: 'update', path: computeNodePath(node), patch })
			return
		}
		const { name, description } = node.snapshot()
		this.#note({
			event: 'update',
			path: computeNodePath(node),
			patch: pickDefined({ name, description }),
		})
	}
}
