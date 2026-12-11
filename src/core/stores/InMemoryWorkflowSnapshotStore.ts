import type { WorkflowSnapshot, WorkflowSnapshotStoreInterface } from '../types.js'
import { isNonEmptyString } from '@orkestrel/contract'
import { cloneWorkflowSnapshot } from '../cloners.js'
import { admitJSONValue, buildArgumentError } from '../helpers.js'
import { isWorkflowSnapshot } from '../validators.js'

/**
 * Represents the in-memory snapshot cache: one admitted snapshot per workflow id, held for the
 * life of the instance.
 *
 * @remarks
 * - **Copies.** A snapshot is read one time into an owned, deeply frozen JSON copy on `set`, and
 *   admitted again on `get`, so no caller shares an object with the store.
 * - **Arguments.** A malformed snapshot or id rejects with an `INVARIANT` {@link WorkflowError}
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

	async get(id: string): Promise<WorkflowSnapshot | undefined> {
		if (!isNonEmptyString(id)) {
			throw buildArgumentError('Snapshot store get', 'id', id, 'a non-empty string')
		}
		const stored = this.#snapshots.get(id)
		return stored === undefined ? undefined : cloneWorkflowSnapshot(stored)
	}

	async set(snapshot: WorkflowSnapshot): Promise<void> {
		const admitted = admitJSONValue(snapshot, isWorkflowSnapshot, 'INVARIANT', 'Workflow snapshot')
		if (!admitted.success) throw admitted.error
		this.#snapshots.set(admitted.value.id, admitted.value)
	}

	async delete(id: string): Promise<void> {
		if (!isNonEmptyString(id)) {
			throw buildArgumentError('Snapshot store delete', 'id', id, 'a non-empty string')
		}
		this.#snapshots.delete(id)
	}
}
