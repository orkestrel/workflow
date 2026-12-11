import type { WorkflowEntry, WorkflowJournalStoreInterface } from '../types.js'
import { isNonEmptyString, optionalOf } from '@orkestrel/contract'
import { buildClaimError, requireArgument, requireJSONValue } from '../helpers.js'
import { isSequence, isWorkflowEntry } from '../validators.js'

/**
 * Represents the in-memory journal: one map of admitted entries per run, held for the life of the
 * instance.
 *
 * @remarks
 * - **Claim.** The `save` method checks and stores an entry id in one synchronous step, so of
 *   any number of concurrent saves of one id exactly one fulfils and every other rejects with a
 *   `CLAIM` {@link import('../errors.js').WorkflowError}.
 * - **Copies.** An entry is read one time into an owned, deeply frozen JSON copy on a `save` call,
 *   and admitted again on a `load` call, so no caller shares an object with the store.
 * - **Reads.** The `load` method reads the entries of the named run and no other; the `save`,
 *   `remove`, and `clear` methods read no entry.
 * - **Arguments.** A malformed entry, run id, or `after` bound rejects with an `INVARIANT`
 *   {@link import('../errors.js').WorkflowError} before the store changes.
 *
 * @example
 * ```ts
 * const journal = new InMemoryWorkflowJournalStore()
 * await journal.save(entry)
 * await journal.load(entry.run) // [entry]
 * await journal.save(entry) // rejects with a `CLAIM` WorkflowError
 * ```
 */
export class InMemoryWorkflowJournalStore implements WorkflowJournalStoreInterface {
	readonly #runs = new Map<string, Map<string, WorkflowEntry>>()

	/**
	 * Inserts one entry under its own id, never replacing a stored entry.
	 *
	 * @remarks
	 * Reads no entry: the id check and the insert are one synchronous step.
	 *
	 * @param entry - The entry to append, admitted into an owned copy
	 * @throws Thrown when the entry is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}, or when
	 * its id is already stored, as a `CLAIM` {@link import('../errors.js').WorkflowError}
	 */
	async save(entry: WorkflowEntry): Promise<void> {
		const admitted = requireJSONValue(entry, isWorkflowEntry, 'INVARIANT', 'Journal entry')
		const { id, run } = admitted
		const entries = this.#runs.get(run) ?? new Map<string, WorkflowEntry>()
		if (entries.has(id)) throw buildClaimError(id)
		entries.set(id, admitted)
		this.#runs.set(run, entries)
	}

	/**
	 * Lists the entries of one run in ascending sequence, from the first sequence past the `after`
	 * bound.
	 *
	 * @remarks
	 * Reads the entries of the named run and no other, admitting each again before it returns any.
	 *
	 * @param run - The run id to read
	 * @param after - The `after` bound: the last sequence the caller holds. Default: every entry
	 * @returns The admitted entries, deeply frozen, in sequence order
	 * @throws Thrown when the run id or the `after` bound is malformed, as an `INVARIANT`
	 * {@link import('../errors.js').WorkflowError}, or when a stored entry fails admission, as a `RESTORE`
	 * {@link import('../errors.js').WorkflowError}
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
		const stored = [...(this.#runs.get(run)?.values() ?? [])]
			.filter((entry) => after === undefined || entry.sequence > after)
			.toSorted((left, right) => left.sequence - right.sequence)
		return Object.freeze(
			stored.map((entry) => requireJSONValue(entry, isWorkflowEntry, 'RESTORE', 'Journal entry')),
		)
	}

	/**
	 * Drops every entry of one run; an absent run is a no-op.
	 *
	 * @remarks
	 * Reads no entry.
	 *
	 * @param run - The run id, which is the workflow id, to drop
	 * @throws Thrown when the run id is malformed, as an `INVARIANT` {@link import('../errors.js').WorkflowError}
	 */
	async remove(run: string): Promise<void> {
		requireArgument(run, isNonEmptyString, 'Journal store remove', 'run', 'a non-empty string')
		this.#runs.delete(run)
	}

	/**
	 * Drops every entry of every run.
	 *
	 * @remarks
	 * Reads no entry.
	 */
	async clear(): Promise<void> {
		this.#runs.clear()
	}
}
