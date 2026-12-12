import type { WorkflowSnapshot, WorkflowSnapshotStoreInterface } from '../types.js'
import { isNonEmptyString } from '@orkestrel/contract'
import { cloneWorkflowSnapshot } from '../cloners.js'
import { requireArgument, requireJSONValue } from '../helpers.js'
import { isWorkflowSnapshot } from '../validators.js'

/**
 * Represents the in-memory snapshot cache: one admitted snapshot per workflow id, held for the
 * life of the instance.
 *
 * @remarks
 * - **Copies.** A snapshot is read one time into an owned, deeply frozen JSON copy on a `set`
 *   call, and admitted again on a `get` call, so no caller shares an object with the store.
 * - **Reads.** The `get` method reads 1 snapshot; the `set` and `delete` methods read none.
 * - **Arguments.** A malformed snapshot or id rejects with an `INVARIANT` {@link import('../errors.js').WorkflowError}
 *   before the store changes.
 *
 * @example
 * ```ts
 * const snapshots = new InMemoryWorkflowSnapshotStore()
 * await snapshots.set(snapshot)
 * await snapshots.get(snapshot.id) // an equal, frozen copy
 * await snapshots.delete(snapshot.id)
 * ```
 */
export class InMemoryWorkflowSnapshotStore implements WorkflowSnapshotStoreInterface {
	readonly #snapshots = new Map<string, WorkflowSnapshot>()

	/**
	 * Resolves an admitted copy of the snapshot stored under an id, or the `undefined` value when
	 * none is stored.
	 *
	 * @remarks
	 * Reads 1 snapshot.
	 *
	 * @param id - The workflow id to resolve
	 * @returns The admitted snapshot, deeply frozen, or the `undefined` value when absent
	 * @throws Thrown when the id is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}, or when the
	 * stored snapshot fails admission, as a `RESTORE` {@link import('../errors.js').WorkflowError}
	 */
	async get(id: string): Promise<WorkflowSnapshot | undefined> {
		requireArgument(id, isNonEmptyString, 'Snapshot store get', 'id', 'a non-empty string')
		const stored = this.#snapshots.get(id)
		return stored === undefined ? undefined : cloneWorkflowSnapshot(stored)
	}

	/**
	 * Inserts or replaces a snapshot under its own id.
	 *
	 * @remarks
	 * Reads no snapshot.
	 *
	 * @param snapshot - The snapshot to store, admitted into an owned copy
	 * @throws Thrown when the snapshot is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}
	 */
	async set(snapshot: WorkflowSnapshot): Promise<void> {
		const admitted = requireJSONValue(
			snapshot,
			isWorkflowSnapshot,
			'INVARIANT',
			'Workflow snapshot',
		)
		this.#snapshots.set(admitted.id, admitted)
	}

	/**
	 * Drops a snapshot by id; an absent id is a no-op.
	 *
	 * @remarks
	 * Reads no snapshot.
	 *
	 * @param id - The workflow id to drop
	 * @throws Thrown when the id is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}
	 */
	async delete(id: string): Promise<void> {
		requireArgument(id, isNonEmptyString, 'Snapshot store delete', 'id', 'a non-empty string')
		this.#snapshots.delete(id)
	}
}
