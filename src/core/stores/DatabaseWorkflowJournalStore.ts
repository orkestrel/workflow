import type { WorkflowEntry, WorkflowEntryRow, WorkflowJournalStoreInterface } from '../types.js'
import type { TableInterface } from '@orkestrel/database'
import { isNonEmptyString, optionalOf } from '@orkestrel/contract'
import { isDatabaseError } from '@orkestrel/database'
import {
	buildClaimError,
	buildEntryQuery,
	buildRowFaultError,
	buildRowMismatchError,
	findEntryMismatch,
	matchesEntryKey,
	requireArgument,
	requireJSONValue,
	wrapJournalError,
} from '../helpers.js'
import { isSequence, isWorkflowEntry } from '../validators.js'

/**
 * Represents the durable journal over one `entries` table of a database created on the
 * `WORKFLOW_TABLES` constant.
 *
 * @remarks
 * - **Claim.** The `save` method inserts through the table's `add` method, so the database's
 *   duplicate-key refusal is the ownership claim: a `CONFLICT` refusal whose `context.duplicate`
 *   field is the `true` value rejects with a `CLAIM` {@link import('../errors.js').WorkflowError}
 *   that keeps the refusal as the `cause` option. Any other `CONFLICT` refusal, such as a
 *   root-table write during an active `database.transaction` call, is a fault. The store never
 *   retries or waits.
 * - **Reads.** The `load` method makes one ranged read of the run's rows past the `after` bound,
 *   in ascending id order, and admits every row before it returns any. The in-memory and JSON
 *   drivers answer that read by scanning every row of the table (on database 0.0.35, a read
 *   returning 7 of 49 rows scans all 49). The SQLite driver returns the run's rows and no other.
 *   The `remove` method reads every key of the table and no row value. The `save` and `clear`
 *   methods read no row.
 * - **Corruption.** A row that fails admission, or whose key columns disagree with its entry,
 *   rejects a `load` call with a `RESTORE` {@link import('../errors.js').WorkflowError}; no row is skipped. The `remove` method
 *   reads keys alone, so it drops a run holding a corrupt row.
 * - **Faults.** Every other database refusal rejects with a `STORAGE`
 *   {@link import('../errors.js').WorkflowError} that keeps the refusal, and its
 *   `context.retryable` field, as the `cause` option.
 * - **Arguments.** A malformed entry, run id, or `after` bound rejects with an `INVARIANT`
 *   {@link import('../errors.js').WorkflowError} before any row is read or written.
 *
 * @example
 * ```ts
 * const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
 * const journal = new DatabaseWorkflowJournalStore(database.table('entries'))
 * await journal.save(entry)
 * await journal.load(entry.run) // [entry]
 * ```
 */
export class DatabaseWorkflowJournalStore implements WorkflowJournalStoreInterface {
	readonly #table: TableInterface<WorkflowEntryRow>

	constructor(table: TableInterface<WorkflowEntryRow>) {
		this.#table = table
	}

	/**
	 * Inserts one entry under its own id through the table's `add` method, never replacing a stored
	 * entry.
	 *
	 * @remarks
	 * Reads no row: the database's duplicate-key refusal decides the claim.
	 *
	 * @param entry - The entry to append, admitted into an owned copy
	 * @throws Thrown when the entry is malformed, as an `INVARIANT`
	 * {@link import('../errors.js').WorkflowError}; when its id is already stored, as a `CLAIM`
	 * {@link import('../errors.js').WorkflowError} that keeps the duplicate-key `CONFLICT` refusal as
	 * the `cause` option; or when the database refuses the write for another reason, as a `STORAGE`
	 * {@link import('../errors.js').WorkflowError} that keeps the refusal as the `cause` option
	 */
	async save(entry: WorkflowEntry): Promise<void> {
		const admitted = requireJSONValue(entry, isWorkflowEntry, 'INVARIANT', 'Journal entry')
		const { id, run, sequence } = admitted
		try {
			await this.#table.add({ id, run, sequence, entry: admitted })
		} catch (error) {
			if (
				isDatabaseError(error) &&
				error.code === 'CONFLICT' &&
				error.context?.duplicate === true
			) {
				throw buildClaimError(id, error)
			}
			throw wrapJournalError(error, 'save', id)
		}
	}

