import type { Result } from '@orkestrel/contract'
import type { EmitterInterface } from '@orkestrel/emitter'
import type {
	LifecycleStatus,
	PhaseContext,
	PhaseEventMap,
	PhaseInterface,
	PhaseMountOptions,
	PhaseOptions,
	PhaseSnapshot,
	PhaseUpdate,
	TaskDefinition,
	TaskInterface,
	TaskManagerInterface,
	TaskOptions,
	TaskResult,
	TaskSnapshot,
	TaskUpdate,
	WorkflowFunction,
	WorkflowInterface,
	WorkflowRegistry,
} from '../types.js'
import {
	arrayOf,
	failure,
	isBoolean,
	isFiniteNumber,
	isFunction,
	isNonEmptyString,
	isNumber,
	isObject,
	isRecord,
	isString,
	optionalOption,
	pickDefined,
	preview,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { phaseUpdateContract, taskDefinitionContract } from '../contracts.js'
import { WorkflowError } from '../errors.js'
import {
	admitDefinition,
	admitPatch,
	buildPhaseContext,
	buildWorkflowOptionError,
	derivePhaseStatus,
	findFailure,
	isTerminalStatus,
	requireTimerBound,
	taskDefinitionToSnapshot,
} from '../helpers.js'
import { Task } from '../tasks/Task.js'
import { TaskManager } from '../tasks/TaskManager.js'
import { isLifecycleStatus, isWorkflowInterface } from '../validators.js'

/**
 * Implements the live derived state machine (W-b) for one phase — an observable whose
 * {@link LifecycleStatus} is computed from its tasks (never set directly) and recomputed
 * reactively as a task transitions (the middle tier of the cascade).
 *
 * @remarks
 * - **Derived status.** `status` is `#override` when one is in force, else
 *   {@link derivePhaseStatus} over the live tasks' statuses. `#recompute` (passed to
 *   each child {@link Task}) re-derives on every child transition; a change emits the matching
 *   event and escalates to the workflow (`#escalate`, the upward step of the cascade).
 * - **Override.** `skip` / `stop` force the phase's status (for example, skipping a whole
 *   phase), overriding the derived value; the override is persisted in the snapshot's own
 *   `override` field and restored directly (no divergence guess), so a forced phase round-trips.
 * - **Children.** `tasks` is the lean {@link TaskManager} (an accessor + `count`,
 *   no batch matrix); built positionally from the snapshot so order survives an interior `skip`.
 *   `results()` collects the settled tasks' {@link TaskResult}s (the phase tier of the result
 *   tree); `workflow` navigates up to the live parent.
 * - **Observable.** The owned {@link emitter} ({@link PhaseEventMap}) fires
 *   `start` / `complete` / `fail` / `pause` / `resume` / `skip` / `stop` after the
 *   corresponding status or runtime-gate change. Status events fire after the phase recomputes
 *   and before it escalates to the workflow, preserving child/phase cause before parent effect.
 *   The emitter isolates a listener throw and routes it to its `error` handler (the `error`
 *   option); `fail` carries the failing task's {@link TaskResult}.
 * - **Structural API.** `add` / `remove` / `move` / `update` gate before
 *   delegating to {@link tasks} (the manager gates the target's own existence/status/id/
 *   bounds), then emit the matching {@link PhaseEventMap} event on success only. Native
 *   gating, purely from this phase's own derived `status` (no runner-installed hook): while
 *   `pending`, any valid `index` is accepted; while `running`, `add` accepts only a pure
 *   append (a live runner subscribed to the `add` event picks it up), and `remove` / `move` /
 *   `update` always fail gracefully (the tasks are already handed to the execution
 *   substrate); while terminal, everything is refused.
 * - **Patch.** `patch` applies a validated {@link PhaseUpdate} to self
 *   (`name` / `description` / `concurrency` / `bail`) — defense-in-depth: it throws a
 *   `MUTATION` {@link WorkflowError} unless this phase's own `status` is `pending` and the patch
 *   passes the exact {@link import('../contracts.js').phaseUpdateContract}, mirroring the owning
 *   {@link WorkflowInterface.update}'s gate.
 * - **Minting.** {@link add} mints a live {@link Task} from a {@link TaskDefinition}
 *   (converts it to a {@link TaskSnapshot}, builds the task wired to this phase) — the same
 *   construction path {@link #append} uses at build time, so a live mint and a restored/built
 *   task are wired identically. At construction, the workflow-level
 *   {@link import('../types.js').WorkflowRegistry} registry (threaded from
 *   {@link import('../types.js').WorkflowOptions.functions}) resolves every unique initial `behavior`
 *   name once before any task is built; siblings sharing a name receive the exact same captured
 *   runtime {@link import('../types.js').TaskInterface.handler}. A later live {@link add} reads
 *   that name once from the retained registry at its own mint moment. An omitted or unregistered
 *   `behavior` resolves to no handler; only omission is a no-op, while an unresolved present name makes
 *   the containing tree non-drivable.
 * - **Runtime lifecycle.** `pause` / `resume` / `wait` mirror the workflow's own
 *   quartet, scoped to this phase — a driving
 *   {@link import('../types.js').WorkflowRunnerInterface.execute} gates a task's own
 *   pre-dispatch on the workflow's gate first, then this phase's gate, without touching
 *   {@link status} — `paused` is runtime-only, never persisted. `skip` / `stop` (this phase's
 *   own terminal forcing) always release a parked {@link wait} waiter, mirroring
 *   {@link import('../Workflow.js').Workflow.destroy}'s cascade — a permanently-ended phase
 *   has nothing left to pause for.
 *
 * @example
 * ```ts
 * import { createWorkflow, Phase } from '@orkestrel/workflow'
 *
 * const workflow = createWorkflow({ id: 'release', name: 'Release', phases: [] })
 * const phase = new Phase(
 * 	{ id: 'build', name: 'Build', status: 'pending', bail: false, tasks: [] },
 * 	{ workflow, escalate: () => {} },
 * )
 * phase.status // 'pending'
 * phase.workflow === workflow // true
 * ```
 */
export class Phase implements PhaseInterface {
	readonly #id: string
	#name: string
	#description: string | undefined
	readonly #workflow: WorkflowInterface
	// Escalate a derived-status change up to the parent workflow (which re-derives under `bail`)
	// — injected by the parent so the phase needs no back-reference plumbing of its own.
	readonly #escalateUp: () => void
	readonly #tasks: TaskManager = new TaskManager()
	// The workflow-level function registry retained from Workflow. Initial tasks capture one
	// binding per unique behavior name. A later live mint reads its own
	// binding from this retained registry; existing handlers never change when the registry does.
	readonly #functions: WorkflowRegistry | undefined
	readonly #silence: number | undefined
	// The effective failure policy this phase runs under (`phase.bail ?? workflow.bail`, resolved
	// at seed time and carried on the snapshot) — read by the runner to decide fail-fast vs
	// settle-all for this phase, and by the workflow's per-phase-bail-aware status derivation.
	// Mutable: a `pending` phase's `patch` may override it before a run starts.
	#bail: boolean
	// Max tasks in flight at once (a resource throttle), seeded from the snapshot; mutable through a
	// `pending` phase's `patch`. `undefined` ⇒ unbounded.
	#concurrency: number | undefined
	// The push observation surface — owned, never inherited. The emitter isolates a
	// listener throw (routing it to the `error` handler), never the cascade.
	readonly #emitter: Emitter<PhaseEventMap>
	// The last computed status — the baseline a recompute diffs against to detect a change.
	#status: LifecycleStatus
	// The forced status of a `skip` / `stop`, overriding the derived value; `undefined` ⇒ derived.
	#override: LifecycleStatus | undefined
	// runtime-only (never persisted): whether the phase is paused.
	#paused: boolean
	// The parked `wait()` gate while paused; `undefined` when not paused — released (resolved) by
	// `resume` / `stop` / `skip`.
	#gate: PromiseWithResolvers<void> | undefined

	/**
	 * Builds one live phase from its snapshot, wired to the workflow it joins.
	 *
	 * @param snapshot - The phase's persisted state, including its nested task snapshots
	 * @param mount - The wiring: the parent workflow, the cascade step, and the values the tree threads down
	 * @throws {WorkflowError} `RESTORE` when the snapshot is not a structurally valid phase snapshot, or
	 *   when a task's metadata cannot be read safely
	 * @throws {WorkflowError} `SCHEDULE` when the mount bag or one of its fields is invalid, or its
	 *   `silence` is out of range
	 * @throws {WorkflowError} `MUTATION` when a task's `activity` is malformed or two tasks share one id
	 */
	constructor(snapshot: PhaseSnapshot, mount: PhaseMountOptions) {
		resolveOptionFields(
			snapshot,
			{
				id: requiredOption(isNonEmptyString),
				name: requiredOption(isNonEmptyString),
				description: optionalOption(isString),
				status: requiredOption(isLifecycleStatus),
				override: optionalOption(isLifecycleStatus),
				bail: requiredOption(isBoolean),
				// A persisted out-of-range value restores for inspection and a run refuses it, so only the type is checked.
				concurrency: optionalOption(isNumber),
				tasks: requiredOption(arrayOf(isRecord)),
			},
			{
				door: 'new Phase',
				refuse: (fault) => buildWorkflowOptionError('RESTORE', 'new Phase', fault),
			},
		)
		const resolved = resolveOptionFields(
			mount,
			{
				workflow: requiredOption(isWorkflowInterface),
				escalate: requiredOption(isFunction),
				// The consumer bag and the registry are read once here and carried from `resolved`, so a
				// getter-bearing mount cannot swap either after its check.
				options: optionalOption((value): value is PhaseOptions => isObject(value)),
				bail: optionalOption(isBoolean),
				functions: optionalOption((value): value is WorkflowRegistry => isObject(value)),
				silence: optionalOption(isFiniteNumber, {
					normalize: (value) => requireTimerBound(value, 'silence'),
				}),
			},
			{
				door: 'new Phase',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new Phase', fault),
			},
		)
		const { options, functions } = resolved
		const on = options?.on
		const error = options?.error
		const tasks = options?.tasks
		const bail = resolved.bail
		this.#id = snapshot.id
		this.#name = snapshot.name
		this.#description = snapshot.description
		this.#workflow = resolved.workflow
		this.#escalateUp = resolved.escalate
		this.#functions = functions
		this.#silence = resolved.silence
		const handlers = new Map<string, WorkflowFunction | undefined>()
		for (const task of snapshot.tasks) {
			if (task.behavior !== undefined && !handlers.has(task.behavior)) {
				const candidate = functions?.[task.behavior]
				handlers.set(task.behavior, isFunction(candidate) ? candidate : undefined)
			}
		}
		// The effective per-phase policy: the explicit workflow `bail` override when supplied (a
		// deliberate "re-run the whole tree under this uniform policy" knob — `createWorkflow` /
		// `createRestoredWorkflow` thread `options.bail` here), else the snapshot's persisted per-phase `bail`
		// (so an option-less restore is identical — each phase's own persisted policy governs). The
		// snapshot already resolved `phase.bail ?? workflowBail` at seed time, mirroring how Workflow
		// reads its own `#bail`.
		this.#bail = bail ?? snapshot.bail
		this.#concurrency = snapshot.concurrency
		this.#emitter = new Emitter<PhaseEventMap>({
			...(on === undefined ? {} : { on }),
			...(error === undefined ? {} : { error }),
		})
		// Build the live tasks positionally from the snapshot — each wired to recompute this phase
		// on a transition, carrying its own restore state and the once-captured handler for its `behavior`.
		for (const task of snapshot.tasks) {
			const taskOptions = tasks?.[task.id]
			const handler = task.behavior === undefined ? undefined : handlers.get(task.behavior)
			this.#append(task, taskOptions, handler)
		}
		// Restore the override directly from the snapshot's own field (present only when a whole-
		// phase skip / stop forced it) — no fragile status-divergence guess. Then seed the baseline
		// from the effective status so a recompute diffs against the right value.
		this.#override = snapshot.override
		this.#status = this.status
		this.#paused = false
		this.#gate = undefined
	}

	get emitter(): EmitterInterface<PhaseEventMap> {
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

	get context(): PhaseContext {
		// Computed fresh so a renamed phase's context reflects its current identity — the phase's
		// own id/name/description plus the live parent workflow context.
		return buildPhaseContext(this.#workflow.context, {
			id: this.#id,
			name: this.#name,
			...(this.#description === undefined ? {} : { description: this.#description }),
		})
	}

	get workflow(): WorkflowInterface {
		return this.#workflow
	}

	get bail(): boolean {
		return this.#bail
	}

	get concurrency(): number | undefined {
		return this.#concurrency
	}

	get paused(): boolean {
		return this.#paused
	}

	get status(): LifecycleStatus {
		// The override wins when forced; otherwise the status is derived from the live tasks.
		return this.#override ?? derivePhaseStatus(this.#statuses())
	}

	get tasks(): TaskManagerInterface {
		return this.#tasks
	}

	task(id: string): TaskInterface | undefined {
		return this.#tasks.task(id)
	}

	results(): readonly TaskResult[] {
		// The phase tier of the result tree — every settled task's recorded result, in positional
		// order. A `pending` / `running` task (or a forced skip / stop) contributed none.
		const results: TaskResult[] = []
		for (const task of this.#tasks.tasks()) {
			if (task.result !== undefined) results.push(task.result)
		}
		return results
	}

	skip(): void {
		// `skip` forces the phase to `skipped`, overriding the derived value — then
		// recompute so the change is detected, emitted, and escalated.
		// idempotent / no-op after `status` is already terminal (a settled phase cannot be
		// re-forced) — but a parked `wait()` waiter is always released regardless (a terminal
		// phase must never hold one; kept unconditional for safety).
		if (!isTerminalStatus(this.status)) this.#force('skipped')
		this.#paused = false
		this.#release()
	}

	stop(): void {
		// `stop` forces the phase to `stopped` — same override discipline as `skip`;
		// `stopped` is a PhaseEventMap event, so this emit fires. No-op after `status` is already
		// terminal (a settled phase cannot be re-forced). Always releases a parked `wait()`
		// waiter (a permanently-ended phase has nothing left to pause for), even on
		// the no-op branch, for safety.
		if (!isTerminalStatus(this.status)) this.#force('stopped')
		this.#paused = false
		this.#release()
	}

	pause(): void {
		// Idempotent: a no-op when already paused or terminal — pausing a settled phase has
		// nothing to suspend.
		if (this.#paused || isTerminalStatus(this.status)) return
		this.#paused = true
		this.#gate = Promise.withResolvers<void>()
		this.#emitter.emit('pause')
	}

	resume(): void {
		// Idempotent: a no-op unless paused.
		if (!this.#paused) return
		this.#paused = false
		this.#release()
		this.#emitter.emit('resume')
	}

	wait(): Promise<void> {
		// Promise-parked, never a timer or busy-loop — resolves immediately when not
		// paused; while paused, the shared gate resolves on `resume` / `stop` / `skip`.
		return this.#paused && this.#gate !== undefined ? this.#gate.promise : Promise.resolve()
	}

	add(definition: TaskDefinition, index?: number): Result<TaskInterface, WorkflowError> {
		const status = this.status
		if (isTerminalStatus(status)) {
			return failure(
				new WorkflowError('MUTATION', `phase ${preview(this.#id)} is terminal`, {
					id: this.#id,
					status,
				}),
			)
		}
		const admitted = admitDefinition(
			taskDefinitionContract,
			definition,
			'MUTATION',
			`task definition for phase ${preview(this.#id)}`,
		)
		if (!admitted.success) return admitted
		const created = this.#mint(admitted.value)
		if (status === 'running') {
			// Running: only a pure append is eligible — a live runner subscribed to the `add`
			// event picks the new task up for same-run execution.
			const at = index ?? this.#tasks.count
			if (at !== this.#tasks.count) {
				return failure(
					new WorkflowError(
						'MUTATION',
						`phase ${preview(this.#id)} only accepts an append while executing`,
						{ id: this.#id, index: at },
					),
				)
			}
			return this.#addTo(created, index, at)
		}
		return this.#addTo(created, index, index ?? this.#tasks.count)
	}

	remove(id: string): Result<TaskInterface, WorkflowError> {
		if (this.status !== 'pending') {
			return failure(
				new WorkflowError('MUTATION', `phase ${preview(this.#id)} is not pending`, {
					id: this.#id,
					status: this.status,
				}),
			)
		}
		const result = this.#tasks.remove(id)
		if (result.success) this.#emitter.emit('remove', result.value)
		return result
	}

	move(id: string, index: number): Result<TaskInterface, WorkflowError> {
		if (this.status !== 'pending') {
			return failure(
				new WorkflowError('MUTATION', `phase ${preview(this.#id)} is not pending`, {
					id: this.#id,
					status: this.status,
				}),
			)
		}
		const result = this.#tasks.move(id, index)
		if (result.success) this.#emitter.emit('move', result.value, index)
		return result
	}

	update(id: string, patch: TaskUpdate): Result<TaskInterface, WorkflowError> {
		if (this.status !== 'pending') {
			return failure(
				new WorkflowError('MUTATION', `phase ${preview(this.#id)} is not pending`, {
					id: this.#id,
					status: this.status,
				}),
			)
		}
		const result = this.#tasks.update(id, patch)
		if (result.success) this.#emitter.emit('update', result.value)
		return result
	}

	patch(value: PhaseUpdate): void {
		// Defense-in-depth: the owning WorkflowInterface.update gates first, so a
		// direct call here throws unless this phase is genuinely `pending`.
		if (this.status !== 'pending') {
			throw new WorkflowError(
				'MUTATION',
				`phase ${preview(this.#id)} can only be patched while pending`,
				{
					id: this.#id,
					status: this.status,
				},
			)
		}
		const admitted = admitPatch(phaseUpdateContract, value, 'phase', this.#id)
		if (!admitted.success) throw admitted.error
		if (admitted.value.name !== undefined) this.#name = admitted.value.name
		if (admitted.value.description !== undefined) this.#description = admitted.value.description
		if (admitted.value.concurrency !== undefined) this.#concurrency = admitted.value.concurrency
		if (admitted.value.bail !== undefined) this.#bail = admitted.value.bail
	}

	snapshot(): PhaseSnapshot {
		// Pure JSON: identity + the effective status (override-or-derived) + the actual override
		// (emitted only when one is in force) + the effective `bail` this phase ran under (always —
		// a required field, like Workflow's) + the concurrency throttle (when set) + the tasks'
		// snapshots in positional order. Persisting the override + bail + concurrency directly lets a
		// restore reinstate them without guessing from a divergence.
		return {
			id: this.id,
			name: this.name,
			...(this.#description === undefined ? {} : { description: this.#description }),
			status: this.status,
			...(this.#override === undefined ? {} : { override: this.#override }),
			bail: this.#bail,
			...(this.#concurrency === undefined ? {} : { concurrency: this.#concurrency }),
			tasks: this.#tasks.tasks().map((task) => task.snapshot()),
		}
	}

	// Recompute the derived status after a child transition (the callback wired into each Task):
	// diff the new effective status against the baseline; on a change, advance the baseline, emit
	// the matching event, and escalate to the workflow. An override pins the status, so a forced
	// phase ignores further child churn. The phase event precedes the parent effect.
	#recompute(): void {
		const next = this.status
		if (next === this.#status) {
			// No phase-level change, but a child still transitioned — escalate so the workflow can
			// re-derive (its own diff decides whether the workflow itself changed + emits).
			this.#escalateUp()
			return
		}
		this.#status = next
		if (isTerminalStatus(next)) {
			this.#paused = false
			this.#release()
		}
		this.#emitFor(next)
		this.#escalateUp()
	}

	// Apply a forced status (skip / stop): set the override, then recompute so the change is
	// detected, emitted (when the status maps to an event), and escalated.
	#force(status: LifecycleStatus): void {
		this.#override = status
		this.#recompute()
	}

	// Emit the PhaseEventMap event matching a newly-entered status. `running` ⇒ `start`,
	// `completed` ⇒ `complete`, `failed` ⇒ `fail` (with the failing task's result), `stopped`
	// ⇒ `stop`, `skipped` ⇒ `skip`. `pending` has no event.
	#emitFor(status: LifecycleStatus): void {
		if (status === 'running') this.#emitter.emit('start', this.id)
		else if (status === 'completed') this.#emitter.emit('complete')
		else if (status === 'failed') this.#emitter.emit('fail', this.#failure())
		else if (status === 'skipped') this.#emitter.emit('skip')
		else if (status === 'stopped') this.#emitter.emit('stop')
	}

	// The failing task's real recorded {@link TaskResult} — the first task whose result is a
	// Failure — so the `fail` event carries the true cause. A phase derives `failed` only when a
	// child failed with a `Failure` result, so one always exists when `#emitFor('failed')` calls
	// this: assert that invariant (a programmer-error guard, mirroring `Runner.#dispatch`) rather
	// than fabricating a synthetic result — a fake, lineage-degenerate `TaskResult` would mask the
	// true cause while still type-checking.
	#failure(): TaskResult {
		const found = findFailure(this.results())
		if (found === undefined) {
			throw new WorkflowError(
				'INVARIANT',
				`phase ${preview(this.id)} derived failed with no failing task result`,
				{ phase: this.id },
			)
		}
		return found
	}

	// Resolve the parked `wait()` gate (when one exists) and clear it — the shared release step
	// behind `resume` / `stop` / `skip` (all three always release a parked waiter).
	#release(): void {
		if (this.#gate === undefined) return
		this.#gate.resolve()
		this.#gate = undefined
	}

	// Delegate an `add` to the task manager and emit `add` (the inserted task + its final
	// `at` index) on success — the shared tail of the hooked and un-hooked `add` branches.
	#addTo(
		task: TaskInterface,
		index: number | undefined,
		at: number,
	): Result<TaskInterface, WorkflowError> {
		const result = this.#tasks.add(task, index)
		if (result.success) this.#emitter.emit('add', result.value, at)
		return result
	}

	// Build one live task from its snapshot, threading its per-task options (its own `on` /
	// `metadata`, keyed by id under the phase options) and its restore state (including its
	// declarative `behavior` / `retries` / `timeout`), then append it.
	#append(
		task: TaskSnapshot,
		options: TaskOptions | undefined,
		handler: WorkflowFunction | undefined,
	): void {
		const created = this.#create(task, options, handler)
		this.#tasks.append(created)
	}

	// Build one live task wired to this phase — the shared construction step behind both
	// `#append` (build-time wiring, from a TaskSnapshot's restore state) and `#mint` (a live
	// `add`, from a freshly-converted TaskDefinition snapshot) — so a mint and a built/restored
	// task are wired identically (recompute cascade, emitter hooks, context stamping). The caller
	// supplies the once-resolved runtime handler for the construction moment it owns.
	#create(
		snapshot: TaskSnapshot,
		options: TaskOptions | undefined,
		handler: WorkflowFunction | undefined,
	): Task {
		return new Task(snapshot, {
			phase: this,
			escalate: this.#recompute.bind(this),
			...pickDefined({ options, handler, silence: this.#silence }),
		})
	}

	// mint a live task from a TaskDefinition for a live `add` — converts it to an initial
	// TaskSnapshot (definitionToSnapshot's per-task step, carrying its `behavior` / `retries` /
	// `timeout`) then resolves its handler once against the retained registry for this live mint.
	#mint(definition: TaskDefinition): Task {
		const snapshot = taskDefinitionToSnapshot(definition)
		const candidate =
			snapshot.behavior === undefined ? undefined : this.#functions?.[snapshot.behavior]
		return this.#create(snapshot, undefined, isFunction(candidate) ? candidate : undefined)
	}

	// The live tasks' statuses, in positional order — the input to `derivePhaseStatus`.
	#statuses(): readonly LifecycleStatus[] {
		return this.#tasks.tasks().map((task) => task.status)
	}
}
