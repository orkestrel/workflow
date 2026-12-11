import type { WorkflowEntry, WorkflowEntryRow, WorkflowJournalStoreInterface } from '../types.js'
import type { TableInterface } from '@orkestrel/database'
import { isNonEmptyString } from '@orkestrel/contract'
import { isDatabaseError } from '@orkestrel/database'
import {
	admitJSONValue,
	buildArgumentError,
	buildClaimError,
	buildEntryQuery,
	buildRowFaultError,
	buildRowMismatchError,
	matchesEntryRow,
	wrapJournalError,
} from '../helpers.js'
import { isSequence, isWorkflowEntry } from '../validators.js'

/**
 * Represents the durable journal over one `entries` table of a database created on the
 * `WORKFLOW_TABLES` constant.
 *
 * @remarks
 * - **Claim.** The `save` method inserts through the table's `add` method, so the database's
 *   duplicate-key refusal is the ownership claim: a `CONFLICT` refusal rejects with a `CLAIM`
 *   {@link WorkflowError} that keeps the refusal as `cause`. The store never retries or waits.
 * - **Reads.** The `load` method reads one primary-key range per run, in ascending id order, and
 *   admits every row before it returns any. A row that fails admission, or whose key columns
 *   disagree with its entry, rejects with `RESTORE`; no row is skipped.
 * - **Faults.** Every other database refusal rejects with a `STORAGE` {@link WorkflowError}
 *   that keeps the refusal, and its `context.retryable` field, as `cause`.
 * - **Arguments.** A malformed entry or run id rejects with `INVARIANT` before any row is read or
 *   written.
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

	async save(entry: WorkflowEntry): Promise<void> {
		const admitted = admitJSONValue(entry, isWorkflowEntry, 'INVARIANT', 'Journal entry')
		if (!admitted.success) throw admitted.error
		const { id, run, sequence } = admitted.value
		try {
			await this.#table.add({ id, run, sequence, entry: admitted.value })
		} catch (error) {
			if (isDatabaseError(error) && error.code === 'CONFLICT') throw buildClaimError(id, error)
			throw wrapJournalError(error, 'save', id)
		}
	}

	async load(run: string, after?: number): Promise<readonly WorkflowEntry[]> {
		if (!isNonEmptyString(run)) {
			throw buildArgumentError('Journal store load', 'run', run, 'a non-empty string')
		}
		if (after !== undefined && !isSequence(after)) {
			throw buildArgumentError('Journal store load', 'after', after, 'a non-negative safe integer')
		}
		const rows = await this.#read(run, after, 'load')
		return Object.freeze(
			rows.map((row) => {
				const admitted = admitJSONValue(row.entry, isWorkflowEntry, 'RESTORE', 'Journal entry')
				if (!admitted.success) throw admitted.error
				if (!matchesEntryRow(row, admitted.value)) {
					throw buildRowMismatchError('Journal', row.id, admitted.value.id)
				}
				return admitted.value
			}),
		)
	}

	async remove(run: string): Promise<void> {
		if (!isNonEmptyString(run)) {
			throw buildArgumentError('Journal store remove', 'run', run, 'a non-empty string')
		}
		const rows = await this.#read(run, undefined, 'remove')
		if (rows.length === 0) return
		try {
			await this.#table.remove(rows.map((row) => row.id))
		} catch (error) {
			throw wrapJournalError(error, 'remove', run)
		}
	}

	async clear(): Promise<void> {
		try {
			await this.#table.clear()
		} catch (error) {
			throw wrapJournalError(error, 'clear')
		}
	}

	async #read(
		run: string,
		after: number | undefined,
		operation: 'load' | 'remove',
	): Promise<readonly WorkflowEntryRow[]> {
		try {
			return await this.#table.records(buildEntryQuery(run, after))
		} catch (error) {
			// A row the table contract refuses is corruption, not an outage.
			if (
				isDatabaseError(error) &&
				error.code === 'DRIVER' &&
				error.context?.faults !== undefined
			) {
				throw buildRowFaultError('Journal', run, error)
			}
			throw wrapJournalError(error, operation, run)
		}
	}
}
