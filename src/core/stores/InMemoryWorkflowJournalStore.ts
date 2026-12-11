import type { WorkflowEntry, WorkflowJournalStoreInterface } from '../types.js'
import { isNonEmptyString } from '@orkestrel/contract'
import { admitJSONValue, buildArgumentError, buildClaimError } from '../helpers.js'
import { isSequence, isWorkflowEntry } from '../validators.js'

/**
 * Represents the in-memory journal: one map of admitted entries per run, held for the life of the
 * instance.
 *
 * @remarks
 * - **Claim.** The `save` method checks and stores an entry id in one synchronous step, so of
 *   any number of concurrent saves of one id exactly one fulfils and every other rejects with a
 *   `CLAIM` {@link WorkflowError}.
 * - **Copies.** An entry is read one time into an owned, deeply frozen JSON copy on `save`, and
 *   admitted again on `load`, so no caller shares an object with the store.
 * - **Arguments.** A malformed entry, run id, or `after` bound rejects with an `INVARIANT`
 *   {@link WorkflowError} before the store changes.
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

	async save(entry: WorkflowEntry): Promise<void> {
		const admitted = admitJSONValue(entry, isWorkflowEntry, 'INVARIANT', 'Journal entry')
		if (!admitted.success) throw admitted.error
		const { id, run } = admitted.value
		const entries = this.#runs.get(run) ?? new Map<string, WorkflowEntry>()
		if (entries.has(id)) throw buildClaimError(id)
		entries.set(id, admitted.value)
		this.#runs.set(run, entries)
	}

	async load(run: string, after?: number): Promise<readonly WorkflowEntry[]> {
		if (!isNonEmptyString(run)) {
			throw buildArgumentError('Journal store load', 'run', run, 'a non-empty string')
		}
		if (after !== undefined && !isSequence(after)) {
			throw buildArgumentError('Journal store load', 'after', after, 'a non-negative safe integer')
		}
		const floor = after ?? -1
		const stored = [...(this.#runs.get(run)?.values() ?? [])]
			.filter((entry) => entry.sequence > floor)
			.toSorted((left, right) => left.sequence - right.sequence)
		return Object.freeze(
			stored.map((entry) => {
				const admitted = admitJSONValue(entry, isWorkflowEntry, 'RESTORE', 'Journal entry')
				if (!admitted.success) throw admitted.error
				return admitted.value
			}),
		)
	}

	async remove(run: string): Promise<void> {
		if (!isNonEmptyString(run)) {
			throw buildArgumentError('Journal store remove', 'run', run, 'a non-empty string')
		}
		this.#runs.delete(run)
	}

	async clear(): Promise<void> {
		this.#runs.clear()
	}
}
