import type {
	TaskActivity,
	TaskActivityInput,
	TaskContext,
	TaskControllerInterface,
	TaskControllerOptions,
	TaskInterface,
	TaskResult,
} from './types.js'
import type { JSONRecord, Result } from '@orkestrel/contract'
import type { WorkflowError } from './errors.js'
import { isAbortSignal } from '@orkestrel/abort'
import {
	isFunction,
	isObject,
	optionalOption,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { buildWorkflowOptionError, matchesTerminal } from './helpers.js'
import { isAttempt } from './validators.js'

/**
 * Represents the handle one attempt of one workflow task receives: the attempt signal, the task's
 * input and lineage, the leased resource, the cooperative gates, and read access to settled
 * results.
 *
 * @remarks
 * - **One per attempt.** A `WorkflowRunner` instance builds one `TaskController` instance for each
 *   attempt it launches; the `attempt` field counts from 1.
 * - **Ownership.** The `report`, `pulse`, and `results` methods call runner-owned closures, which
 *   refuse after the attempt signal aborts or a later attempt supersedes this one.
 * - **Gates.** The `paused` field reads the workflow, phase, and task gates of a node that can
 *   still run; the `wait` method parks on their `resume` events until every gate opens, a node
 *   settles `skipped` or `stopped`, or the signal aborts.
 * - **One read.** The constructor reads each bag field one time and takes the `input` field from
 *   the task snapshot's `metadata` bag.
 *
 * @typeParam TResource - The pooled resource the attempt leases; `undefined` without a pool
 * @param options - The {@link TaskControllerOptions} bag
 * @throws Thrown when a field is missing or malformed, as a `SCHEDULE` {@link WorkflowError}
 *
 * @example
 * ```ts
 * const workflow = createWorkflow(RELEASE_DEFINITION)
 * const task = workflow.phase('build')?.task('compile')
 * if (task !== undefined) {
 * 	const controller = new TaskController({
 * 		signal: createAbort().signal,
 * 		task,
 * 		attempt: 1,
 * 		resource: undefined,
 * 		results: () => workflow.results(),
 * 		report: (input) => task.report(input),
 * 		pulse: () => task.pulse(),
 * 	})
 * 	controller.attempt // 1
 * }
 * ```
 */
export class TaskController<TResource = undefined> implements TaskControllerInterface<TResource> {
	readonly #signal: AbortSignal
	readonly #entity: TaskInterface
	readonly #input: JSONRecord
	readonly #attempt: number
	readonly #resource: TResource
	readonly #results: () => readonly TaskResult[]
	readonly #report: (input: TaskActivityInput) => Result<TaskActivity, WorkflowError>
	readonly #pulse: () => boolean

	constructor(options: TaskControllerOptions<TResource>) {
		const resolved = resolveOptionFields(
			options,
			{
				signal: requiredOption(isAbortSignal),
				// A live entity carries no checkable shape beyond an object; its own methods guard each call.
				task: requiredOption((value): value is TaskInterface => isObject(value)),
				attempt: requiredOption(isAttempt),
				// A leased resource is opaque pool data; an absent one reads as `undefined`.
				resource: optionalOption((value): value is TResource => value !== undefined),
				// A callback has no checkable signature beyond callability.
				results: requiredOption((value): value is TaskControllerOptions['results'] =>
					isFunction(value),
				),
				report: requiredOption((value): value is TaskControllerOptions['report'] =>
					isFunction(value),
				),
				pulse: requiredOption((value): value is TaskControllerOptions['pulse'] =>
					isFunction(value),
				),
			},
			{
				door: 'new TaskController',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new TaskController', fault),
			},
		)
		this.#signal = resolved.signal
		this.#entity = resolved.task
		this.#input = resolved.task.snapshot().metadata
		this.#attempt = resolved.attempt
		this.#resource = options.resource
		this.#results = resolved.results
		this.#report = resolved.report
		this.#pulse = resolved.pulse
	}

	get signal(): AbortSignal {
		return this.#signal
	}

	get aborted(): boolean {
		return this.#signal.aborted
	}

	get input(): JSONRecord {
		return this.#input
	}

	get task(): TaskContext {
		return this.#entity.context
	}

	get attempt(): number {
		return this.#attempt
	}

	get paused(): boolean {
		const task = this.#entity
		if (
			matchesTerminal(task.status) ||
			matchesTerminal(task.phase.status) ||
			matchesTerminal(task.workflow.status)
		) {
			return false
		}
		return task.workflow.paused || task.phase.paused || task.paused
	}

	get resource(): TResource {
		return this.#resource
	}

	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError> {
		return this.#report(input)
	}

	pulse(): boolean {
		return this.#pulse()
	}

	wait(): Promise<void> {
		if (!this.paused || this.#signal.aborted) return Promise.resolve()
		return this.#gate().then(this.wait.bind(this))
	}

	results(): readonly TaskResult[] {
		return this.#results()
	}

	// Resolves on the next event that can open a gate; `wait` re-reads every gate after it.
	#gate(): Promise<void> {
		const deferred = Promise.withResolvers<void>()
		const open = this.#open.bind(this, deferred)
		const { workflow, phase } = this.#entity
		this.#signal.addEventListener('abort', open, { once: true })
		workflow.emitter.on('resume', open)
		workflow.emitter.on('skip', open)
		workflow.emitter.on('stop', open)
		phase.emitter.on('resume', open)
		phase.emitter.on('skip', open)
		phase.emitter.on('stop', open)
		this.#entity.emitter.on('resume', open)
		this.#entity.emitter.on('skip', open)
		this.#entity.emitter.on('stop', open)
		return deferred.promise.finally(this.#close.bind(this, open))
	}

	#open(deferred: PromiseWithResolvers<void>): void {
		deferred.resolve()
	}

	#close(open: () => void): void {
		const { workflow, phase } = this.#entity
		this.#signal.removeEventListener('abort', open)
		workflow.emitter.off('resume', open)
		workflow.emitter.off('skip', open)
		workflow.emitter.off('stop', open)
		phase.emitter.off('resume', open)
		phase.emitter.off('skip', open)
		phase.emitter.off('stop', open)
		this.#entity.emitter.off('resume', open)
		this.#entity.emitter.off('skip', open)
		this.#entity.emitter.off('stop', open)
	}
}
