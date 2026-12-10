import type { AbortInterface } from '@orkestrel/abort'
import type { JSONRecord, JSONValue, Result } from '@orkestrel/contract'
import type { EmitterInterface } from '@orkestrel/emitter'
import type { TimeoutInterface } from '@orkestrel/timeout'
import type {
	LifecycleStatus,
	PhaseInterface,
	TaskActivity,
	TaskActivityInput,
	TaskContext,
	TaskEventMap,
	TaskFailure,
	TaskInterface,
	TaskMountOptions,
	TaskOptions,
	TaskResult,
	TaskSnapshot,
	TaskUpdate,
	WorkflowFunction,
	WorkflowInterface,
} from '../types.js'
import { createAbort } from '@orkestrel/abort'
import {
	attempt,
	cloneJSONRecord,
	cloneJSONValue,
	failure,
	preview,
	isContractError,
	isFiniteNumber,
	isFunction,
	isInteger,
	isNonEmptyString,
	isNumber,
	isObject,
	isString,
	optionalOption,
	requiredOption,
	resolveOptionFields,
	success,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { createTimeout } from '@orkestrel/timeout'
import { cloneTaskActivity } from '../cloners.js'
import { taskUpdateContract } from '../contracts.js'
import { WorkflowError, isWorkflowError } from '../errors.js'
import {
	admitPatch,
	buildTaskContext,
	buildWorkflowOptionError,
	canTransitionTask,
	requireTimerBound,
	resolveTaskSilence,
} from '../helpers.js'
import { isLifecycleStatus } from '../validators.js'

/**
 * Implements the live leaf state machine (W-b) for one task — an observable, guarded
 * synchronous task whose explicit {@link LifecycleStatus} advances through the declared
 * transitions, recording a {@link TaskResult} on a terminal outcome.
 *
 * @remarks
 * - **Guarded transitions.** `start` (→ `running`), then `complete(value)`
 *   (→ `completed`, records a {@link import('@orkestrel/contract').Success}), `fail(error)`
 *   (→ `failed`, records a {@link import('@orkestrel/contract').Failure}), `skip` (→ `skipped`),
 *   `stop` (→ `stopped`). Each consults {@link canTransitionTask} first and throws a
 *   `TRANSITION` {@link WorkflowError} on an illegal move (for example, completing a
 *   non-`running` task) — the legal graph is the single source of truth, so the leaf can never
 *   reach an impossible state.
 * - **Snapshot fidelity.** A leaf needs no override: `skipped` / `stopped` are explicit terminal
 *   statuses, and restore reinstates the leaf directly from {@link TaskSnapshot.status}.
 * - **The cascade.** Every status change records its boxed result (when any), fires the leaf's
 *   own event, then calls the mount's `escalate` step (injected at construction) so the
 *   transition propagates up (Task → Phase → Workflow re-derive). The own-event-before-cascade
 *   order means an observer sees the cause (this leaf changed) before the effect (the parents
 *   re-derive) — the project precedent (`Runner.#settle` emits its own `fail` before propagating).
 * - **Observable.** The owned {@link emitter} ({@link TaskEventMap}) fires the
 *   matching event strictly after the state change, before the cascade; the emitter isolates
 *   a listener throw and routes it to its `error` handler (the `error` option), so a buggy
 *   observer can never corrupt a transition.
 * - **Declarative config.** `behavior` / `retries` / `timeout` persist in a
 *   {@link TaskSnapshot} (like a phase's `bail` / `concurrency`), carried verbatim from the
 *   matching {@link import('../types.js').TaskDefinition} / {@link TaskSnapshot} field. `handler`
 *   is the runtime-only counterpart — `behavior` resolved once at construction against the
 *   workflow-level {@link import('../types.js').WorkflowOptions.functions} registry — and is
 *   never persisted; `undefined` when `behavior` is omitted, unregistered, or registered with a
 *   non-callable value (`Phase` normalizes such a value to `undefined`, and direct `Task`
 *   construction refuses a non-callable `handler` with `SCHEDULE`), so `#handler` is a
 *   `WorkflowFunction` or `undefined` at runtime. Only omission is a deliberate no-op;
 *   unresolved named work is rejected before dispatch.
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
 * task?.status // 'pending'
 * task?.workflow === workflow // true
 * ```
 */
export class Task implements TaskInterface {
	readonly #context: TaskContext
	readonly #phase: PhaseInterface
	readonly #workflow: WorkflowInterface
	// Propagate a status change up to the parent phase (which re-derives, then escalates to the
	// workflow) — injected by the parent so the leaf needs no back-reference plumbing of its own.
	readonly #escalate: () => void
	readonly #metadata: JSONRecord
	// The push observation surface — owned, never inherited. The emitter isolates a
	// listener throw (routing it to the `error` handler), so it can never escape into a
	// transition or the cascade.
	readonly #emitter: Emitter<TaskEventMap>
	#status: LifecycleStatus
	// The recorded outcome after the task settled with one (`completed` / `failed`), else undefined.
	#result: TaskResult | undefined
	// `name` / `description` seed from `#context` but live as independent fields so
	// `patch` can rename self without mutating the immutable lineage `#context` a `TaskResult`
	// stamps.
	#name: string
	#description: string | undefined
	// persisted declarative config, carried verbatim from the TaskDefinition / TaskSnapshot.
	readonly #behavior: string | undefined
	readonly #retries: number | undefined
	readonly #timeout: number | undefined
	#attempts: number
	// runtime-only (never persisted): `behavior` resolved once at construction against the
	// workflow-level functions registry; `undefined` when `behavior` is omitted or unregistered.
	readonly #handler: WorkflowFunction | undefined
	readonly #abort: AbortInterface
	readonly #silence: number | undefined
	readonly #onSilence: () => void
	readonly #liveness: TimeoutInterface | undefined
	#activity: TaskActivity | undefined
	#paused: boolean
	#gate: PromiseWithResolvers<void> | undefined
	#timerSignal: AbortSignal | undefined

	/**
	 * Builds one live task from its snapshot, wired to the phase it joins.
	 *
	 * @param snapshot - The task's identity and whole restore state
	 * @param mount - The wiring: the parent phase, the cascade step, and the runtime-only values
	 * @throws {WorkflowError} `RESTORE` when the snapshot is not a structurally valid task snapshot, or
	 *   when the effective metadata cannot be read or cloned safely
	 * @throws {WorkflowError} `SCHEDULE` when the mount bag or one of its fields is invalid, or the
	 *   effective silence is out of range
	 * @throws {WorkflowError} `MUTATION` when `snapshot.activity` is malformed
	 */
	constructor(snapshot: TaskSnapshot, mount: TaskMountOptions) {
		resolveOptionFields(
			snapshot,
			{
				id: requiredOption(isNonEmptyString),
				name: requiredOption(isNonEmptyString),
				description: optionalOption(isString),
				status: requiredOption(isLifecycleStatus),
				result: optionalOption(isObject),
				metadata: requiredOption(isObject),
				attempts: requiredOption(isInteger),
				behavior: optionalOption(isString),
				// A persisted out-of-range value restores for inspection and a run refuses it, so only the type is checked.
				retries: optionalOption(isNumber),
				timeout: optionalOption(isNumber),
				activity: optionalOption(isObject),
			},
			{
				door: 'new Task',
				refuse: (fault) => buildWorkflowOptionError('RESTORE', 'new Task', fault),
			},
		)
		const resolved = resolveOptionFields(
			mount,
			{
				// The parent phase and the consumer bag are read once here and carried from `resolved`:
				// each guard checks what the constructor then uses, so a getter-bearing mount cannot swap
				// either after the check.
				phase: requiredOption(
					(value): value is PhaseInterface =>
						isObject(value) && 'context' in value && 'workflow' in value,
				),
				escalate: requiredOption(isFunction),
				options: optionalOption((value): value is TaskOptions => isObject(value)),
				// `Phase` normalizes a non-callable registry value to `undefined` before it mints a task, so
				// a non-callable `handler` here is a direct-construction fault and refuses with `SCHEDULE`.
				handler: optionalOption((value): value is WorkflowFunction => isFunction(value)),
				silence: optionalOption(isFiniteNumber, {
					normalize: (value) => requireTimerBound(value, 'silence'),
				}),
			},
			{
				door: 'new Task',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new Task', fault),
			},
		)
		const { phase, options, handler } = resolved
		this.#context = buildTaskContext(phase.context, snapshot)
		this.#phase = phase
		this.#workflow = phase.workflow
		this.#escalate = resolved.escalate
		try {
			const metadataOption = options?.metadata
			this.#metadata = cloneJSONRecord(metadataOption ?? snapshot.metadata)
		} catch (error) {
			if (isContractError(error)) {
				throw new WorkflowError(
					'RESTORE',
					`task ${preview(snapshot.id)} metadata could not be read safely: ${error.message}`,
					{ task: snapshot.id },
				)
			}
			throw new WorkflowError(
				'RESTORE',
				`task ${preview(snapshot.id)} metadata could not be read safely`,
				{
					task: snapshot.id,
				},
			)
		}
		const on = options?.on
		const listenerError = options?.error
		const silenceOption = options?.silence
		this.#emitter = new Emitter<TaskEventMap>({
			...(on === undefined ? {} : { on }),
			...(listenerError === undefined ? {} : { error: listenerError }),
		})
		this.#status = snapshot.status
		// A RESTORE seeds the recorded outcome (present for a `completed` / `failed` leaf), so
		// the result tree round-trips; a fresh leaf starts with none. A leaf's terminal status
		// (`skipped` / `stopped`) already encodes a forced state, so the leaf needs no separate
		// override field — the override round-trip lives on the derived Phase / Workflow nodes.
		this.#result = snapshot.result
		this.#name = snapshot.name
		this.#description = snapshot.description
		// Carried verbatim from the TaskDefinition / TaskSnapshot (declarative, persisted).
		this.#behavior = snapshot.behavior
		this.#retries = snapshot.retries
		this.#timeout = snapshot.timeout
		this.#attempts = snapshot.attempts
		// Resolved once by the caller (Phase) against the functions registry; stored as-is.
		this.#handler = handler
		this.#abort = createAbort()
		this.#silence = resolveTaskSilence(silenceOption, resolved.silence)
		this.#onSilence = this.#expire.bind(this)
		this.#liveness =
			this.#silence === undefined
				? undefined
				: createTimeout({ ms: this.#silence, signal: this.#abort.signal })
		this.#activity =
			snapshot.activity === undefined ? undefined : cloneTaskActivity(snapshot.activity)
		this.#paused = false
		this.#gate = undefined
		this.#timerSignal = undefined
	}

	get emitter(): EmitterInterface<TaskEventMap> {
		return this.#emitter
	}

	get id(): string {
		return this.#context.id
	}

	get name(): string {
		return this.#name
	}

	get description(): string | undefined {
		return this.#description
	}

	get context(): TaskContext {
		return this.#context
	}

	get phase(): PhaseInterface {
		return this.#phase
	}

	get workflow(): WorkflowInterface {
		return this.#workflow
	}

	get status(): LifecycleStatus {
		return this.#status
	}

	get result(): TaskResult | undefined {
		return this.#result
	}

	get attempts(): number {
		return this.#attempts
	}

	get behavior(): string | undefined {
		return this.#behavior
	}

	get handler(): WorkflowFunction | undefined {
		return this.#handler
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
		return this.#status === 'running' && this.#liveness?.expired === true
	}

	get paused(): boolean {
		return this.#paused
	}

	get signal(): AbortSignal {
		return this.#abort.signal
	}

	start(): void {
		const budget = Math.max(0, this.#retries ?? 0) + 1
		if ((this.#status !== 'pending' && this.#status !== 'running') || this.#attempts >= budget) {
			throw new WorkflowError(
				'TRANSITION',
				`task ${preview(this.id)} cannot start another attempt`,
				{
					task: this.id,
					status: this.#status,
					attempts: this.#attempts,
					budget,
				},
			)
		}
		if (this.#status === 'pending') this.#transition('running')
		this.#attempts += 1
		this.#activity = cloneTaskActivity({}, this.#stamp())
		this.#arm()
		// Own event first, then the cascade — an observer sees the cause (this task started) before
		// the effect (the phase / workflow re-derive), mirroring `Runner.#settle`.
		this.#emitter.emit('start', this.id)
		this.#escalate()
	}

	complete(value: JSONValue): void {
		const outcome = attempt(() => cloneJSONValue(value))
		if (!outcome.success) {
			const error = outcome.error
			if (isContractError(error)) {
				throw new WorkflowError(
					'RESTORE',
					`task ${preview(this.id)} result could not be read safely: ${error.message}`,
					{ task: this.id },
				)
			}
			throw new WorkflowError(
				'RESTORE',
				`task ${preview(this.id)} result could not be read safely`,
				{
					task: this.id,
				},
			)
		}
		this.#transition('completed')
		this.#finish()
		// Box the produced value as a Success (an inline `Result` branch, the codebase idiom) and
		// record it before escalating, so the parents' `results()` already see it when the cascade
		// re-derives. Then observe the leaf's own `complete` first, and escalate the cascade last —
		// so the leaf's own event fires before any parent's cascade event (cause before effect).
		const result = this.#record('completed', Object.freeze({ success: true, value: outcome.value }))
		this.#emitter.emit('complete', result)
		this.#escalate()
	}

	fail(error: TaskFailure): void {
		// Normalize into the persisted JSON contract before transitioning. Record before escalating
		// so parent result reads already see the terminal outcome.
		const origin =
			error.origin === 'handler' || error.origin === 'timeout' || error.origin === 'recovery'
				? error.origin
				: 'handler'
		const message =
			isString(error.message) && error.message.length > 0 ? error.message : 'unknown failure'
		this.#transition('failed')
		this.#finish()
		const result = this.#record(
			'failed',
			Object.freeze({
				success: false,
				error: Object.freeze({ origin, message }),
			}),
		)
		this.#emitter.emit('fail', result)
		this.#escalate()
	}

	skip(): void {
		// `skip` moves a `pending` / `running` task to the terminal `skipped` state —
		// the status itself records the forced terminal (no boxed outcome: a skip produced none).
		// Own event first, then the cascade (cause before effect).
		this.#transition('skipped')
		this.#finish()
		this.#abort.abort()
		this.#emitter.emit('skip')
		this.#escalate()
	}

	stop(): void {
		// `stop` moves a `pending` / `running` task to the terminal `stopped` state —
		// same discipline as `skip`; a stop likewise produced no boxed outcome. Own event first,
		// then the cascade.
		this.#transition('stopped')
		this.#finish()
		this.#abort.abort()
		this.#emitter.emit('stop')
		this.#escalate()
	}

	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError> {
		if (this.#status !== 'running') {
			return failure(
				new WorkflowError(
					'TRANSITION',
					`task ${preview(this.id)} cannot report while '${this.#status}'`,
					{
						task: this.id,
						status: this.#status,
					},
				),
			)
		}
		try {
			const activity = cloneTaskActivity(input, this.#stamp())
			this.#activity = activity
			this.#arm()
			this.#emitter.emit('report', activity)
			return success(activity)
		} catch (error) {
			return failure(
				isWorkflowError(error)
					? error
					: new WorkflowError('MUTATION', 'task activity report was refused', {
							task: this.id,
						}),
			)
		}
	}

	pulse(): boolean {
		if (this.#status !== 'running' || this.#activity === undefined) return false
		this.#touch()
		this.#arm()
		const activity = this.#activity
		this.#emitter.emit('pulse', activity)
		return true
	}

	pause(): void {
		if (this.#paused || (this.#status !== 'pending' && this.#status !== 'running')) return
		this.#paused = true
		this.#gate = Promise.withResolvers<void>()
		this.#emitter.emit('pause')
	}

	resume(): void {
		if (!this.#paused) return
		this.#paused = false
		this.#release()
		this.#emitter.emit('resume')
	}

	wait(): Promise<void> {
		return this.#paused && this.#gate !== undefined ? this.#gate.promise : Promise.resolve()
	}

	/**
	 * Applies a validated declarative patch to self (`name` / `description`).
	 *
	 * @remarks
	 * Defense-in-depth: the owning
	 * {@link import('../types.js').TaskManagerInterface.update} gates first (target
	 * exists + `pending`), so this is the second, redundant check — it throws a
	 * `MUTATION` {@link WorkflowError} unless this task's own `status` is `pending` and the patch
	 * passes the exact {@link import('../contracts.js').taskUpdateContract}, so a misspelt key
	 * refuses and a patch lands whole or not at all.
	 *
	 * @param value - The {@link TaskUpdate} fields to apply
	 * @example
	 * ```ts
	 * task.patch({ name: 'Renamed task' })
	 * ```
	 */
	patch(value: TaskUpdate): void {
		if (this.#status !== 'pending') {
			throw new WorkflowError(
				'MUTATION',
				`task ${preview(this.id)} cannot be patched while '${this.#status}'`,
				{ task: this.id, status: this.#status },
			)
		}
		const admitted = admitPatch(taskUpdateContract, value, 'task', this.id)
		if (!admitted.success) throw admitted.error
		if (admitted.value.name !== undefined) this.#name = admitted.value.name
		if (admitted.value.description !== undefined) this.#description = admitted.value.description
	}

	snapshot(): TaskSnapshot {
		// Pure JSON: identity + status + the recorded result + the open metadata bag + the
		// declarative behavior/retries/timeout config (like a phase's bail/concurrency). The leaf's
		// status is its forced-terminal marker (`skipped` / `stopped`), so restore reinstates the
		// leaf from `status` directly — no separate override field is needed at the leaf.
		return {
			id: this.id,
			name: this.name,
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

	// Guard then apply one status move: reject an illegal transition with a `TRANSITION` error
	// (naming the offending current status + requested target), else set the new status. The
	// cascade is not run here — every caller records its boxed result (when any) first, notifies
	// its own event second, then escalates last, so an observer sees cause (this leaf changed)
	// before effect (the parents re-derive). See `start` / `complete` / `fail` / `skip` / `stop`.
	#transition(to: LifecycleStatus): void {
		if (!canTransitionTask(this.#status, to)) {
			throw new WorkflowError(
				'TRANSITION',
				`task ${preview(this.id)} cannot transition from '${this.#status}' to '${to}'`,
				{ task: this.id, from: this.#status, to },
			)
		}
		this.#status = to
	}

	// Build the lineage-stamped {@link TaskResult} for a terminal outcome, store it as `#result`,
	// and return it. The boxed `result` is present only for `completed` / `failed`.
	#record(status: LifecycleStatus, result: TaskResult['result']): TaskResult {
		const record: TaskResult = {
			task: this.#context,
			phase: this.#context.phase,
			workflow: this.#context.phase.workflow,
			status,
			...(result === undefined ? {} : { result }),
			timestamp: Date.now(),
		}
		const frozen = Object.freeze(record)
		this.#result = frozen
		return frozen
	}

	#touch(): void {
		if (this.#activity === undefined) return
		this.#activity = Object.freeze({
			...this.#activity,
			updated: this.#stamp(),
		})
	}

	#stamp(): number {
		return Math.max(Date.now(), this.#activity?.updated ?? 0)
	}

	#finish(): void {
		this.#clear()
		this.#paused = false
		this.#release()
	}

	#arm(): void {
		this.#clear()
		const liveness = this.#liveness
		if (liveness === undefined || this.#status !== 'running') return
		liveness.start()
		const signal = liveness.signal
		this.#timerSignal = signal
		signal.addEventListener('abort', this.#onSilence, { once: true })
	}

	#clear(): void {
		const signal = this.#timerSignal
		if (signal !== undefined) signal.removeEventListener('abort', this.#onSilence)
		this.#timerSignal = undefined
		this.#liveness?.clear()
	}

	#expire(): void {
		this.#timerSignal = undefined
		if (this.#status !== 'running' || this.#liveness?.expired !== true) return
		this.#emitter.emit('silence')
	}

	#release(): void {
		if (this.#gate === undefined) return
		this.#gate.resolve()
		this.#gate = undefined
	}
}
