import type { WorkflowSnapshot, WorkflowStoreInterface } from '../types.js'
import { cloneWorkflowSnapshot } from '../cloners.js'

/**
 * Implements the in-memory {@link WorkflowStoreInterface} — a process-lifetime `Map` of
 * {@link WorkflowSnapshot}s keyed by workflow id, the default store
 * {@link import('../factories.js').createInMemoryWorkflowStore} builds. It expires nothing: a
 * persisted snapshot lives until an explicit `delete`.
 *
 * @remarks
 * A plain `Map<string, WorkflowSnapshot>` (the snapshot is already pure,
 * self-contained JSON, so no encoding is needed for the memory tier). A durable backend (JSON /
 * SQLite / IndexedDB) swaps in through the same interface without touching the runner or the
 * entity tree — its driver-pluggable twin is
 * {@link import('./DatabaseWorkflowStore.js').DatabaseWorkflowStore} (the snapshot as one opaque
 * JSON column), exactly as `@orkestrel/queue`'s `InMemoryQueueStore`
 * twins `DatabaseQueueStore`.
 *
 * - **`get` resolves the persisted snapshot for an id**, or `undefined` if none is stored.
 * - **`set` inserts / replaces under the snapshot's own `id`** (no separate id param).
 * - **`delete` drops a snapshot by id**; an absent id is a no-op (no throw).
 *
 * The public surface is exactly `get` / `set` / `delete` — no extra members (the guide's method
 * bijection with {@link WorkflowStoreInterface}). Restore is a caller concern: read a snapshot
 * back and rebuild the live tree with {@link import('../factories.js').createRestoredWorkflow}.
 *
 * @example
 * ```ts
 * import { createInMemoryWorkflowStore, createWorkflow, createRestoredWorkflow } from '@orkestrel/workflow'
 *
 * const store = createInMemoryWorkflowStore()
 * const workflow = createWorkflow(definition)
 * await store.set(workflow.snapshot())      // persist the run state
 * const snapshot = await store.get(definition.id)
 * const restored = snapshot && createRestoredWorkflow(snapshot) // an identical live tree
 * await store.delete(definition.id)          // drop it
 * ```
 */
export class InMemoryWorkflowStore implements WorkflowStoreInterface {
	readonly #snapshots = new Map<string, WorkflowSnapshot>()

	/** Resolves a copy of the persisted snapshot for `id`, or `undefined` if none is stored. */
	get(id: string): Promise<WorkflowSnapshot | undefined> {
		const snapshot = this.#snapshots.get(id)
		return Promise.resolve(snapshot === undefined ? undefined : cloneWorkflowSnapshot(snapshot))
	}

	/** Inserts or replaces a copy of the snapshot under its own `id`. */
	set(snapshot: WorkflowSnapshot): Promise<void> {
		// Insert / replace under the snapshot's own id (no separate id param).
		const owned = cloneWorkflowSnapshot(snapshot)
		this.#snapshots.set(owned.id, owned)
		return Promise.resolve()
	}

	/** Drops the snapshot stored under `id`; an absent id is a no-op. */
	delete(id: string): Promise<void> {
		// Drop by id; `Map.delete` of an absent id is already a no-op (no throw).
		this.#snapshots.delete(id)
		return Promise.resolve()
	}
}