	/**
	 * Lists the entries of one run in ascending sequence, from the first sequence past the `after`
	 * bound.
	 *
	 * @remarks
	 * Reads the run's rows past the `after` bound in one ranged read: every row of the table on the
	 * in-memory and JSON drivers, and the returned rows alone on the SQLite driver. Admits every
	 * row before it returns any.
	 *
	 * @param run - The run id to read
	 * @param after - The `after` bound: the last sequence the caller holds. Default: every entry
	 * @returns The admitted entries, deeply frozen, in sequence order
	 * @throws Thrown when the run id or the `after` bound is malformed, as an `INVARIANT`
	 * {@link import('../errors.js').WorkflowError}; when a row fails the table contract or admission, or a key column
	 * disagrees with its entry, as a `RESTORE` {@link import('../errors.js').WorkflowError}; or when the database refuses
	 * the read for another reason, as a `STORAGE` {@link import('../errors.js').WorkflowError}
	 */
	async load(run: string, after?: number): Promise<readonly WorkflowEntry[]> {
		requireArgument(run, isNonEmptyString, 'Journal store load', 'run', 'a non-empty string')
		requireArgument(
			after,
			optionalOf(isSequence),
			'Journal store load',
			'after',
			'a non-negative safe integer',
		)
		const rows = await this.#read(run, after)
		return Object.freeze(
			rows.map((row) => {
				const entry = requireJSONValue(row.entry, isWorkflowEntry, 'RESTORE', 'Journal entry')
				const column = findEntryMismatch(row, entry)
				if (column !== undefined) {
					throw buildRowMismatchError('Journal', row.id, column, entry[column])
				}
				return entry
			}),
		)
	}

	/**
	 * Drops every entry of one run; an absent run is a no-op.
	 *
	 * @remarks
	 * Reads every key of the table and no row value, then deletes the keys of the run's own
	 * entries, so a run holding a row the table contract refuses still drops whole and its ids take
	 * fresh entries.
	 *
	 * @param run - The run id, which is the workflow id, to drop
	 * @throws Thrown when the run id is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}, or when
	 * the database refuses the read or the delete, as a `STORAGE` {@link import('../errors.js').WorkflowError}
	 */
	async remove(run: string): Promise<void> {
		requireArgument(run, isNonEmptyString, 'Journal store remove', 'run', 'a non-empty string')
		try {
			const keys = await this.#table.keys()
			await this.#table.remove(keys.filter((key) => matchesEntryKey(key, run)))
		} catch (error) {
			throw wrapJournalError(error, 'remove', run)
		}
	}

	/**
	 * Drops every entry of every run.
	 *
	 * @remarks
	 * Reads no row.
	 *
	 * @throws Thrown when the database refuses the delete, as a `STORAGE` {@link import('../errors.js').WorkflowError}
	 */
	async clear(): Promise<void> {
		try {
			await this.#table.clear()
		} catch (error) {
			throw wrapJournalError(error, 'clear')
		}
	}

	async #read(run: string, after: number | undefined): Promise<readonly WorkflowEntryRow[]> {
		try {
			return await this.#table.records(buildEntryQuery(run, after))
		} catch (error) {
			// A refused stored row is corruption; logic modules import no runtime database code, so this check stays here.
			if (
				isDatabaseError(error) &&
				error.code === 'DRIVER' &&
				error.context?.faults !== undefined
			) {
				throw buildRowFaultError('Journal', run, error)
			}
			throw wrapJournalError(error, 'load', run)
		}
	}
}
