import type { CollectionEntryInterface, CollectionInterface } from './types.js'
import type { ContractInterface, Result } from '@orkestrel/contract'
import { failure, preview, success } from '@orkestrel/contract'
import { WorkflowError } from './errors.js'
import { admitPatch, insertEntry, moveEntry } from './helpers.js'

/**
 * Represents the insertion-ordered store of entities keyed by `id` that the task and phase
 * managers delegate their gated mutations to.
 *
 * @remarks
 * The constructor takes the compiled contract `update` admits a patch through. `append` throws on
 * a repeated id; `add`, `remove`, `move`, and `update` return a `MUTATION` failure instead and
 * change nothing. `add` gates on the id and an integer index from `0` through `count`; `remove`,
 * `move`, and `update` gate on an existing `pending` target, `move` also on an integer index below
 * `count`. The owning entity gates on its own status first. The store emits no event.
 *
 * @typeParam TEntry - The stored entity
 * @typeParam TPatch - The declarative partial update `update` admits and applies
 *
 * @example
 * ```ts
 * const tasks = new Collection<TaskInterface, TaskUpdate>(taskUpdateContract)
 * tasks.append(task)
 * tasks.update(task.id, { name: 'Compile again' }).success // true while the task is pending
 * ```
 */
export class Collection<
	TEntry extends CollectionEntryInterface<TPatch>,
	TPatch,
> implements CollectionInterface<TEntry, TPatch> {
	readonly #contract: ContractInterface<TPatch>
	#entries: ReadonlyMap<string, TEntry> = new Map()

	constructor(contract: ContractInterface<TPatch>) {
		this.#contract = contract
	}

	get count(): number {
		return this.#entries.size
	}

	append(entry: TEntry): void {
		const id = entry.id
		if (this.#entries.has(id)) throw this.#repeat(id)
		this.#entries = new Map([...this.#entries, [id, entry]])
	}

	add(entry: TEntry, index: number = this.#entries.size): Result<TEntry, WorkflowError> {
		const id = entry.id
		if (this.#entries.has(id)) return failure(this.#repeat(id))
		if (!Number.isInteger(index) || index < 0 || index > this.#entries.size) {
			return failure(this.#bound(index))
		}
		this.#entries = new Map(insertEntry([...this.#entries], index, [id, entry]))
		return success(entry)
	}

	remove(id: string): Result<TEntry, WorkflowError> {
		const target = this.#pending(id)
		if (!target.success) return target
		this.#entries = new Map([...this.#entries].filter(([key]) => key !== id))
		return target
	}

	move(id: string, index: number): Result<TEntry, WorkflowError> {
		const target = this.#pending(id)
		if (!target.success) return target
		if (!Number.isInteger(index) || index < 0 || index >= this.#entries.size) {
			return failure(this.#bound(index))
		}
		const from = [...this.#entries.keys()].indexOf(id)
		this.#entries = new Map(moveEntry([...this.#entries], from, index))
		return target
	}

	update(id: string, patch: TPatch): Result<TEntry, WorkflowError> {
		const target = this.#pending(id)
		if (!target.success) return target
		const admitted = admitPatch(this.#contract, patch, id)
		if (!admitted.success) return admitted
		target.value.patch(admitted.value)
		return target
	}

	entry(id: string): TEntry | undefined {
		return this.#entries.get(id)
	}

	entries(): readonly TEntry[] {
		return [...this.#entries.values()]
	}

	// Boxes the target of `remove`, `move`, and `update`, or the refusal naming why it is no target.
	#pending(id: string): Result<TEntry, WorkflowError> {
		const target = this.#entries.get(id)
		if (target === undefined) {
			return failure(
				new WorkflowError(`No entry holds the id ${preview(id)}`, {
					code: 'MUTATION',
					context: { id },
				}),
			)
		}
		const status = target.status
		if (status !== 'pending') {
			return failure(
				new WorkflowError(`Entry ${preview(id)} is ${status}; only a pending entry changes`, {
					code: 'MUTATION',
					context: { id, status },
				}),
			)
		}
		return success(target)
	}

	#repeat(id: string): WorkflowError {
		return new WorkflowError(`An entry already holds the id ${preview(id)}`, {
			code: 'MUTATION',
			context: { id },
		})
	}

	#bound(index: number): WorkflowError {
		return new WorkflowError(
			`Index ${preview(index)} is outside the positions this change accepts`,
			{ code: 'MUTATION', context: { index } },
		)
	}
}
