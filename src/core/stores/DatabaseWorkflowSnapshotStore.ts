import type {
	WorkflowSnapshot,
	WorkflowSnapshotRow,
	WorkflowSnapshotStoreInterface,
} from '../types.js'
import type { TableInterface } from '@orkestrel/database'
import { isNonEmptyString } from '@orkestrel/contract'
import { isDatabaseError } from '@orkestrel/database'
import { cloneWorkflowSnapshot } from '../cloners.js'
import {
	admitJSONValue,
	buildArgumentError,
	buildRowFaultError,
	buildRowMismatchError,
	wrapStoreError,
} from '../helpers.js'
import { isWorkflowSnapshot } from '../validators.js'

/**
 * Represents the durable snapshot cache over one `snapshots` table of a database created on the
 * `WORKFLOW_TABLES` constant.
 *
 * @remarks
 * - **Reads.** The `get` method admits the stored snapshot before it returns it. A row that fails
 *   admission, or whose snapshot names another workflow than its key, rejects with a `RESTORE`
 *   {@link WorkflowError}, so a corrupt row stays distinct from an absent one.
 * - **Faults.** Every other database refusal rejects with a `STORAGE` {@link WorkflowError}
 *   that keeps the refusal as `cause`.
 * - **Arguments.** A malformed snapshot or id rejects with `INVARIANT` before any row is read or
 *   written.
 *
 * @example
 * ```ts
 * const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
 * const snapshots = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
 * await snapshots.set(snapshot)
 * await snapshots.get(snapshot.id) // an equal, frozen copy
 * ```
 */
export class DatabaseWorkflowSnapshotStore implements WorkflowSnapshotStoreInterface {
	readonly #table: TableInterface<WorkflowSnapshotRow>

	constructor(table: TableInterface<WorkflowSnapshotRow>) {
		this.#table = table
	}

	async get(id: string): Promise<WorkflowSnapshot | undefined> {
		if (!isNonEmptyString(id)) {
			throw buildArgumentError('Snapshot store get', 'id', id, 'a non-empty string')
		}
		const row = await this.#read(id)
		if (row === undefined) return undefined
		const snapshot = cloneWorkflowSnapshot(row.snapshot)
		if (row.id !== id || snapshot.id !== id) {
			throw buildRowMismatchError('Snapshot', id, snapshot.id)
		}
		return snapshot
	}

	async set(snapshot: WorkflowSnapshot): Promise<void> {
		const admitted = admitJSONValue(snapshot, isWorkflowSnapshot, 'INVARIANT', 'Workflow snapshot')
		if (!admitted.success) throw admitted.error
		const { id } = admitted.value
		try {
			await this.#table.set({ id, snapshot: admitted.value })
		} catch (error) {
			throw wrapStoreError(error, id, 'set')
		}
	}

	async delete(id: string): Promise<void> {
		if (!isNonEmptyString(id)) {
			throw buildArgumentError('Snapshot store delete', 'id', id, 'a non-empty string')
		}
		try {
			await this.#table.remove(id)
		} catch (error) {
			throw wrapStoreError(error, id, 'delete')
		}
	}

	async #read(id: string): Promise<WorkflowSnapshotRow | undefined> {
		try {
			return await this.#table.get(id)
		} catch (error) {
			// A row the table contract refuses is corruption, not an outage.
			if (
				isDatabaseError(error) &&
				error.code === 'DRIVER' &&
				error.context?.faults !== undefined
			) {
				throw buildRowFaultError('Snapshot', id, error)
			}
			throw wrapStoreError(error, id, 'get')
		}
	}
}
