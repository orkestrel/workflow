import type {
	LifecycleEvent,
	LifecycleInterface,
	LifecycleStatus,
	PhaseInterface,
	TaskActivity,
	TaskActivityInput,
	TaskContext,
	TaskEventMap,
	TaskFailure,
	TaskInterface,
	TaskMountOptions,
	TaskResult,
	TaskSnapshot,
	TaskUpdate,
	WorkflowInterface,
} from './types.js'
import type { JSONRecord, JSONValue, Result } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import {
	attempt,
	cloneJSONRecord,
	cloneJSONValue,
	failure,
	isFunction,
	isNonEmptyString,
	isObject,
	isSafeInteger,
	isString,
	optionalGroupOption,
	optionalOption,
	pickDefined,
	preview,
	requiredOption,
	resolveOptionFields,
	success,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { cloneTaskActivity, stampTaskActivity } from './cloners.js'
import { silenceContract, taskUpdateContract } from './contracts.js'
import { isWorkflowError, WorkflowError } from './errors.js'
import {
	admitPatch,
	buildTaskContext,
	buildTaskResult,
	buildWorkflowOptionError,
	matchesRetryable,
	matchesTerminal,
	normalizeTaskFailure,
} from './helpers.js'
import { isClock, isLifecycle, isLifecycleStatus, isPhase, isTaskSnapshot } from './validators.js'

/**
 * Represents the live leaf state machine of one task: an observable whose
 * {@link LifecycleStatus} advances only through the answers {@link LifecycleInterface.transition}
 * gives.
 *
 * @remarks
 * - **Transitions.** The `start`, `complete`, `fail`, `skip`, and `stop` methods each ask the
 *   shared evaluator first; a refused event throws a `TRANSITION` {@link WorkflowError} and leaves
 *   the status unchanged. The `retryable` flag reads the retry budget through the
 *   `attempts < retries + 1` test, and a restored `attempts` count never refills it.
 * - **Cascade.** Each status change records its result, emits the task's own event, then calls
 *   the mount's `escalate` step, so a listener reads the cause before its parents re-derive.
 * - **No handle.** The task holds no signal, timer, or handler. The runner owns the attempt and
 *   the silence window and calls the `lapse` method when that window elapses.
 * - **Clock.** Every result `timestamp` field and activity `updated` stamp reads the mount's
 *   `now` clock.
 *
 * @param snapshot - The task's identity and whole restore state
 * @param mount - The {@link TaskMountOptions} wiring
 * @throws Thrown when the mount bag or a field is invalid, as a `SCHEDULE` {@link WorkflowError};
 * when a snapshot field is malformed, the effective metadata or the result is not plain JSON data,
 * or the snapshot is incoherent, as a `RESTORE` {@link WorkflowError}; and when the
 * `snapshot.activity` field is malformed, as a `MUTATION` {@link WorkflowError}
 *
 * @example
 * ```ts
 * import { createWorkflow } from '@orkestrel/workflow'
 *
 * const workflow = createWorkflow({
 * 	id: 'release',
 * 	name: 'Release',
 * 	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
 * })
 * const task = workflow.phase('build')?.task('compile')
 * task?.start()
 * task?.status // 'running'
 * ```
 */
export class Task implements TaskInterface {
	readonly #emitter: Emitter<TaskEventMap>
	readonly #phase: PhaseInterface
	readonly #escalate: () => void
	readonly #lifecycle: LifecycleInterface
	readonly #now: () => number
	readonly #id: string
	readonly #metadata: JSONRecord
	readonly #behavior: string | undefined
	readonly #retries: number | undefined
	readonly #timeout: number | undefined
	readonly #silence: number | undefined
	#name: string
	#description: string | undefined
	#status: LifecycleStatus
	#attempts: number
	#result: TaskResult | undefined
	#activity: TaskActivity | undefined
	#silent = false
	#paused = false

	constructor(snapshot: TaskSnapshot, mount: TaskMountOptions) {
		const resolved = resolveOptionFields(
			mount,
			{
				// A callback carries no checkable signature beyond callability, so its guard names its type.
				phase: requiredOption(isPhase, { limit: 'a phase' }),
				escalate: requiredOption((value): value is () => void => isFunction(value), {
					limit: 'a function',
				}),
				options: optionalGroupOption({
					on: optionalOption((value): value is EmitterHooks<TaskEventMap> => isObject(value)),
					error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
					metadata: optionalOption(isObject),
					silence: optionalOption(silenceContract.is),
				}),
				silence: optionalOption(silenceContract.is),
				lifecycle: requiredOption(isLifecycle, { limit: 'a lifecycle' }),
				now: requiredOption(isClock, { limit: 'a function' }),
			},
			{
				door: 'new Task',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new Task', fault),
			},
		)
		const fields = resolveOptionFields(
			snapshot,
			{
				id: requiredOption(isNonEmptyString, { limit: 'a non-empty string' }),
				name: requiredOption(isNonEmptyString, { limit: 'a non-empty string' }),
				description: optionalOption(isString),
				status: requiredOption(isLifecycleStatus, {
					limit: 'one of pending, running, completed, failed, skipped, or stopped',
				}),
				result: optionalOption(isObject),
				metadata: requiredOption(isObject, { limit: 'an object' }),
				attempts: requiredOption(isSafeInteger, { limit: 'a safe integer' }),
				behavior: optionalOption(isNonEmptyString),
				retries: optionalOption(isSafeInteger),
				timeout: optionalOption(isSafeInteger),
				activity: optionalOption(isObject),
			},
			{
				door: 'new Task',
				refuse: (fault) => buildWorkflowOptionError('RESTORE', 'new Task', fault),
			},
		)
		const { options } = resolved
		const { activity: stored, result, metadata, ...identity } = fields
		const owned = attempt(() => ({
			...identity,
			metadata: cloneJSONRecord(options?.metadata ?? metadata),
			...(result === undefined ? {} : { result: cloneJSONValue(result) }),
		}))
		if (!owned.success) {
			throw new WorkflowError(`Task ${preview(identity.id)} holds no plain JSON data`, {
				code: 'RESTORE',
				cause: owned.error,
				context: { task: identity.id },
			})
		}
		const activity = stored === undefined ? undefined : cloneTaskActivity(stored)
		const candidate = { ...owned.value, ...(activity === undefined ? {} : { activity }) }
		if (!isTaskSnapshot(candidate)) {
			throw new WorkflowError(`Task snapshot ${preview(identity.id)} is incoherent`, {
				code: 'RESTORE',
				context: { task: identity.id },
			})
		}
		this.#emitter = new Emitter<TaskEventMap>(
			pickDefined({ on: options?.on, error: options?.error }),
		)
		this.#phase = resolved.phase
		this.#escalate = resolved.escalate
		this.#lifecycle = resolved.lifecycle
		this.#now = resolved.now
		this.#id = candidate.id
		this.#metadata = candidate.metadata
		this.#behavior = candidate.behavior
		this.#retries = candidate.retries
		this.#timeout = candidate.timeout
		this.#silence = options?.silence ?? resolved.silence
		this.#name = candidate.name
		this.#description = candidate.description
		this.#status = candidate.status
		this.#attempts = candidate.attempts
		this.#result = candidate.result
		this.#activity = candidate.activity
	}

	get emitter(): EmitterInterface<TaskEventMap> {
		return this.#emitter
	}

	get id(): string {
		return this.#id
	}

	get name(): string {
		return this.#name
	}

	get description(): string | undefined {
		return this.#description
	}

	get context(): TaskContext {
		return buildTaskContext(this.#phase.context, {
			id: this.#id,
			name: this.#name,
			...(this.#description === undefined ? {} : { description: this.#description }),
		})
	}

	get phase(): PhaseInterface {
		return this.#phase
	}

	get workflow(): WorkflowInterface {
		return this.#phase.workflow
	}

	get status(): LifecycleStatus {
		return this.#status
	}

	get attempts(): number {
		return this.#attempts
	}

	get result(): TaskResult | undefined {
		return this.#result
	}

	get behavior(): string | undefined {
		return this.#behavior
	}

	get retries(): number | undefined {
		return this.#retries
	}

	get timeout(): number | undefined {
		return this.#timeout
	}

	get activity(): TaskActivity | undefined {
		return this.#activity
	}

	get silence(): number | undefined {
		return this.#silence
	}

	get silent(): boolean {
		return this.#status === 'running' && this.#silent
	}

	get paused(): boolean {
		return this.#paused
	}

	start(): void {
		const to = this.#transition('start')
		const activity = stampTaskActivity({}, this.#stamp())
		this.#status = to
		this.#attempts += 1
		this.#activity = activity
		this.#silent = false
		this.#emitter.emit('start', this.#id)
		this.#escalate()
	}

	complete(value: JSONValue): void {
		const to = this.#transition('complete')
		const owned = attempt(() => cloneJSONValue(value))
		if (!owned.success) {
			throw new WorkflowError(`Task ${preview(this.#id)} result is not plain JSON data`, {
				code: 'MUTATION',
				cause: owned.error,
				context: { task: this.#id },
			})
		}
		const result = buildTaskResult(this.context, 'completed', success(owned.value), this.#now())
		this.#settle(to, result)
		this.#emitter.emit('complete', result)
		this.#escalate()
	}

	fail(error: TaskFailure): void {
		const to = this.#transition('fail')
		const result = buildTaskResult(
			this.context,
			'failed',
			failure(normalizeTaskFailure(error)),
			this.#now(),
		)
		this.#settle(to, result)
		this.#emitter.emit('fail', result)
		this.#escalate()
	}

	skip(): void {
		this.#settle(this.#transition('skip'), undefined)
		this.#emitter.emit('skip')
		this.#escalate()
	}

	stop(): void {
		this.#settle(this.#transition('stop'), undefined)
		this.#emitter.emit('stop')
		this.#escalate()
	}

	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError> {
		if (this.#status !== 'running') {
			return failure(
				new WorkflowError(`Task ${preview(this.#id)} reports only while running`, {
					code: 'TRANSITION',
					context: { task: this.#id, status: this.#status },
				}),
			)
		}
		const activity = attempt(() => stampTaskActivity(input, this.#stamp()))
		if (!activity.success) {
			return failure(
				isWorkflowError(activity.error)
					? activity.error
					: new WorkflowError('Task activity report was refused', {
							code: 'MUTATION',
							cause: activity.error,
							context: { task: this.#id },
						}),
			)
		}
		this.#activity = activity.value
		this.#silent = false
		this.#emitter.emit('report', activity.value)
		return success(activity.value)
	}

	pulse(): boolean {
		const activity = this.#activity
		if (this.#status !== 'running' || activity === undefined) return false
		const touched = Object.freeze({ ...activity, updated: this.#stamp() })
		this.#activity = touched
		this.#silent = false
		this.#emitter.emit('pulse', touched)
		return true
	}

	lapse(): boolean {
		if (this.#status !== 'running' || this.#silent) return false
		this.#silent = true
		this.#emitter.emit('silence')
		return true
	}

	pause(): void {
		if (this.#paused || matchesTerminal(this.#status)) return
		this.#paused = true
		this.#emitter.emit('pause')
	}

	resume(): void {
		if (!this.#paused) return
		this.#paused = false
		this.#emitter.emit('resume')
	}

	patch(value: TaskUpdate): void {
		if (this.#status !== 'pending') {
			throw new WorkflowError(`Task ${preview(this.#id)} changes only while pending`, {
				code: 'MUTATION',
				context: { task: this.#id, status: this.#status },
			})
		}
		const admitted = admitPatch(taskUpdateContract, value, this.#id)
		if (!admitted.success) throw admitted.error
		const { name, description } = admitted.value
		if (name !== undefined) this.#name = name
		if (description !== undefined) this.#description = description
	}

	snapshot(): TaskSnapshot {
		return {
			id: this.#id,
			name: this.#name,
			...(this.#description === undefined ? {} : { description: this.#description }),
			status: this.#status,
			...(this.#result === undefined ? {} : { result: this.#result }),
			metadata: this.#metadata,
			attempts: this.#attempts,
			...(this.#behavior === undefined ? {} : { behavior: this.#behavior }),
			...(this.#retries === undefined ? {} : { retries: this.#retries }),
			...(this.#timeout === undefined ? {} : { timeout: this.#timeout }),
			...(this.#activity === undefined ? {} : { activity: this.#activity }),
		}
	}

	// Answers the target status of one event, or throws while the status stays unchanged.
	#transition(event: LifecycleEvent): LifecycleStatus {
		const from = this.#status
		const retryable = matchesRetryable(this.#attempts, this.#retries)
		const answer = this.#lifecycle.transition({ from, event, retryable })
		if (answer.accepted) return answer.to
		throw new WorkflowError(`Task ${preview(this.#id)} refuses the ${event} event while ${from}`, {
			code: 'TRANSITION',
			context: { task: this.#id, from, event, rule: answer.rule },
		})
	}

	#settle(to: LifecycleStatus, result: TaskResult | undefined): void {
		this.#status = to
		if (result !== undefined) this.#result = result
		this.#paused = false
	}

	// Never moves an activity stamp backward, so the `updated` field orders one task's frames.
	#stamp(): number {
		return Math.max(this.#now(), this.#activity?.updated ?? 0)
	}
}
