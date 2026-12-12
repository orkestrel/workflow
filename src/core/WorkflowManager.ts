import type {
	LifecycleInterface,
	WorkflowDefinition,
	WorkflowInterface,
	WorkflowManagerInterface,
	WorkflowManagerMountOptions,
	WorkflowSnapshot,
	WorkflowSnapshotStoreInterface,
} from './types.js'
import type { Result } from '@orkestrel/contract'
import {
	attempt,
	failure,
	isArray,
	optionalOption,
	preview,
	requiredOption,
	resolveOptionFields,
	success,
} from '@orkestrel/contract'
import { workflowDefinitionContract } from './contracts.js'
import { WorkflowError } from './errors.js'
import {
	admitDefinition,
	buildWorkflowOptionError,
	definitionToSnapshot,
	wrapSnapshotError,
} from './helpers.js'
import { isClock, isLifecycle, isSnapshotStore } from './validators.js'
import { Workflow } from './Workflow.js'

/**
 * Represents the store-backed registry of live workflows keyed by the `id` field, in insertion
 * order.
 *
 * @remarks
 * - **Registry.** The `add` method mints a tree from a definition over the manager's shared
 *   evaluator and clock and overwrites an id already registered.
 * - **Open and save.** The `open` method resolves a registered id or hydrates one snapshot from the
 *   store; same-id misses share one read, and a later `add`, `remove`, or `clear` call wins over an
 *   earlier pending read, whether that read resolves or rejects. The `save` method captures a
 *   snapshot at invocation and writes same-id snapshots in invocation order. Without a store, the
 *   `open` method resolves registered ids only and the `save` method resolves the `false` value.
 * - **Storage faults.** A store rejection reaches the caller as a `STORAGE` {@link WorkflowError}
 *   carrying the rejection as its `cause` property; a rejection that is already a
 *   {@link WorkflowError}, such as the `RESTORE` error of a corrupt row, passes unchanged.
 * - **Wiring.** The `createWorkflowManager` factory resolves the defaults, so the constructor
 *   reads no default and no host global.
 *
 * The manager emits no event.
 *
 * @param mount - The {@link WorkflowManagerMountOptions} bag, carrying the shared evaluator, the
 * clock, and an optional store
 * @throws Thrown when a field is malformed or unknown, or the `lifecycle` or `now` field is
 * absent, as a `SCHEDULE` {@link WorkflowError}
 *
 * @example
 * ```ts
 * import { createWorkflowManager } from '@orkestrel/workflow'
 *
 * const manager = createWorkflowManager({ now: () => 0 })
 * const workflow = manager.add({ id: 'release', name: 'Release', phases: [] })
 * manager.workflow('release') === workflow // true
 * ```
 */
export class WorkflowManager implements WorkflowManagerInterface {
	readonly #store: WorkflowSnapshotStoreInterface | undefined
	readonly #lifecycle: LifecycleInterface
	readonly #now: () => number
	readonly #workflows = new Map<string, WorkflowInterface>()
	readonly #opens = new Map<string, Promise<WorkflowInterface | undefined>>()
	readonly #saves = new Map<string, Promise<void>>()
	readonly #mutations = new Map<string, symbol>()
	readonly #additions = new Map<string, symbol>()
	readonly #hydrations = new Map<string, Set<symbol>>()
	#generation = Symbol('generation')

	constructor(mount: WorkflowManagerMountOptions) {
		const resolved = resolveOptionFields(
			mount,
			{
				store: optionalOption(isSnapshotStore),
				lifecycle: requiredOption(isLifecycle, { limit: 'a lifecycle' }),
				now: requiredOption(isClock, { limit: 'a function' }),
			},
			{
				door: 'new WorkflowManager',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new WorkflowManager', fault),
			},
		)
		this.#store = resolved.store
		this.#lifecycle = resolved.lifecycle
		this.#now = resolved.now
	}

	get count(): number {
		return this.#workflows.size
	}

	workflow(id: string): WorkflowInterface | undefined {
		return this.#workflows.get(id)
	}

	workflows(): readonly WorkflowInterface[] {
		return [...this.#workflows.values()]
	}

	add(definition: WorkflowDefinition): WorkflowInterface {
		const admitted = admitDefinition(
			workflowDefinitionContract,
			definition,
			'SCHEDULE',
			'Workflow definition',
		)
		if (!admitted.success) throw admitted.error
		const workflow = new Workflow(definitionToSnapshot(admitted.value, this.#now()), {
			lifecycle: this.#lifecycle,
			now: this.#now,
		})
		const mutation = this.#invalidate(workflow.id)
		if (mutation === undefined) this.#additions.delete(workflow.id)
		else this.#additions.set(workflow.id, mutation)
		this.#workflows.set(workflow.id, workflow)
		return workflow
	}

	open(id: string): Promise<WorkflowInterface | undefined> {
		const existing = this.#workflows.get(id)
		if (existing !== undefined) return Promise.resolve(existing)
		const store = this.#store
		if (store === undefined) return Promise.resolve(undefined)
		const pending = this.#opens.get(id)
		if (pending !== undefined) return pending
		const mutation = this.#mutations.get(id)
		const generation = this.#generation
		const lease = this.#retain(id)
		const reservation = Promise.withResolvers<WorkflowInterface | undefined>()
		const opening = reservation.promise
		// Reserve the id before the store read can reenter the manager synchronously.
		this.#opens.set(id, opening)
		void this.#hydrate(id, mutation, generation, lease, store).then(
			reservation.resolve,
			reservation.reject,
		)
		void opening.then(
			() => this.#close(id, opening),
			() => this.#close(id, opening),
		)
		return opening
	}

