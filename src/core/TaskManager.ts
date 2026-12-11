import type { TaskInterface, TaskManagerInterface, TaskUpdate } from './types.js'
import type { Result } from '@orkestrel/contract'
import type { WorkflowError } from './errors.js'
import { Collection } from './Collection.js'
import { taskUpdateContract } from './contracts.js'

/**
 * Represents the lean child manager of one phase's live tasks: the task accessors over one
 * positional {@link Collection} admitting patches through `taskUpdateContract`.
 *
 * @remarks
 * `append` is the build-time wiring path and throws a `MUTATION` {@link WorkflowError} on a
 * repeated id; `add`, `remove`, `move`, and `update` return a `MUTATION` failure and change
 * nothing. The owning phase gates on its own status first. The manager emits no event.
 *
 * @example
 * ```ts
 * const tasks = new TaskManager()
 * tasks.append(task)
 * tasks.task(task.id) === task // true
 * tasks.count // 1
 * ```
 */
export class TaskManager implements TaskManagerInterface {
	readonly #tasks = new Collection<TaskInterface, TaskUpdate>(taskUpdateContract)

	get count(): number {
		return this.#tasks.count
	}

	append(task: TaskInterface): void {
		this.#tasks.append(task)
	}

	add(task: TaskInterface, index?: number): Result<TaskInterface, WorkflowError> {
		return this.#tasks.add(task, index)
	}

	remove(id: string): Result<TaskInterface, WorkflowError> {
		return this.#tasks.remove(id)
	}

	move(id: string, index: number): Result<TaskInterface, WorkflowError> {
		return this.#tasks.move(id, index)
	}

	update(id: string, patch: TaskUpdate): Result<TaskInterface, WorkflowError> {
		return this.#tasks.update(id, patch)
	}

	task(id: string): TaskInterface | undefined {
		return this.#tasks.entry(id)
	}

	tasks(): readonly TaskInterface[] {
		return this.#tasks.entries()
	}
}
