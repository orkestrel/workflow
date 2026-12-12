import type { CollectionEntryInterface, CollectionInterface } from './types.js'
import type { ContractInterface, Result } from '@orkestrel/contract'
import { failure, preview, success } from '@orkestrel/contract'
import { WorkflowError } from './errors.js'
import { admitPatch, moveEntry } from './helpers.js'

/**
 * Represents the insertion-ordered store of entities keyed by the `id` field that the task and
 * phase managers delegate their gated mutations to.
 *
 * @remarks
 * The constructor takes the compiled contract the `update` method admits a patch through. The
 * `append` method throws on a repeated id; the `add`, `remove`, `move`, and `update` methods
 * return a `MUTATION` failure instead and change nothing. The `add` method gates on the id and an
 * integer index from 0 through the `count` property; the `remove`, `move`, and `update` methods
 * gate on an existing `pending` target, and the `move` method also on an integer index below the
 * `count` property. The owning entity gates on its own status first. The store emits no event.
 *
 * @typeParam TEntry - The stored entity
 * @typeParam TPatch - The declarative partial update the `update` method admits and applies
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
		if (this.#entries.has(id)) throw this.#buildRepeat(id)
		this.#entries = new Map([...this.#entries, [id, entry]])
	}

	add(entry: TEntry, index: number = this.#entries.size): Result<TEntry, WorkflowError> {
		const id = entry.id
		if (this.#entries.has(id)) return failure(this.#buildRepeat(id))
		if (!Number.isInteger(index) || index < 0 || index > this.#entries.size) {
			return failure(this.#buildBound(index))
		}
		this.#entries = new Map([...this.#entries].toSpliced(index, 0, [id, entry]))
		return success(entry)
	}

	remove(id: string): Result<TEntry, WorkflowError> {
		const target = this.#findPending(id)
		if (!target.success) return target
		this.#entries = new Map([...this.#entries].filter(([key]) => key !== id))
		return target
	}

	move(id: string, index: number): Result<TEntry, WorkflowError> {
		const target = this.#findPending(id)
		if (!target.success) return target
		if (!Number.isInteger(index) || index < 0 || index >= this.#entries.size) {
			return failure(this.#buildBound(index))
		}
		const from = [...this.#entries.keys()].indexOf(id)
		this.#entries = new Map(moveEntry([...this.#entries], from, index))
		return target
	}

	update(id: string, patch: TPatch): Result<TEntry, WorkflowError> {
		const target = this.#findPending(id)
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

	// Boxes the target of the `remove`, `move`, and `update` methods, or the refusal naming why it is
	// no target.
	#findPending(id: string): Result<TEntry, WorkflowError> {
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

	#buildRepeat(id: string): WorkflowError {
		return new WorkflowError(`An entry already holds the id ${preview(id)}`, {
			code: 'MUTATION',
			context: { id },
		})
	}

	#buildBound(index: number): WorkflowError {
		return new WorkflowError(
			`Index ${preview(index)} is outside the positions this change accepts`,
			{ code: 'MUTATION', context: { index } },
		)
	}
}
