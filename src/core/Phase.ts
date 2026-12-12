import type {
	LifecycleInterface,
	LifecycleStatus,
	PhaseContext,
	PhaseEventMap,
	PhaseInterface,
	PhaseMountOptions,
	PhaseSnapshot,
	PhaseUpdate,
	TaskDefinition,
	TaskInterface,
	TaskManagerInterface,
	TaskOptions,
	TaskResult,
	TaskSnapshot,
	TaskUpdate,
	WorkflowInterface,
} from './types.js'
import type { Result } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import {
	failure,
	isArray,
	isBoolean,
	isFunction,
	isNonEmptyString,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	optionalGroupOption,
	optionalOption,
	pickDefined,
	preview,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { phaseUpdateContract, silenceContract, taskDefinitionContract } from './contracts.js'
import { WorkflowError } from './errors.js'
import {
	admitDefinition,
	admitPatch,
	buildPhaseContext,
	buildWorkflowOptionError,
	computeBoundary,
	computePhaseStatus,
	findFailure,
	matchesTerminal,
	taskDefinitionToSnapshot,
} from './helpers.js'
import { Task } from './Task.js'
import { TaskManager } from './TaskManager.js'
import { isClock, isLifecycle, isLifecycleStatus, isWorkflow } from './validators.js'

/**
 * Represents the live derived state machine of one phase: an observable whose status is the
 * answer {@link LifecycleInterface.derive} gives over its tasks' presence, unless an override is
 * in force.
 *
 * @remarks
 * - **Derived status.** Each task change re-derives the phase over a {@link PhasePresence}; a
 *   changed status emits its event, and the phase then calls the mount's `escalate` step.
 * - **Override.** The `skip` and `stop` methods force the status while it is not terminal; the
 *   override survives a snapshot.
 * - **Edits.** In the `pending` status, the `add`, `remove`, `move`, `update`, and `patch` methods
 *   take any valid position; in the `running` status, only an appending `add` call; while
 *   terminal, none. A phase in the `pending` status before its workflow's pending suffix, or in a
 *   terminal workflow, refuses every edit, because its position is fixed.
 * - **Restore.** Construction rejects a snapshot whose recorded status differs from the one its
 *   tasks and override derive.
 *
 * @param snapshot - The phase's persisted state, with its task snapshots
 * @param mount - The {@link PhaseMountOptions} wiring
 * @throws Thrown when the mount bag or a field is invalid, as a `SCHEDULE` {@link WorkflowError};
 * when a snapshot field is malformed or the recorded status does not derive, as a `RESTORE`
 * {@link WorkflowError}; and when two tasks share one id, as a `MUTATION` {@link WorkflowError}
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
 * const phase = workflow.phase('build')
 * phase?.task('compile')?.start()
 * phase?.status // 'running'
 * ```
 */
export class Phase implements PhaseInterface {
	readonly #emitter: Emitter<PhaseEventMap>
	readonly #workflow: WorkflowInterface
	readonly #escalate: () => void
	readonly #lifecycle: LifecycleInterface
	readonly #now: () => number
	readonly #silence: number | undefined
	readonly #id: string
	readonly #tasks = new TaskManager()
	#name: string
	#description: string | undefined
	#bail: boolean
	#concurrency: number | undefined
	#override: LifecycleStatus | undefined
	#status: LifecycleStatus
	// The task statuses of the last derivation and its table answer, reused while they stay equal.
	#statuses: readonly LifecycleStatus[]
	#derived: LifecycleStatus
	#paused = false

	constructor(snapshot: PhaseSnapshot, mount: PhaseMountOptions) {
		const resolved = resolveOptionFields(
			mount,
			{
				// A callback carries no checkable signature beyond callability; each task admits its options.
				workflow: requiredOption(isWorkflow, { limit: 'a workflow' }),
				escalate: requiredOption((value): value is () => void => isFunction(value), {
					limit: 'a function',
				}),
				options: optionalGroupOption({
					on: optionalOption((value): value is EmitterHooks<PhaseEventMap> => isObject(value)),
					error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
					tasks: optionalOption((value): value is Readonly<Record<string, TaskOptions>> =>
						isRecord(value),
					),
				}),
				bail: optionalOption(isBoolean),
				silence: optionalOption(silenceContract.is),
				lifecycle: requiredOption(isLifecycle, { limit: 'a lifecycle' }),
				now: requiredOption(isClock, { limit: 'a function' }),
			},
			{
				door: 'new Phase',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new Phase', fault),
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
				override: optionalOption(
					(value): value is LifecycleStatus => value === 'skipped' || value === 'stopped',
				),
				bail: requiredOption(isBoolean, { limit: 'a boolean' }),
				concurrency: optionalOption((value): value is number => isSafeInteger(value) && value >= 1),
				// Each task snapshot is admitted by its own `Task` constructor.
				tasks: requiredOption((value): value is readonly TaskSnapshot[] => isArray(value), {
					limit: 'an array',
				}),
			},
			{
				door: 'new Phase',
				refuse: (fault) => buildWorkflowOptionError('RESTORE', 'new Phase', fault),
			},
		)
		const { options } = resolved
		const tasks = options?.tasks
		this.#emitter = new Emitter<PhaseEventMap>(
			pickDefined({ on: options?.on, error: options?.error }),
		)
		this.#workflow = resolved.workflow
		this.#escalate = resolved.escalate
		this.#lifecycle = resolved.lifecycle
		this.#now = resolved.now
		this.#silence = resolved.silence
		this.#id = fields.id
		this.#name = fields.name
		this.#description = fields.description
		this.#bail = resolved.bail ?? fields.bail
		this.#concurrency = fields.concurrency
		this.#override = fields.override
		for (const task of fields.tasks) {
			const id: unknown = isRecord(task) ? task.id : undefined
			const own = tasks !== undefined && isString(id) && Object.hasOwn(tasks, id)
			this.#tasks.append(this.#mint(task, own ? tasks[id] : undefined))
		}
		this.#statuses = this.#tasks.tasks().map((task) => task.status)
		this.#derived = computePhaseStatus(this.#statuses, this.#lifecycle)
		const status = this.#override ?? this.#derived
		if (status !== fields.status) {
			throw new WorkflowError(
				`Phase snapshot ${preview(fields.id)} records ${fields.status}, but its tasks derive ${status}`,
				{
					code: 'RESTORE',
					context: { phase: fields.id, recorded: fields.status, derived: status },
				},
			)
		}
		this.#status = status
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
		return buildPhaseContext(this.#workflow.context, {
			id: this.#id,
			name: this.#name,
			...(this.#description === undefined ? {} : { description: this.#description }),
		})
	}

	get workflow(): WorkflowInterface {
		return this.#workflow
	}

	get status(): LifecycleStatus {
		return this.#override ?? this.#derive(this.#tasks.tasks().map((task) => task.status))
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

	get tasks(): TaskManagerInterface {
		return this.#tasks
	}

	task(id: string): TaskInterface | undefined {
		return this.#tasks.task(id)
	}

	results(): readonly TaskResult[] {
		return this.#tasks.tasks().flatMap((task) => (task.result === undefined ? [] : [task.result]))
	}

	skip(): void {
		if (!matchesTerminal(this.status)) this.#force('skipped')
	}

	stop(): void {
		if (!matchesTerminal(this.status)) this.#force('stopped')
	}

	pause(): void {
		if (this.#paused || matchesTerminal(this.status)) return
		this.#paused = true
		this.#emitter.emit('pause')
	}

	resume(): void {
		if (!this.#paused) return
		this.#paused = false
		this.#emitter.emit('resume')
	}

	add(definition: TaskDefinition, index?: number): Result<TaskInterface, WorkflowError> {
		const status = this.status
		const at = index ?? this.#tasks.count
		if (matchesTerminal(status) || (status === 'running' && at !== this.#tasks.count)) {
			return failure(
				new WorkflowError(
					`Phase ${preview(this.#id)} is ${status}; ${status === 'running' ? 'only an append is accepted' : 'it takes no task'}`,
					{ code: 'MUTATION', context: { phase: this.#id, status, index: at } },
				),
			)
		}
		const pinned = status === 'pending' ? this.#pin() : undefined
		if (pinned !== undefined) return failure(pinned)
		const admitted = admitDefinition(
			taskDefinitionContract,
			definition,
			'MUTATION',
			`Task definition for phase ${preview(this.#id)}`,
		)
		if (!admitted.success) return admitted
		const added = this.#tasks.add(
			this.#mint(taskDefinitionToSnapshot(admitted.value), undefined),
			index,
		)
		if (added.success) this.#emitter.emit('add', added.value, at)
		return added
	}

	remove(id: string): Result<TaskInterface, WorkflowError> {
		const refused = this.#refuse()
		if (refused !== undefined) return failure(refused)
		const removed = this.#tasks.remove(id)
		if (removed.success) this.#emitter.emit('remove', removed.value)
		return removed
	}

	move(id: string, index: number): Result<TaskInterface, WorkflowError> {
		const refused = this.#refuse()
		if (refused !== undefined) return failure(refused)
		const moved = this.#tasks.move(id, index)
		if (moved.success) this.#emitter.emit('move', moved.value, index)
		return moved
	}

	update(id: string, patch: TaskUpdate): Result<TaskInterface, WorkflowError> {
		const refused = this.#refuse()
		if (refused !== undefined) return failure(refused)
		const updated = this.#tasks.update(id, patch)
		if (updated.success) this.#emitter.emit('update', updated.value)
		return updated
	}

	patch(value: PhaseUpdate): void {
		const refused = this.#refuse()
		if (refused !== undefined) throw refused
		const admitted = admitPatch(phaseUpdateContract, value, this.#id)
		if (!admitted.success) throw admitted.error
		const { name, description, concurrency, bail } = admitted.value
		if (name !== undefined) this.#name = name
		if (description !== undefined) this.#description = description
		if (concurrency !== undefined) this.#concurrency = concurrency
		if (bail !== undefined) this.#bail = bail
	}

	snapshot(): PhaseSnapshot {
		return {
			id: this.#id,
			name: this.#name,
			...(this.#description === undefined ? {} : { description: this.#description }),
			status: this.status,
			...(this.#override === undefined ? {} : { override: this.#override }),
			bail: this.#bail,
			...(this.#concurrency === undefined ? {} : { concurrency: this.#concurrency }),
			tasks: this.#tasks.tasks().map((task) => task.snapshot()),
		}
	}

	// The cascade step each task calls: re-derive, emit on a change, then always escalate.
	#recompute(): void {
		if (this.#override === undefined) {
			const statuses = this.#tasks.tasks().map((task) => task.status)
			this.#derived = this.#derive(statuses)
			this.#statuses = statuses
		}
		const next = this.#override ?? this.#derived
		if (next !== this.#status) {
			this.#status = next
			if (matchesTerminal(next)) this.#paused = false
			this.#announce(next)
		}
		this.#escalate()
	}

	#force(status: LifecycleStatus): void {
		this.#override = status
		this.#recompute()
	}

	// Answers the table's status over the task statuses, reusing the stored answer for the same list.
	#derive(statuses: readonly LifecycleStatus[]): LifecycleStatus {
		const recorded = this.#statuses
		return statuses.length === recorded.length &&
			statuses.every((status, index) => status === recorded[index])
			? this.#derived
			: computePhaseStatus(statuses, this.#lifecycle)
	}

	#announce(status: LifecycleStatus): void {
		if (status === 'running') this.#emitter.emit('start', this.#id)
		else if (status === 'completed') this.#emitter.emit('complete')
		else if (status === 'failed') this.#emitter.emit('fail', this.#cite())
		else if (status === 'skipped') this.#emitter.emit('skip')
		else if (status === 'stopped') this.#emitter.emit('stop')
	}

	// A phase derives the `failed` status only from a failed task, which records a `Failure` value.
	#cite(): TaskResult {
		const found = findFailure(this.results())
		if (found !== undefined) return found
		throw new WorkflowError(`Phase ${preview(this.#id)} derived failed with no failed result`, {
			code: 'INVARIANT',
			context: { phase: this.#id },
		})
	}

	#refuse(): WorkflowError | undefined {
		const status = this.status
		if (status === 'pending') return this.#pin()
		return new WorkflowError(
			`Phase ${preview(this.#id)} is ${status}; only a pending phase changes`,
			{
				code: 'MUTATION',
				context: { phase: this.#id, status },
			},
		)
	}

	// Refuses an edit to a pending phase whose workflow fixed its position: a terminal workflow, or
	// a position before the pending suffix.
	#pin(): WorkflowError | undefined {
		const workflow = this.#workflow.context.id
		const status = this.#workflow.status
		if (matchesTerminal(status)) {
			return new WorkflowError(
				`Workflow ${preview(workflow)} is ${status}; its phase ${preview(this.#id)} takes no edit`,
				{ code: 'MUTATION', context: { workflow, phase: this.#id, status } },
			)
		}
		const phases = this.#workflow.phases.phases()
		const position = phases.indexOf(this)
		const boundary = computeBoundary(phases.map((phase) => phase.status))
		if (position === -1 || position >= boundary) return undefined
		return new WorkflowError(
			`Workflow ${preview(workflow)} fixes phase ${preview(this.#id)} at position ${position}, which precedes the pending suffix that begins at position ${boundary}`,
			{ code: 'MUTATION', context: { workflow, phase: this.#id, boundary, positions: [position] } },
		)
	}

	#mint(snapshot: TaskSnapshot, options: TaskOptions | undefined): Task {
		return new Task(snapshot, {
			phase: this,
			escalate: () => this.#recompute(),
			lifecycle: this.#lifecycle,
			now: this.#now,
			...pickDefined({ options, silence: this.#silence }),
		})
	}
}