	save(id: string): Promise<boolean> {
		const workflow = this.#workflows.get(id)
		const store = this.#store
		if (store === undefined || workflow === undefined) return Promise.resolve(false)
		const snapshot = workflow.snapshot()
		const previous = this.#saves.get(id)
		const reservation = Promise.withResolvers<void>()
		const saving = reservation.promise
		// Reserve the write order before the store write can reenter the manager synchronously.
		this.#saves.set(id, saving)
		void this.#persist(store, previous, id, snapshot).then(reservation.resolve, reservation.reject)
		void saving.then(
			() => this.#settle(id, saving),
			() => this.#settle(id, saving),
		)
		return saving.then(() => true)
	}

	remove(): void
	remove(ids: readonly string[]): boolean
	remove(id: string): boolean
	remove(ids?: string | readonly string[]): boolean | undefined {
		if (ids === undefined) {
			// A read in flight for an unregistered id holds a lease, so it is dropped as well.
			for (const id of new Set([...this.#workflows.keys(), ...this.#hydrations.keys()])) {
				this.#drop(id)
			}
			return undefined
		}
		if (isArray(ids)) return ids.map((id) => this.#drop(id)).every((removed) => removed)
		return this.#drop(ids)
	}

	clear(): void {
		this.#generation = Symbol('generation')
		this.#mutations.clear()
		this.#additions.clear()
		this.#opens.clear()
		this.#workflows.clear()
	}

	async #hydrate(
		id: string,
		mutation: symbol | undefined,
		generation: symbol,
		lease: symbol,
		store: WorkflowSnapshotStoreInterface,
	): Promise<WorkflowInterface | undefined> {
		try {
			return await this.#load(id, mutation, generation, store)
		} finally {
			this.#release(id, lease)
		}
	}

	async #load(
		id: string,
		mutation: symbol | undefined,
		generation: symbol,
		store: WorkflowSnapshotStoreInterface,
	): Promise<WorkflowInterface | undefined> {
		const read = await this.#read(store, id)
		// A later `add`, `remove`, or `clear` call wins whether the read resolved or rejected.
		if (!this.#owns(id, mutation, generation)) return this.#resolve(id, generation)
		if (!read.success) throw read.error
		const stored = read.value
		if (stored === undefined) return undefined
		// Snapshot traversal can reenter the manager, so ownership is read again after it.
		const restored = attempt(() => this.#restore(id, stored))
		if (!this.#owns(id, mutation, generation)) return this.#resolve(id, generation)
		if (!restored.success) throw restored.error
		this.#workflows.set(id, restored.value)
		return restored.value
	}

	async #read(
		store: WorkflowSnapshotStoreInterface,
		id: string,
	): Promise<Result<WorkflowSnapshot | undefined, WorkflowError>> {
		try {
			return success(await store.get(id))
		} catch (error) {
			return failure(wrapSnapshotError(error, 'get', id))
		}
	}

	#owns(id: string, mutation: symbol | undefined, generation: symbol): boolean {
		return this.#generation === generation && this.#mutations.get(id) === mutation
	}

	#restore(id: string, snapshot: WorkflowSnapshot): WorkflowInterface {
		const workflow = new Workflow(snapshot, { lifecycle: this.#lifecycle, now: this.#now })
		if (workflow.id === id) return workflow
		throw new WorkflowError(
			`Stored snapshot for ${preview(id)} names the workflow ${preview(workflow.id)}`,
			{ code: 'RESTORE', context: { id, stored: workflow.id } },
		)
	}

	// Answers a read that a later `add`, `remove`, or `clear` call overtook; only an `add` call registers.
	#resolve(id: string, generation: symbol): WorkflowInterface | undefined {
		if (this.#generation !== generation) return undefined
		const workflow = this.#workflows.get(id)
		return workflow !== undefined && this.#additions.get(id) === this.#mutations.get(id)
			? workflow
			: undefined
	}

	async #persist(
		store: WorkflowSnapshotStoreInterface,
		previous: Promise<void> | undefined,
		id: string,
		snapshot: WorkflowSnapshot,
	): Promise<void> {
		// The earlier caller owns its rejection; this write still reaches the store after it.
		if (previous !== undefined) await previous.catch(() => undefined)
		try {
			await store.set(snapshot)
		} catch (error) {
			throw wrapSnapshotError(error, 'set', id)
		}
	}

	#drop(id: string): boolean {
		this.#invalidate(id)
		this.#additions.delete(id)
		return this.#workflows.delete(id)
	}

	// Marks the id changed while a read of it is in flight, so that read cannot register.
	#invalidate(id: string): symbol | undefined {
		this.#opens.delete(id)
		if (!this.#hydrations.has(id)) {
			this.#mutations.delete(id)
			this.#additions.delete(id)
			return undefined
		}
		const mutation = Symbol('mutation')
		this.#mutations.set(id, mutation)
		return mutation
	}

	#retain(id: string): symbol {
		const lease = Symbol('lease')
		const hydrations = this.#hydrations.get(id)
		if (hydrations === undefined) this.#hydrations.set(id, new Set([lease]))
		else hydrations.add(lease)
		return lease
	}

	#close(id: string, opening: Promise<WorkflowInterface | undefined>): void {
		if (this.#opens.get(id) === opening) this.#opens.delete(id)
	}

	#release(id: string, lease: symbol): void {
		const hydrations = this.#hydrations.get(id)
		if (hydrations === undefined) return
		hydrations.delete(lease)
		if (hydrations.size !== 0) return
		this.#hydrations.delete(id)
		this.#mutations.delete(id)
		this.#additions.delete(id)
	}

	#settle(id: string, saving: Promise<void>): void {
		if (this.#saves.get(id) === saving) this.#saves.delete(id)
	}
}
