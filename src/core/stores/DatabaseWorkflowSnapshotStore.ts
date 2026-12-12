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
	buildRowFaultError,
	buildRowMismatchError,
	requireArgument,
	requireJSONValue,
	wrapSnapshotError,
} from '../helpers.js'
import { isWorkflowSnapshot } from '../validators.js'

/**
 * Represents the durable snapshot cache over one `snapshots` table of a database created on the
 * `WORKFLOW_TABLES` constant.
 *
 * @remarks
 * - **Reads.** The `get` method reads 1 row by primary key and admits the stored snapshot before
 *   it returns it; the `set` and `delete` methods read no row. A row that fails admission, or whose snapshot
 *   names another workflow than its key, rejects with a `RESTORE`
 *   {@link import('../errors.js').WorkflowError}, so a corrupt row stays distinct from an absent one.
 *   The database binds the `id` column to the key, so the store checks the snapshot alone.
 * - **Faults.** Every other database refusal rejects with a `STORAGE`
 *   {@link import('../errors.js').WorkflowError} that keeps the refusal as the `cause` option.
 * - **Arguments.** A malformed snapshot or id rejects with an `INVARIANT` {@link import('../errors.js').WorkflowError}
 *   before any row is read or written.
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

	/**
	 * Resolves the admitted snapshot stored under an id, or the `undefined` value when none is
	 * stored.
	 *
	 * @remarks
	 * Reads 1 row by primary key.
	 *
	 * @param id - The workflow id to resolve
	 * @returns The admitted snapshot, deeply frozen, or the `undefined` value when absent
	 * @throws Thrown when the id is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}; when the
	 * row fails the table contract or admission, or its snapshot names another workflow, as a
	 * `RESTORE` {@link import('../errors.js').WorkflowError}; or when the database refuses the read for
	 * another reason, as a `STORAGE` {@link import('../errors.js').WorkflowError}
	 */
	async get(id: string): Promise<WorkflowSnapshot | undefined> {
		requireArgument(id, isNonEmptyString, 'Snapshot store get', 'id', 'a non-empty string')
		const row = await this.#read(id)
		if (row === undefined) return undefined
		const snapshot = cloneWorkflowSnapshot(row.snapshot)
		if (snapshot.id !== id) throw buildRowMismatchError('Snapshot', id, 'snapshot', snapshot.id)
		return snapshot
	}

	/**
	 * Inserts or replaces a snapshot under its own id.
	 *
	 * @remarks
	 * Reads no row.
	 *
	 * @param snapshot - The snapshot to store, admitted into an owned copy
	 * @throws Thrown when the snapshot is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}, or
	 * when the database refuses the write, as a `STORAGE` {@link import('../errors.js').WorkflowError}
	 */
	async set(snapshot: WorkflowSnapshot): Promise<void> {
		const admitted = requireJSONValue(
			snapshot,
			isWorkflowSnapshot,
			'INVARIANT',
			'Workflow snapshot',
		)
		try {
			await this.#table.set({ id: admitted.id, snapshot: admitted })
		} catch (error) {
			throw wrapSnapshotError(error, 'set', admitted.id)
		}
	}

	/**
	 * Drops a snapshot by id; an absent id is a no-op.
	 *
	 * @remarks
	 * Reads no row.
	 *
	 * @param id - The workflow id to drop
	 * @throws Thrown when the id is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}, or when the
	 * database refuses the delete, as a `STORAGE` {@link import('../errors.js').WorkflowError}
	 */
	async delete(id: string): Promise<void> {
		requireArgument(id, isNonEmptyString, 'Snapshot store delete', 'id', 'a non-empty string')
		try {
			await this.#table.remove(id)
		} catch (error) {
			throw wrapSnapshotError(error, 'delete', id)
		}
	}

	async #read(id: string): Promise<WorkflowSnapshotRow | undefined> {
		try {
			return await this.#table.get(id)
		} catch (error) {
			// A refused stored row is corruption; logic modules import no runtime database code, so this check stays here.
			if (
				isDatabaseError(error) &&
				error.code === 'DRIVER' &&
				error.context?.faults !== undefined
			) {
				throw buildRowFaultError('Snapshot', id, error)
			}
			throw wrapSnapshotError(error, 'get', id)
		}
	}
}
