import type {
	LifecycleInterface,
	LifecycleStatus,
	PhaseDefinition,
	PhaseInterface,
	PhaseManagerInterface,
	PhaseOptions,
	PhaseSnapshot,
	PhaseUpdate,
	TaskResult,
	WorkflowContext,
	WorkflowEventMap,
	WorkflowInterface,
	WorkflowMountOptions,
	WorkflowSnapshot,
} from './types.js'
import type { Result } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import {
	failure,
	isBoolean,
	isFunction,
	isObject,
	isRecord,
	optionalOption,
	pickDefined,
	preview,
	renderList,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { cloneWorkflowSnapshot } from './cloners.js'
import { phaseDefinitionContract, silenceContract } from './contracts.js'
import { WorkflowError } from './errors.js'
import {
	admitDefinition,
	buildWorkflowContext,
	buildWorkflowOptionError,
	collectWorkflowPresence,
	computeBoundary,
	findFailure,
	matchesFrontier,
	matchesTerminal,
	phaseDefinitionToSnapshot,
} from './helpers.js'
import { Phase } from './Phase.js'
import { PhaseManager } from './PhaseManager.js'
import { isClock, isLifecycle } from './validators.js'

/**
 * Represents the live root of a workflow tree: an observable whose status is the answer
 * {@link LifecycleInterface.derive} gives over its phases' presence under `bail`, unless an
 * override is in force.
 *
 * @remarks
 * - **Derived status.** Each phase change re-derives the workflow over a {@link WorkflowPresence};
 *   a changed status stamps `updated` through the mount's `now` and emits its event.
 * - **Override.** `skip` and `stop` force the status while it is not terminal, and `complete`
 *   forces a pending tree with no task; the override survives a snapshot.
 * - **Edits.** `add`, `remove`, `move`, and `update` reach only positions inside the pending
 *   suffix, the contiguous trailing run of `pending` phases, and none while terminal.
 * - **Teardown.** `destroy` marks the tree destroyed, forces every node that is not terminal to
 *   `stopped`, emits `destroy`, then destroys the task, phase, and workflow emitters in that
 *   order. The workflow holds no signal; a driving runner aborts its work on `destroy`.
 * - **Restore.** Construction owns the snapshot through `cloneWorkflowSnapshot` and rejects one
 *   whose phase order no run reaches or whose recorded status differs from the one its phases and
 *   override derive.
 *
 * Construction wiring `createWorkflow` owns: a consumer builds a tree through that factory, a
 * `WorkflowManager`, or a runner.
 *
 * @param snapshot - The workflow's persisted state, with its phase and task snapshots
 * @param mount - The {@link WorkflowMountOptions} wiring
 * @throws Thrown when the mount bag or a field is invalid, as a `SCHEDULE` {@link WorkflowError};
 * and when the snapshot is malformed, out of reachable order, or incoherent with its derivation,
 * as a `RESTORE` {@link WorkflowError}
 *
 * @example
 * ```ts
 * import { createLifecycle, definitionToSnapshot, Workflow } from '@orkestrel/workflow'
 *
 * const snapshot = definitionToSnapshot({ id: 'release', name: 'Release', phases: [] }, 0)
 * const workflow = new Workflow(snapshot, { lifecycle: createLifecycle(), now: () => 0 })
 * workflow.status // 'pending'
 * workflow.complete()
 * workflow.status // 'completed'
 * ```
 */
export class Workflow implements WorkflowInterface {
	readonly #emitter: Emitter<WorkflowEventMap>
	readonly #context: WorkflowContext
	readonly #lifecycle: LifecycleInterface
	readonly #now: () => number
	readonly #bail: boolean
	// The caller's `bail` override, threaded to every phase; absent when each phase keeps its own.
	readonly #policy: boolean | undefined
	readonly #silence: number | undefined
	readonly #created: number
	readonly #sequence: number
	readonly #phases = new PhaseManager()
	#updated: number
	#override: LifecycleStatus | undefined
	#status: LifecycleStatus
	#paused: boolean
	#destroyed = false

	constructor(snapshot: WorkflowSnapshot, mount: WorkflowMountOptions) {
		const resolved = resolveOptionFields(
			mount,
			{
				// A callback carries no checkable signature beyond callability, so each guard names
				// its declared type once; each phase admits its own options.
				on: optionalOption((value): value is EmitterHooks<WorkflowEventMap> => isObject(value)),
				bail: optionalOption(isBoolean),
				error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
				phases: optionalOption((value): value is Readonly<Record<string, PhaseOptions>> =>
					isRecord(value),
				),
				silence: optionalOption((value): value is number => silenceContract.is(value)),
				lifecycle: requiredOption(isLifecycle),
				now: requiredOption(isClock),
			},
			{
				door: 'new Workflow',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new Workflow', fault),
			},
		)
		const owned = cloneWorkflowSnapshot(snapshot)
		if (!matchesFrontier(owned.phases)) {
			throw new WorkflowError(
				`Workflow snapshot ${preview(owned.id)} holds a started phase after a phase that blocks the run`,
				{ code: 'RESTORE', context: { workflow: owned.id } },
			)
		}
		const { phases } = resolved
		this.#emitter = new Emitter<WorkflowEventMap>(
			pickDefined({ on: resolved.on, error: resolved.error }),
		)
		this.#context = buildWorkflowContext(owned)
		this.#lifecycle = resolved.lifecycle
		this.#now = resolved.now
		this.#bail = resolved.bail ?? owned.bail
		this.#policy = resolved.bail
		this.#silence = resolved.silence
		this.#created = owned.created
		this.#sequence = owned.sequence
		this.#updated = owned.updated
		this.#override = owned.override
		this.#paused = owned.paused
		for (const phase of owned.phases) {
			const own = phases !== undefined && Object.hasOwn(phases, phase.id)
			this.#phases.append(this.#mint(phase, own ? phases[phase.id] : undefined))
		}
		const status = this.status
		const unreached =
			owned.override === 'completed' && (this.#derive() !== 'pending' || !this.#empty())
		if (status !== owned.status || unreached) {
			throw new WorkflowError(
				`Workflow snapshot ${preview(owned.id)} records ${owned.status}, but its phases derive ${status}`,
				{
					code: 'RESTORE',
					context: { workflow: owned.id, recorded: owned.status, derived: this.#derive() },
				},
			)
		}
		this.#status = status
	}

	get emitter(): EmitterInterface<WorkflowEventMap> {
		return this.#emitter
	}

	get id(): string {
		return this.#context.id
	}

	get name(): string {
		return this.#context.name
	}

	get description(): string | undefined {
		return this.#context.description
	}

	get context(): WorkflowContext {
		return this.#context
	}

	get bail(): boolean {
		return this.#bail
	}

	get status(): LifecycleStatus {
		return this.#override ?? this.#derive()
	}

	get phases(): PhaseManagerInterface {
		return this.#phases
	}

	get paused(): boolean {
		return this.#paused
	}

	get destroyed(): boolean {
		return this.#destroyed
	}

	phase(id: string): PhaseInterface | undefined {
		return this.#phases.phase(id)
	}

	results(): readonly TaskResult[] {
		return this.#phases.phases().flatMap((phase) => phase.results())
	}

	skip(): void {
		if (!matchesTerminal(this.status)) this.#force('skipped')
	}

	stop(): void {
		if (!matchesTerminal(this.status)) this.#force('stopped')
	}

	complete(): void {
		if (this.status === 'pending' && this.#empty()) this.#force('completed')
	}

	pause(): void {
		// `destroy` leaves the status terminal, so the terminal check also refuses a destroyed tree.
		if (this.#paused || matchesTerminal(this.status)) return
		this.#paused = true
		this.#emitter.emit('pause')
	}

	resume(): void {
		if (!this.#paused) return
		this.#paused = false
		this.#emitter.emit('resume')
	}

	destroy(): void {
		if (this.#destroyed) return
		this.#destroyed = true
		const phases = this.#phases.phases()
		this.stop()
		for (const phase of phases) phase.stop()
		for (const phase of phases) {
			for (const task of phase.tasks.tasks()) {
				if (!matchesTerminal(task.status)) task.stop()
			}
		}
		this.#emitter.emit('destroy')
		for (const phase of phases) {
			for (const task of phase.tasks.tasks()) task.emitter.destroy()
			phase.emitter.destroy()
		}
		this.#emitter.destroy()
	}

	add(definition: PhaseDefinition, index?: number): Result<PhaseInterface, WorkflowError> {
		const at = index ?? this.#phases.count
		const refused = this.#refuse([at])
		if (refused !== undefined) return failure(refused)
		const admitted = admitDefinition(
			phaseDefinitionContract,
			definition,
			'MUTATION',
			`Phase definition for workflow ${preview(this.id)}`,
		)
		if (!admitted.success) return admitted
		const added = this.#phases.add(
			this.#mint(phaseDefinitionToSnapshot(admitted.value, this.#bail), undefined),
			index,
		)
		if (added.success) this.#emitter.emit('add', added.value, at)
		return added
	}

	remove(id: string): Result<PhaseInterface, WorkflowError> {
		const refused = this.#refuse(this.#position(id))
		if (refused !== undefined) return failure(refused)
		const removed = this.#phases.remove(id)
		if (removed.success) this.#emitter.emit('remove', removed.value)
		return removed
	}

	move(id: string, index: number): Result<PhaseInterface, WorkflowError> {
		const refused = this.#refuse([...this.#position(id), index])
		if (refused !== undefined) return failure(refused)
		const moved = this.#phases.move(id, index)
		if (moved.success) this.#emitter.emit('move', moved.value, index)
		return moved
	}

	update(id: string, patch: PhaseUpdate): Result<PhaseInterface, WorkflowError> {
		const refused = this.#refuse(this.#position(id))
		if (refused !== undefined) return failure(refused)
		const updated = this.#phases.update(id, patch)
		if (updated.success) this.#emitter.emit('update', updated.value)
		return updated
	}

	snapshot(): WorkflowSnapshot {
		const description = this.#context.description
		return {
			id: this.#context.id,
			name: this.#context.name,
			...(description === undefined ? {} : { description }),
			status: this.status,
			...(this.#override === undefined ? {} : { override: this.#override }),
			bail: this.#bail,
			paused: this.#paused,
			phases: this.#phases.phases().map((phase) => phase.snapshot()),
			sequence: this.#sequence,
			created: this.#created,
			updated: this.#updated,
		}
	}

	// The cascade step each phase calls: re-derive, then stamp and emit on a change.
	#recompute(): void {
		const next = this.status
		if (next === this.#status) return
		this.#status = next
		if (matchesTerminal(next)) this.#paused = false
		this.#updated = Math.max(this.#now(), this.#updated)
		this.#announce(next)
	}

	#force(status: LifecycleStatus): void {
		this.#override = status
		this.#recompute()
	}

	#derive(): LifecycleStatus {
		const phases = this.#phases
			.phases()
			.map((phase) => ({ status: phase.status, bail: phase.bail }))
		return this.#lifecycle.derive(collectWorkflowPresence(phases)).status
	}

	#empty(): boolean {
		return this.#phases.phases().every((phase) => phase.tasks.count === 0)
	}

	#announce(status: LifecycleStatus): void {
		if (status === 'running') this.#emitter.emit('start', this.#context.id)
		else if (status === 'completed') this.#emitter.emit('complete')
		else if (status === 'failed') this.#emitter.emit('fail', this.#failure())
		else if (status === 'skipped') this.#emitter.emit('skip')
		else if (status === 'stopped') this.#emitter.emit('stop')
	}

	// A workflow derives `failed` only from a phase failed under `bail`, which holds a failed result.
	#failure(): TaskResult {
		const found = findFailure(this.results())
		if (found !== undefined) return found
		throw new WorkflowError(`Workflow ${preview(this.id)} derived failed with no failed result`, {
			code: 'INVARIANT',
			context: { workflow: this.id },
		})
	}

	#position(id: string): readonly number[] {
		const index = this.#phases.phases().findIndex((phase) => phase.id === id)
		return index === -1 ? [] : [index]
	}

	// Refuses an edit while terminal, or when a position it touches precedes the pending suffix.
	#refuse(positions: readonly number[]): WorkflowError | undefined {
		const status = this.status
		if (matchesTerminal(status)) {
			return new WorkflowError(`Workflow ${preview(this.id)} is ${status}; it takes no edit`, {
				code: 'MUTATION',
				context: { workflow: this.id, status },
			})
		}
		const boundary = computeBoundary(this.#phases.phases().map((phase) => phase.status))
		const outside = positions.filter((position) => position < boundary)
		if (outside.length === 0) return undefined
		return new WorkflowError(
			`Positions ${renderList(outside.map(String))} precede the pending suffix, which begins at ${boundary}`,
			{ code: 'MUTATION', context: { workflow: this.id, boundary, positions: outside } },
		)
	}

	#mint(snapshot: PhaseSnapshot, options: PhaseOptions | undefined): Phase {
		return new Phase(snapshot, {
			workflow: this,
			escalate: () => this.#recompute(),
			lifecycle: this.#lifecycle,
			now: this.#now,
			...pickDefined({ options, bail: this.#policy, silence: this.#silence }),
		})
	}
}
