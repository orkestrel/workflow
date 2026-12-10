import type {
	TaskActivity,
	TaskActivityInput,
	TaskContext,
	TaskControllerInterface,
	TaskControllerOptions,
	TaskInterface,
	TaskResult,
} from '../types.js'
import type { JSONRecord, Result } from '@orkestrel/contract'
import type { WorkflowError } from '../errors.js'
import { isAbortSignal } from '@orkestrel/abort'
import {
	isFunction,
	isObject,
	isSafeInteger,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { buildWorkflowOptionError, isTerminalStatus } from '../helpers.js'

/**
 * Implements the attempt-scoped handle a {@link import('./types.js').WorkflowFunction} receives.
 *
 * @remarks
 * - **A leaf handle, not the runner `Controller`.** A workflow task is a leaf of the
 *   declarative W-b tree, not a fan-out unit, so it has no `spawn`; its `wait` instead
 *   checkpoints the workflow, phase, and task cooperative gates.
 * - **Folded signal.** `signal` is the cancellation folded for this attempt: its per-attempt
 *   deadline, task stop/skip, workflow abort/timeout/budget/destroy, or a sibling fail-fast.
 *   A handler races its work against it; `aborted` reads it.
 * - **Attempt ownership.** `report` / `pulse` are closures supplied by the runner and refuse
 *   after this signal aborts or a retry token supersedes this handle.
 * - **Input + lineage.** `input` is the task's open `metadata` bag (its
 *   {@link import('./types.js').TaskInput} payload, `{}` when none); `task` is the full
 *   {@link TaskContext}, so `task.phase` / `task.phase.workflow` navigate up the lineage.
 * - **Read-up results.** `results()` returns every settled task's {@link TaskResult} across
 *   the phases that have already finished (a closure over the live
 *   {@link import('./types.js').WorkflowInterface}), so a `function` task can read an earlier
 *   phase's output. Read-only — a task records its own outcome by returning / throwing, not
 *   by mutating the tree.
 * - **Event-free.** Like the runner `Controller`, the per-task handle carries no Emitter;
 *   observe the W-b entities' own emitters (`task.emitter` / `phase.emitter`) instead.
 *
 * @example
 * ```ts
 * import { createWorkflow, TaskController } from '@orkestrel/workflow'
 *
 * const workflow = createWorkflow({
 * 	id: 'release',
 * 	name: 'Release',
 * 	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
 * })
 * const task = workflow.phase('build')?.task('compile')
 * if (task !== undefined) {
 * 	const handle = new TaskController({
 * 		signal: new AbortController().signal,
 * 		task,
 * 		attempt: 1,
 * 		results: () => workflow.results(),
 * 		report: (input) => task.report(input),
 * 		pulse: () => task.pulse(),
 * 	})
 * 	handle.attempt // 1
 * 	handle.input // {}
 * }
 * ```
 */
export class TaskController implements TaskControllerInterface {
	// The folded attempt signal — the workflow abort, the run timeout, and the budget.
	readonly #signal: AbortSignal
	readonly #input: JSONRecord
	readonly #task: TaskContext
	readonly #attempt: number
	readonly #entity: TaskInterface
	readonly #report: (input: TaskActivityInput) => Result<TaskActivity, WorkflowError>
	readonly #pulse: () => boolean
	// Read the live workflow's settled results on demand — a closure injected by the runner,
	// so the handle reaches up the tree without holding a back-reference to the workflow entity.
	readonly #results: () => readonly TaskResult[]

	/**
	 * Builds the attempt-scoped handle one workflow function receives.
	 *
	 * @param options - The attempt's signal, task, ownership token, and runner-owned closures
	 * @throws {WorkflowError} `SCHEDULE` when the bag or one of its fields is invalid
	 */
	constructor(options: TaskControllerOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				signal: requiredOption(isAbortSignal),
				task: requiredOption(isObject),
				attempt: requiredOption((value): value is number => isSafeInteger(value) && value >= 1, {
					limit: 'a positive safe integer',
				}),
				results: requiredOption(isFunction),
				report: requiredOption(isFunction),
				pulse: requiredOption(isFunction),
			},
			{
				door: 'new TaskController',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new TaskController', fault),
			},
		)
		const { task } = options
		this.#signal = resolved.signal
		this.#input = task.snapshot().metadata
		this.#task = task.context
		this.#attempt = resolved.attempt
		this.#entity = task
		this.#results = options.results
		this.#report = options.report
		this.#pulse = options.pulse
	}

	get signal(): AbortSignal {
		return this.#signal
	}

	get input(): JSONRecord {
		return this.#input
	}

	get task(): TaskContext {
		return this.#task
	}

	get attempt(): number {
		return this.#attempt
	}

	get aborted(): boolean {
		return this.#signal.aborted
	}

	get paused(): boolean {
		if (this.#ancestorTerminal()) return false
		return (
			this.#entity.workflow.paused ||
			this.#entity.phase.paused ||
			(!isTerminalStatus(this.#entity.status) && this.#entity.paused)
		)
	}

	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError> {
		return this.#report(input)
	}

	pulse(): boolean {
		return this.#pulse()
	}

	async wait(): Promise<void> {
		while (this.paused && !this.#signal.aborted) {
			await this.#race(this.#gates())
		}
	}

	results(): readonly TaskResult[] {
		return this.#results()
	}

	#gates(): ReadonlyArray<Promise<void>> {
		if (this.#ancestorTerminal()) return []
		const gates: Array<Promise<void>> = []
		if (this.#entity.workflow.paused) gates.push(this.#entity.workflow.wait())
		if (this.#entity.phase.paused) gates.push(this.#entity.phase.wait())
		if (!isTerminalStatus(this.#entity.status) && this.#entity.paused) {
			gates.push(this.#entity.wait())
		}
		return gates
	}

	async #race(gates: ReadonlyArray<Promise<void>>): Promise<void> {
		if (this.#signal.aborted || gates.length === 0) return
		const deferred = Promise.withResolvers<void>()
		const onAbort = this.#resolve.bind(this, deferred)
		const onTerminal = this.#resolve.bind(this, deferred)
		this.#signal.addEventListener('abort', onAbort, { once: true })
		this.#entity.workflow.emitter.on('skip', onTerminal)
		this.#entity.workflow.emitter.on('stop', onTerminal)
		this.#entity.phase.emitter.on('skip', onTerminal)
		this.#entity.phase.emitter.on('stop', onTerminal)
		try {
			if (this.#ancestorTerminal()) deferred.resolve()
			await Promise.race([Promise.all(gates), deferred.promise])
		} finally {
			this.#signal.removeEventListener('abort', onAbort)
			this.#entity.workflow.emitter.off('skip', onTerminal)
			this.#entity.workflow.emitter.off('stop', onTerminal)
			this.#entity.phase.emitter.off('skip', onTerminal)
			this.#entity.phase.emitter.off('stop', onTerminal)
		}
	}

	#ancestorTerminal(): boolean {
		return (
			isTerminalStatus(this.#entity.workflow.status) || isTerminalStatus(this.#entity.phase.status)
		)
	}

	#resolve(deferred: PromiseWithResolvers<void>): void {
		deferred.resolve()
	}
}
