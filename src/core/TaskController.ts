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
	isRecord,
	optionalOption,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { GATE_EVENTS } from './constants.js'
import { buildWorkflowOptionError, matchesTerminal } from './helpers.js'
import { isAttempt, isTask } from './validators.js'

/**
 * Represents the handle one attempt of one workflow task receives: the attempt signal, the task's
 * input and lineage, the leased resource, the cooperative gates, and read access to settled
 * results.
 *
 * @remarks
 * The handle carries four facts a handler relies on:
 * - **One per attempt.** A `WorkflowRunner` instance builds one `TaskController` instance for each
 *   attempt it launches; the `attempt` field counts from 1.
 * - **Ownership.** The `report` and `pulse` methods call runner-owned closures, which refuse after
 *   the attempt signal aborts or a later attempt supersedes this attempt; the `results` method calls
 *   the runner's read of the settled results.
 * - **Gates.** The `paused` field reads the workflow, phase, and task gates of a node that can
 *   still run; the `wait` method parks until every gate opens, waking on each `resume`, `skip`, and
 *   `stop` event of the workflow, the phase, and the task, and on the `abort` event of the signal.
 * - **One read.** The constructor copies the bag's own enumerable members one time, resolves the
 *   copy, and takes the `input` field from the task snapshot's `metadata` bag.
 *
 * @typeParam TResource - The pooled resource the attempt leases; the `undefined` type without a
 * pool
 * @param options - The {@link TaskControllerOptions} bag
 * @throws Thrown when a field is missing or malformed, as a `SCHEDULE` {@link WorkflowError}
 *
 * @example
 * ```ts
 * // RELEASE_DEFINITION: a workflow definition whose `build` phase holds a `compile` task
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
	readonly #task: TaskInterface
	readonly #input: JSONRecord
	readonly #attempt: number
	readonly #resource: TResource
	readonly #results: () => readonly TaskResult[]
	readonly #report: (input: TaskActivityInput) => Result<TaskActivity, WorkflowError>
	readonly #pulse: () => boolean

	constructor(options: TaskControllerOptions<TResource>) {
		// A non-record bag goes to the resolver unchanged, so it refuses with the resolver's message.
		const owned: TaskControllerOptions<TResource> = isRecord(options) ? { ...options } : options
		const resolved = resolveOptionFields(
			owned,
			{
				signal: requiredOption(isAbortSignal, { limit: 'an AbortSignal' }),
				task: requiredOption(isTask, { limit: 'a task' }),
				attempt: requiredOption(isAttempt, { limit: 'a safe integer of at least 1' }),
				// A leased resource is opaque pool data; an absent resource reads as the `undefined` value.
				resource: optionalOption((value): value is TResource => value !== undefined),
				// A callback has no checkable signature beyond callability.
				results: requiredOption(
					(value): value is TaskControllerOptions['results'] => isFunction(value),
					{ limit: 'a function' },
				),
				report: requiredOption(
					(value): value is TaskControllerOptions['report'] => isFunction(value),
					{ limit: 'a function' },
				),
				pulse: requiredOption(
					(value): value is TaskControllerOptions['pulse'] => isFunction(value),
					{ limit: 'a function' },
				),
			},
			{
				door: 'new TaskController',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new TaskController', fault),
			},
		)
		this.#signal = resolved.signal
		this.#task = resolved.task
		this.#input = resolved.task.snapshot().metadata
		this.#attempt = resolved.attempt
		this.#resource = owned.resource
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
		return this.#task.context
	}

	get attempt(): number {
		return this.#attempt
	}

	get paused(): boolean {
		const task = this.#task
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
		return this.#park().then(this.wait.bind(this))
	}

	results(): readonly TaskResult[] {
		return this.#results()
	}

	// Resolves on the next event that can open a gate; the `wait` method re-reads every gate after it.
	#park(): Promise<void> {
		const deferred = Promise.withResolvers<void>()
		const wake = this.#wake.bind(this, deferred)
		const { workflow, phase } = this.#task
		this.#signal.addEventListener('abort', wake, { once: true })
		for (const event of GATE_EVENTS) {
			workflow.emitter.on(event, wake)
			phase.emitter.on(event, wake)
			this.#task.emitter.on(event, wake)
		}
		return deferred.promise.finally(this.#detach.bind(this, wake))
	}

	#wake(deferred: PromiseWithResolvers<void>): void {
		deferred.resolve()
	}

	#detach(wake: () => void): void {
		const { workflow, phase } = this.#task
		this.#signal.removeEventListener('abort', wake)
		for (const event of GATE_EVENTS) {
			workflow.emitter.off(event, wake)
			phase.emitter.off(event, wake)
			this.#task.emitter.off(event, wake)
		}
	}
}
