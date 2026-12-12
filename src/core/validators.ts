import type {
	FlowPacerInterface,
	LifecycleEvent,
	LifecycleInterface,
	LifecycleStatus,
	PhaseContext,
	PhaseDefinition,
	PhaseInterface,
	PhaseSnapshot,
	PhaseUpdate,
	TaskActivity,
	TaskActivityInput,
	TaskContext,
	TaskDefinition,
	TaskFailure,
	TaskInterface,
	TaskProgress,
	TaskResult,
	TaskSnapshot,
	TaskSpan,
	TaskUpdate,
	WorkflowContext,
	WorkflowEntry,
	WorkflowInterface,
	WorkflowJournalStoreInterface,
	WorkflowRegistry,
	WorkflowSnapshot,
	WorkflowSnapshotStoreInterface,
	WorkflowStorage,
	WorkflowTableMap,
} from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import type { Guard } from '@orkestrel/contract'
import type { DatabaseInterface } from '@orkestrel/database'
import type { EmitterErrorHandler, EmitterHooks, EventMap } from '@orkestrel/emitter'
import type { QueueStoreInterface } from '@orkestrel/queue'
import type { LogicalDefinition, ReasonInterface } from '@orkestrel/reason'
import {
	arrayOf,
	holds,
	isArray,
	isBoolean,
	isBoundedJSONRecord,
	isFiniteNumber,
	isFunction,
	isJSONValue,
	isNonEmptyString,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	literalOf,
	objectOf,
	recordOf,
	whereOf,
} from '@orkestrel/contract'
import { isLogicalDefinition } from '@orkestrel/reason'
import {
	ATTEMPT_SETTLEMENTS,
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	RUN_ADMISSIONS,
	STATUS_DERIVATIONS,
	TASK_FAILURE_ORIGINS,
	TASK_TRANSITIONS,
	WORKFLOW_ENTRY_EVENTS,
} from './constants.js'
import { buildEntryId, matchesContext, matchesKeys, matchesStructural } from './helpers.js'

/**
 * Checks whether a value carries a function-valued `reason` member, the one member the lifecycle
 * calls on a borrowed engine.
 *
 * @remarks
 * Reads the `reason` member through the `Reflect.get` function, so a prototype method satisfies the
 * check. A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `reason` member is
 * a function; false otherwise
 *
 * @example
 * ```ts
 * isReasonHolder(createReason({ reasoners: [createLogicalReasoner()] })) // true
 * isReasonHolder({ reason: 'logical' }) // false
 * ```
 */
export const isReasonHolder: Guard<ReasonInterface> = whereOf<object, ReasonInterface>(
	objectOf({ reason: isFunction }),
	(_candidate): _candidate is ReasonInterface => true,
)

// === Definitions, activity, and snapshots

/**
 * Checks whether a value is a {@link LifecycleStatus} of the `LIFECYCLE_STATUSES` catalog.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a lifecycle status; false otherwise
 *
 * @example
 * ```ts
 * isLifecycleStatus('running') // true
 * isLifecycleStatus('paused') // false
 * ```
 */
export const isLifecycleStatus: Guard<LifecycleStatus> = literalOf(...LIFECYCLE_STATUSES)

/**
 * Checks whether a value is a {@link LifecycleEvent} of the `LIFECYCLE_EVENTS` catalog.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a lifecycle event; false otherwise
 *
 * @example
 * ```ts
 * isLifecycleEvent('fail') // true
 * isLifecycleEvent('restore') // false
 * ```
 */
export const isLifecycleEvent: Guard<LifecycleEvent> = literalOf(...LIFECYCLE_EVENTS)

/**
 * Checks whether a value is a {@link WorkflowContext}: a non-empty `id` and `name` fields, an
 * optional string `description` field, and no other key.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a workflow context; false otherwise
 *
 * @example
 * ```ts
 * isWorkflowContext({ id: 'release', name: 'Release' }) // true
 * ```
 */
export function isWorkflowContext(value: unknown): value is WorkflowContext {
	return holds(
		() =>
			isRecord(value) &&
			matchesKeys(value, ['id', 'name', 'description']) &&
			isNonEmptyString(value.id) &&
			isNonEmptyString(value.name) &&
			(value.description === undefined || isString(value.description)),
	)
}

/**
 * Checks whether a value is a {@link PhaseContext}: a workflow context identity plus the
 * `workflow` lineage.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a phase context; false otherwise
 *
 * @example
 * ```ts
 * isPhaseContext({ id: 'build', name: 'Build', workflow: { id: 'release', name: 'Release' } }) // true
 * ```
 */
export function isPhaseContext(value: unknown): value is PhaseContext {
	return holds(
		() =>
			isRecord(value) &&
			matchesKeys(value, ['id', 'name', 'description', 'workflow']) &&
			isNonEmptyString(value.id) &&
			isNonEmptyString(value.name) &&
			(value.description === undefined || isString(value.description)) &&
			isWorkflowContext(value.workflow),
	)
}

/**
 * Checks whether a value is a {@link TaskContext}: a workflow context identity plus the `phase`
 * lineage.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a task context; false otherwise
 *
 * @example
 * ```ts
 * isTaskContext({ id: 'compile', name: 'Compile', phase: { id: 'build', name: 'Build' } }) // false
 * ```
 */
export function isTaskContext(value: unknown): value is TaskContext {
	return holds(
		() =>
			isRecord(value) &&
			matchesKeys(value, ['id', 'name', 'description', 'phase']) &&
			isNonEmptyString(value.id) &&
			isNonEmptyString(value.name) &&
			(value.description === undefined || isString(value.description)) &&
			isPhaseContext(value.phase),
	)
}

/**
 * Checks whether a value is a persisted {@link TaskFailure}: an `origin` field of the
 * `TASK_FAILURE_ORIGINS` catalog, a non-empty `message` field, and no other key.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a task failure; false otherwise
 *
 * @example
 * ```ts
 * isTaskFailure({ origin: 'handler', message: 'Compiler exited 2' }) // true
 * ```
 */
export function isTaskFailure(value: unknown): value is TaskFailure {
	return holds(
		() =>
			isRecord(value) &&
			matchesKeys(value, ['origin', 'message']) &&
			TASK_FAILURE_ORIGINS.some((origin) => origin === value.origin) &&
			isNonEmptyString(value.message),
	)
}

/**
 * Checks whether a value is a {@link TaskResult} whose lineage agrees with itself and whose boxed
 * outcome fits its status.
 *
 * @remarks
 * The `task.phase` context and the `phase` context name one phase, and every workflow context in
 * the lineage names one workflow. A `completed` status boxes a value of the `Success` type holding
 * JSON, a `failed` status boxes a value of the `Failure` type holding a {@link TaskFailure}, and
 * any other status boxes nothing.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a coherent task result; false otherwise
 *
 * @example
 * ```ts
 * isTaskResult(task.result) // true for a settled task
 * ```
 */
export function isTaskResult(value: unknown): value is TaskResult {
	return holds(() => {
		if (
			!isRecord(value) ||
			!matchesKeys(value, ['task', 'phase', 'workflow', 'status', 'result', 'timestamp'])
		) {
			return false
		}
		const { task, phase, workflow, status, result, timestamp } = value
		if (
			!isTaskContext(task) ||
			!isPhaseContext(phase) ||
			!isWorkflowContext(workflow) ||
			!isLifecycleStatus(status) ||
			!isFiniteNumber(timestamp) ||
			timestamp < 0 ||
			!matchesContext(task.phase, phase) ||
			!matchesContext(task.phase.workflow, workflow) ||
			!matchesContext(phase.workflow, workflow)
		) {
			return false
		}
		if (status === 'completed') {
			return (
				isRecord(result) &&
				matchesKeys(result, ['success', 'value']) &&
				result.success === true &&
				isJSONValue(result.value)
			)
		}
		if (status === 'failed') {
			return (
				isRecord(result) &&
				matchesKeys(result, ['success', 'error']) &&
				result.success === false &&
				isTaskFailure(result.error)
			)
		}
		return result === undefined
	})
}

/**
 * Checks whether a value is a list of {@link TaskSpan} entries with unique ids.
 *
 * @remarks
 * Each span holds a non-empty `id` and `name` fields, a finite non-negative `started` field, and no
 * other key.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a list of uniquely identified spans; false otherwise
 *
 * @example
 * ```ts
 * isTaskSpanList([{ id: 'emit', name: 'Emit files', started: 10 }]) // true
 * ```
 */
export function isTaskSpanList(value: unknown): value is readonly TaskSpan[] {
	return holds(
		() =>
			isArray(value) &&
			value.every(
				(span) =>
					isRecord(span) &&
					matchesKeys(span, ['id', 'name', 'started']) &&
					isNonEmptyString(span.id) &&
					isNonEmptyString(span.name) &&
					isFiniteNumber(span.started) &&
					span.started >= 0,
			) &&
			new Set(value.map((span) => (isRecord(span) ? span.id : undefined))).size === value.length,
	)
}

/**
 * Checks whether a value is a {@link TaskProgress}: a finite non-negative `progress` field, an
 * optional `total` field of at least that `progress` field, and an optional non-empty `message`
 * field.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a task progress; false otherwise
 *
 * @example
 * ```ts
 * isTaskProgress({ progress: 5, total: 2 }) // false
 * ```
 */
export function isTaskProgress(value: unknown): value is TaskProgress {
	return holds(() => {
		if (!isRecord(value) || !matchesKeys(value, ['progress', 'total', 'message'])) return false
		const { progress, total, message } = value
		return (
			isFiniteNumber(progress) &&
			progress >= 0 &&
			(total === undefined || (isFiniteNumber(total) && total >= progress)) &&
			(message === undefined || isNonEmptyString(message))
		)
	})
}

/**
 * Checks whether a value is a {@link TaskActivityInput}: an optional non-empty `note` field, an
 * optional {@link TaskProgress}, optional span lists whose ids are unique across both lists, and no
 * other key.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is an activity frame a task can report; false otherwise
 *
 * @example
 * ```ts
 * isTaskActivityInput({ note: 'Compiling', progress: { progress: 2, total: 5 } }) // true
 * ```
 */
export function isTaskActivityInput(value: unknown): value is TaskActivityInput {
	return holds(() => {
		if (
			!isRecord(value) ||
			!matchesKeys(value, ['note', 'progress', 'operations', 'constraints'])
		) {
			return false
		}
		const { note, progress, operations, constraints } = value
		if (
			(note !== undefined && !isNonEmptyString(note)) ||
			(progress !== undefined && !isTaskProgress(progress)) ||
			(operations !== undefined && !isTaskSpanList(operations)) ||
			(constraints !== undefined && !isTaskSpanList(constraints))
		) {
			return false
		}
		const ids = [...(operations ?? []), ...(constraints ?? [])].map((span) => span.id)
		return new Set(ids).size === ids.length
	})
}

/**
 * Checks whether a value is a committed {@link TaskActivity}: an activity frame with both span
 * lists present and a finite non-negative `updated` stamp.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a committed task activity; false otherwise
 *
 * @example
 * ```ts
 * isTaskActivity({ operations: [], constraints: [], updated: 12 }) // true
 * ```
 */
export function isTaskActivity(value: unknown): value is TaskActivity {
	return holds(() => {
		if (!isRecord(value)) return false
		const { updated, ...frame } = value
		return (
			isFiniteNumber(updated) &&
			updated >= 0 &&
			frame.operations !== undefined &&
			frame.constraints !== undefined &&
			isTaskActivityInput(frame)
		)
	})
}

/**
 * Checks whether a value is a coherent {@link TaskSnapshot}.
 *
 * @remarks
 * Beside the field types, the check holds these rules:
 * - The `attempts` field stays within the `retries + 1` expression, and a `pending` task keeps one
 *   attempt left.
 * - A `running`, `completed`, or `failed` task consumed an attempt and carries the `activity`
 *   field; a `pending` task carries none.
 * - A `completed` or `failed` task carries a {@link TaskResult} of its own status naming this task;
 *   any other status carries none.
 * - The `timeout` field is a positive safe integer; the run admission refuses one past the
 *   `MAX_TIMEOUT_MS` constant.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a coherent task snapshot; false otherwise
 *
 * @example
 * ```ts
 * isTaskSnapshot({ id: 'compile', name: 'Compile', status: 'pending', metadata: {}, attempts: 0 }) // true
 * ```
 */
export function isTaskSnapshot(value: unknown): value is TaskSnapshot {
	return holds(() => {
		if (
			!isRecord(value) ||
			!matchesKeys(value, [
				'id',
				'name',
				'description',
				'status',
				'result',
				'metadata',
				'attempts',
				'behavior',
				'retries',
				'timeout',
				'activity',
			])
		) {
			return false
		}
		const { id, name, description, status, result, metadata, attempts } = value
		const { behavior, retries, timeout, activity } = value
		if (
			!isNonEmptyString(id) ||
			!isNonEmptyString(name) ||
			(description !== undefined && !isString(description)) ||
			!isLifecycleStatus(status) ||
			!isBoundedJSONRecord(metadata) ||
			!isSafeInteger(attempts) ||
			attempts < 0 ||
			(behavior !== undefined && !isNonEmptyString(behavior)) ||
			(retries !== undefined && (!isSafeInteger(retries) || retries < 0)) ||
			(timeout !== undefined && (!isSafeInteger(timeout) || timeout < 1)) ||
			(activity !== undefined && !isTaskActivity(activity))
		) {
			return false
		}
		const budget = isSafeInteger(retries) ? retries + 1 : 1
		const launched = status === 'running' || status === 'completed' || status === 'failed'
		const context = { id, name, ...(isString(description) ? { description } : {}) }
		return (
			attempts <= budget &&
			(status !== 'pending' || (attempts < budget && activity === undefined)) &&
			(!launched || (attempts >= 1 && activity !== undefined)) &&
			(status === 'completed' || status === 'failed'
				? isTaskResult(result) && result.status === status && matchesContext(result.task, context)
				: result === undefined)
		)
	})
}

/**
 * Checks whether a value is a coherent {@link PhaseSnapshot}.
 *
 * @remarks
 * An `override` field is in the `skipped` or `stopped` status and equals the `status` field; the
 * `concurrency` field is a positive safe integer; each task is a coherent {@link TaskSnapshot} with
 * a unique id whose result names this phase. The check reads no lifecycle table, so a status the
 * tasks do not derive passes here.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a coherent phase snapshot; false otherwise
 *
 * @example
 * ```ts
 * isPhaseSnapshot({ id: 'build', name: 'Build', status: 'pending', bail: false, tasks: [] }) // true
 * ```
 */
export function isPhaseSnapshot(value: unknown): value is PhaseSnapshot {
	return holds(() => {
		if (
			!isRecord(value) ||
			!matchesKeys(value, [
				'id',
				'name',
				'description',
				'status',
				'override',
				'bail',
				'concurrency',
				'tasks',
			])
		) {
			return false
		}
		const { id, name, description, status, override, bail, concurrency, tasks } = value
		if (
			!isNonEmptyString(id) ||
			!isNonEmptyString(name) ||
			(description !== undefined && !isString(description)) ||
			!isLifecycleStatus(status) ||
			(override !== undefined &&
				((override !== 'skipped' && override !== 'stopped') || override !== status)) ||
			!isBoolean(bail) ||
			(concurrency !== undefined && (!isSafeInteger(concurrency) || concurrency < 1)) ||
			!isArray(tasks) ||
			!tasks.every(isTaskSnapshot)
		) {
			return false
		}
		const context = { id, name, ...(isString(description) ? { description } : {}) }
		return (
			new Set(tasks.map((task) => task.id)).size === tasks.length &&
			tasks.every((task) => task.result === undefined || matchesContext(task.result.phase, context))
		)
	})
}

/**
 * Checks whether a value is a coherent {@link WorkflowSnapshot}.
 *
 * @remarks
 * An `override` field is in the `completed`, `skipped`, or `stopped` status and equals the `status`
 * field; the `sequence` field is a non-negative safe integer; the `updated` field is at least the
 * `created` field; each phase is a coherent {@link PhaseSnapshot} with a unique id whose task
 * results name this workflow. The check reads no lifecycle table, so a status the phases do not
 * derive passes here.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a coherent workflow snapshot; false otherwise
 *
 * @example
 * ```ts
 * isWorkflowSnapshot(definitionToSnapshot(definition, 0)) // true
 * ```
 */
export function isWorkflowSnapshot(value: unknown): value is WorkflowSnapshot {
	return holds(() => {
		if (
			!isRecord(value) ||
			!matchesKeys(value, [
				'id',
				'name',
				'description',
				'status',
				'override',
				'bail',
				'paused',
				'phases',
				'sequence',
				'created',
				'updated',
			])
		) {
			return false
		}
		const { id, name, description, status, override, bail, paused } = value
		const { phases, sequence, created, updated } = value
		if (
			!isNonEmptyString(id) ||
			!isNonEmptyString(name) ||
			(description !== undefined && !isString(description)) ||
			!isLifecycleStatus(status) ||
			(override !== undefined &&
				((override !== 'completed' && override !== 'skipped' && override !== 'stopped') ||
					override !== status)) ||
			!isBoolean(bail) ||
			!isBoolean(paused) ||
			!isSafeInteger(sequence) ||
			sequence < 0 ||
			!isFiniteNumber(created) ||
			created < 0 ||
			!isFiniteNumber(updated) ||
			updated < created ||
			!isArray(phases) ||
			!phases.every(isPhaseSnapshot)
		) {
			return false
		}
		const context = { id, name, ...(isString(description) ? { description } : {}) }
		return (
			new Set(phases.map((phase) => phase.id)).size === phases.length &&
			phases.every((phase) =>
				phase.tasks.every(
					(task) => task.result === undefined || matchesContext(task.result.workflow, context),
				),
			)
		)
	})
}

// === Entities

/**
 * Checks whether a value carries the members a tree reads on its shared evaluator: the
 * `definitions` list and the four decision `transition`, `derive`, `admit`, and `settle` methods.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype method satisfies the check.
 * Each entry of the `definitions` list passes the `isLogicalDefinition` guard of the
 * `@orkestrel/reason` package. A revoked proxy or a throwing accessor yields the `false` value
 * rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `definitions`
 * member lists logical definitions and whose four decision members are functions; false otherwise
 *
 * @example
 * ```ts
 * isLifecycle(createLifecycle()) // true
 * isLifecycle({ transition: () => undefined }) // false
 * ```
 */
export const isLifecycle: Guard<LifecycleInterface> = whereOf<object, LifecycleInterface>(
	objectOf({
		// Each shipped table is a deeply frozen tree the `isLogicalDefinition` guard admits.
		definitions: arrayOf(
			(definition: unknown): definition is LogicalDefinition =>
				definition === TASK_TRANSITIONS ||
				definition === STATUS_DERIVATIONS ||
				definition === RUN_ADMISSIONS ||
				definition === ATTEMPT_SETTLEMENTS ||
				isLogicalDefinition(definition),
		),
		transition: isFunction,
		derive: isFunction,
		admit: isFunction,
		settle: isFunction,
	}),
	(_candidate): _candidate is LifecycleInterface => true,
)

/**
 * Checks whether a value is a function a tree can read its clock through.
 *
 * @remarks
 * A function carries no checkable return type, so the check stops at callability; a tree stamps
 * whatever number the clock returns.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a function; false otherwise
 *
 * @example
 * ```ts
 * isClock(() => 1_700_000_000_000) // true
 * isClock(1_700_000_000_000) // false
 * ```
 */
export function isClock(value: unknown): value is () => number {
	return isFunction(value)
}

/**
 * Checks whether a value carries the members a task reads on its parent phase: a `context` member
 * that is a phase context and an object-valued `workflow` member.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype accessor satisfies the
 * check. A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `context` member
 * passes {@link isPhaseContext} and whose `workflow` member is an object; false otherwise
 *
 * @example
 * ```ts
 * isPhase(workflow.phase('build')) // true
 * isPhase({ context: { id: 'build', name: 'Build' } }) // false
 * ```
 */
export const isPhase: Guard<PhaseInterface> = whereOf(
	objectOf({ context: isPhaseContext, workflow: isObject }),
	(_candidate): _candidate is PhaseInterface => true,
)

/**
 * Checks whether a value carries the members a task controller reads on its live task: a
 * function-valued `snapshot` member, a `context` member that is a task context, a `status` member
 * from the lifecycle vocabulary, object-valued `phase`, `workflow`, and `emitter` members, and a
 * boolean `paused` member.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype accessor or method satisfies
 * the check. A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose seven members pass
 * their checks; false otherwise
 *
 * @example
 * ```ts
 * isTask(workflow.phase('build')?.task('compile')) // true
 * isTask({ context: { id: 'compile', name: 'Compile' } }) // false
 * ```
 */
export const isTask: Guard<TaskInterface> = whereOf(
	objectOf({
		snapshot: isFunction,
		context: isTaskContext,
		status: isLifecycleStatus,
		phase: isObject,
		workflow: isObject,
		paused: isBoolean,
		emitter: isObject,
	}),
	(_candidate): _candidate is TaskInterface => true,
)

/**
 * Checks whether a value carries the members a phase reads on its parent workflow: a `context`
 * member that is a workflow context, a `status` member from the lifecycle vocabulary, and a
 * `phases` member whose `phases` method lists the phases.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype accessor satisfies the
 * check. A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `context` member
 * passes {@link isWorkflowContext}, whose `status` member passes {@link isLifecycleStatus}, and
 * whose `phases` member carries a function-valued `phases` member; false otherwise
 *
 * @example
 * ```ts
 * isWorkflow(createWorkflow({ id: 'release', name: 'Release', phases: [] })) // true
 * isWorkflow({ context: { id: 'release', name: 'Release' } }) // false
 * ```
 */
export const isWorkflow: Guard<WorkflowInterface> = whereOf(
	objectOf({
		context: isWorkflowContext,
		status: isLifecycleStatus,
		phases: objectOf({ phases: isFunction }),
	}),
	(_candidate): _candidate is WorkflowInterface => true,
)

/**
 * Checks whether a value carries the three function-valued members of a snapshot store: the `get`,
 * `set`, and `delete` methods.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype method satisfies the check.
 * A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `get`, `set`, and
 * `delete` members are functions; false otherwise
 *
 * @example
 * ```ts
 * isSnapshotStore({ get: async () => undefined, set: async () => {}, delete: async () => {} }) // true
 * isSnapshotStore({}) // false
 * ```
 */
export const isSnapshotStore: Guard<WorkflowSnapshotStoreInterface> = whereOf<
	object,
	WorkflowSnapshotStoreInterface
>(
	objectOf({ get: isFunction, set: isFunction, delete: isFunction }),
	(_candidate): _candidate is WorkflowSnapshotStoreInterface => true,
)

// === Generic substrate

/**
 * Checks whether a value carries the two members a `FlowController` class reads from a unit's abort
 * handle: a boolean `aborted` member and a function-valued `abort` member.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype accessor or method satisfies
 * the check. A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `aborted` member
 * is a boolean and whose `abort` member is a function; false otherwise
 *
 * @example
 * ```ts
 * isAbortHandle(createAbort()) // true
 * isAbortHandle({ aborted: false }) // false
 * ```
 */
export const isAbortHandle: Guard<AbortInterface> = whereOf(
	objectOf({ aborted: isBoolean, abort: isFunction }),
	(_candidate): _candidate is AbortInterface => true,
)

/**
 * Checks whether a value is a one-based attempt number: a safe integer of at least 1.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a safe integer of at least 1; false otherwise
 *
 * @example
 * ```ts
 * isAttempt(1) // true
 * isAttempt(0) // false
 * ```
 */
export function isAttempt(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1
}

/**
 * Checks whether a value carries the two pacing methods of a {@link FlowPacerInterface}: a
 * function-valued `yield` member and a function-valued `delay` member.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype method satisfies the check.
 * A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `yield` and
 * `delay` members are functions; false otherwise
 *
 * @example
 * ```ts
 * isFlowPacer(createFlowPacer()) // true
 * isFlowPacer({ yield: () => Promise.resolve() }) // false
 * ```
 */
export const isFlowPacer: Guard<FlowPacerInterface> = whereOf<object, FlowPacerInterface>(
	objectOf({ yield: isFunction, delay: isFunction }),
	(_candidate): _candidate is FlowPacerInterface => true,
)

// === Stores

/**
 * Checks whether a value is a journal sequence: a non-negative safe integer.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a safe integer of at least 0; false otherwise
 *
 * @example
 * ```ts
 * isSequence(0) // true
 * isSequence(-1) // false
 * ```
 */
export function isSequence(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0
}

/**
 * Checks whether a value is a {@link TaskDefinition} the `taskDefinitionContract` contract admits,
 * with no undeclared member.
 *
 * @remarks
 * A hand guard for the per-entry read of a journal store, kept in directional parity with the
 * contract over the JSON values a store reads. An optional member is either absent or of its
 * declared type, never a present `undefined` value. The `timeout` setting is a positive safe
 * integer; the contract also refuses one past the `MAX_TIMEOUT_MS` constant of the
 * `@orkestrel/timeout` package, which this module does not import, and a workflow admits a
 * definition through the contract.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a task definition; false otherwise
 *
 * @example
 * ```ts
 * isTaskDefinition({ id: 'lint', name: 'Lint', retries: 1 }) // true
 * isTaskDefinition({ id: 'lint', name: 'Lint', tasks: [] }) // false
 * ```
 */
export function isTaskDefinition(value: unknown): value is TaskDefinition {
	return holds(() =>
		recordOf(
			{
				id: isNonEmptyString,
				name: isNonEmptyString,
				description: isString,
				behavior: isNonEmptyString,
				retries: whereOf(isSafeInteger, (count) => count >= 0),
				timeout: whereOf(isSafeInteger, (span) => span >= 1),
			},
			['description', 'behavior', 'retries', 'timeout'],
		)(value),
	)
}

/**
 * Checks whether a value is a {@link PhaseDefinition} the `phaseDefinitionContract` contract
 * admits, with no undeclared member at any level.
 *
 * @remarks
 * A hand guard kept in directional parity with the contract, as {@link isTaskDefinition} is: the
 * `tasks` member is a dense array of task definitions, and the `concurrency` field is a positive
 * safe integer.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a phase definition; false otherwise
 *
 * @example
 * ```ts
 * isPhaseDefinition({ id: 'verify', name: 'Verify', tasks: [{ id: 'lint', name: 'Lint' }] }) // true
 * isPhaseDefinition({ id: 'verify', name: 'Verify', tasks: 7 }) // false
 * ```
 */
export function isPhaseDefinition(value: unknown): value is PhaseDefinition {
	return holds(() =>
		recordOf(
			{
				id: isNonEmptyString,
				name: isNonEmptyString,
				description: isString,
				tasks: arrayOf(isTaskDefinition),
				concurrency: whereOf(isSafeInteger, (limit) => limit >= 1),
				bail: isBoolean,
			},
			['description', 'concurrency', 'bail'],
		)(value),
	)
}

/**
 * Checks whether a value is a {@link TaskUpdate} the `taskUpdateContract` contract admits, with no
 * undeclared member.
 *
 * @remarks
 * A hand guard kept in directional parity with the contract, as {@link isTaskDefinition} is. Every
 * member is optional, so an empty record passes.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a task update; false otherwise
 *
 * @example
 * ```ts
 * isTaskUpdate({ name: 'Lint sources' }) // true
 * isTaskUpdate({ concurrency: 2 }) // false
 * ```
 */
export function isTaskUpdate(value: unknown): value is TaskUpdate {
	return holds(() => recordOf({ name: isNonEmptyString, description: isString }, true)(value))
}

/**
 * Checks whether a value is a {@link PhaseUpdate} the `phaseUpdateContract` contract admits, with
 * no undeclared member.
 *
 * @remarks
 * A hand guard kept in directional parity with the contract, as {@link isTaskDefinition} is. Every
 * member is optional, so an empty record passes.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a phase update; false otherwise
 *
 * @example
 * ```ts
 * isPhaseUpdate({ concurrency: 4, bail: true }) // true
 * isPhaseUpdate({ concurrency: 0 }) // false
 * ```
 */
export function isPhaseUpdate(value: unknown): value is PhaseUpdate {
	return holds(() =>
		recordOf(
			{
				name: isNonEmptyString,
				description: isString,
				concurrency: whereOf(isSafeInteger, (limit) => limit >= 1),
				bail: isBoolean,
			},
			true,
		)(value),
	)
}

/**
 * Checks whether a value is a well-formed {@link WorkflowEntry} with no undeclared member.
 *
 * @remarks
 * The check holds these facts: each declared member has its declared type; the `id` field equals
 * the `buildEntryId` value of the `run` and `sequence` fields; the `path` field holds at most two
 * non-empty ids; the `execute`, `restore`, `pause`, and `resume` events take the `path: []` value;
 * the `rule` field is absent from a structural edit; the `attempt` field comes only with a task
 * `start` event, and the `result` field, a {@link TaskResult}, only with a task `complete` or
 * `fail` event; the `snapshot` field comes with the `execute` entry alone, as a coherent
 * {@link WorkflowSnapshot} whose `id` field is the run; the `definition` and `index` fields, a
 * non-negative safe integer, come with the `add` entry alone, and the `index` field alone with the
 * `move` entry; the `patch` field, a non-empty record, comes with the `update` entry alone. The
 * `path` length chooses the contract of the `definition` field and the `patch` field: one id
 * targets a phase ({@link isPhaseDefinition} and {@link isPhaseUpdate}), two ids target a task
 * ({@link isTaskDefinition} and {@link isTaskUpdate}), and an `add` or `update` entry at the
 * `path: []` value fails.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a well-formed entry; false otherwise
 *
 * @example
 * ```ts
 * isWorkflowEntry({
 * 	id: 'release:0000000000000009',
 * 	run: 'release',
 * 	sequence: 9,
 * 	event: 'pause',
 * 	owner: 'writer-a',
 * 	timestamp: 1_009,
 * 	path: [],
 * }) // true
 * ```
 */
export function isWorkflowEntry(value: unknown): value is WorkflowEntry {
	return holds(() => {
		if (
			!isRecord(value) ||
			!matchesKeys(value, [
				'id',
				'run',
				'sequence',
				'event',
				'rule',
				'owner',
				'timestamp',
				'path',
				'attempt',
				'result',
				'snapshot',
				'definition',
				'index',
				'patch',
			])
		) {
			return false
		}
		const { id, run, sequence, event, rule, owner, timestamp, path } = value
		const { attempt, result, snapshot, definition, index, patch } = value
		const literal = WORKFLOW_ENTRY_EVENTS.find((candidate) => candidate === event)
		if (
			!isNonEmptyString(run) ||
			!isSequence(sequence) ||
			id !== buildEntryId(run, sequence) ||
			literal === undefined ||
			(rule !== undefined && !isNonEmptyString(rule)) ||
			!isNonEmptyString(owner) ||
			!isFiniteNumber(timestamp) ||
			timestamp < 0 ||
			!isArray(path) ||
			path.length > 2 ||
			!path.every(isNonEmptyString)
		) {
			return false
		}
		const nested = path.length === 2
		const gated =
			event === 'execute' || event === 'restore' || event === 'pause' || event === 'resume'
		const structural = matchesStructural(literal)
		return (
			(!gated || path.length === 0) &&
			(!structural || rule === undefined) &&
			(attempt === undefined || (event === 'start' && nested && isAttempt(attempt))) &&
			(result === undefined ||
				((event === 'complete' || event === 'fail') && nested && isTaskResult(result))) &&
			(event === 'execute'
				? isWorkflowSnapshot(snapshot) && snapshot.id === run
				: snapshot === undefined) &&
			(event === 'add'
				? path.length === 1
					? isPhaseDefinition(definition)
					: nested && isTaskDefinition(definition)
				: definition === undefined) &&
			(event === 'add' || event === 'move'
				? isSafeInteger(index) && index >= 0
				: index === undefined) &&
			(event === 'update'
				? (path.length === 1 ? isPhaseUpdate(patch) : nested && isTaskUpdate(patch)) &&
					isRecord(patch) &&
					Object.keys(patch).length > 0
				: patch === undefined)
		)
	})
}

/**
 * Checks whether a value carries the one member the `createWorkflowStorage` function reads on a
 * database: a function-valued `table` member.
 *
 * @remarks
 * Reads the member through the `Reflect.get` function, so a prototype method satisfies the check. A
 * revoked proxy or a throwing accessor yields the `false` value rather than a throw. The tables the
 * database declares are read when the factory takes each handle.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `table` member is
 * a function; false otherwise
 *
 * @example
 * ```ts
 * isWorkflowDatabase(createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })) // true
 * isWorkflowDatabase({ tables: WORKFLOW_TABLES }) // false
 * ```
 */
export const isWorkflowDatabase: Guard<DatabaseInterface<WorkflowTableMap>> = whereOf<
	object,
	DatabaseInterface<WorkflowTableMap>
>(
	objectOf({ table: isFunction }),
	(_candidate): _candidate is DatabaseInterface<WorkflowTableMap> => true,
)

// === Runner

/**
 * Checks whether a value is a {@link WorkflowRegistry}: a plain record whose every own enumerable
 * string-keyed value is a function.
 *
 * @remarks
 * Reads each value through the `Object.values` function, so a symbol-keyed or non-enumerable member
 * is not read. A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 * An empty record passes.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a plain record whose every own enumerable string-keyed
 * value is a function; false otherwise
 *
 * @example
 * ```ts
 * isWorkflowRegistry({ compile: () => null }) // true
 * isWorkflowRegistry({ compile: 'compile' }) // false
 * ```
 */
export function isWorkflowRegistry(value: unknown): value is WorkflowRegistry {
	return holds(() => isRecord(value) && Object.values(value).every(isFunction))
}

/**
 * Checks whether a value carries the four function-valued members of a bulk-restore store: the
 * `save`, `load`, `remove`, and `clear` methods, the members a journal store and a run queue job
 * store share.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype method satisfies the check.
 * A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function whose `save`, `load`,
 * `remove`, and `clear` members are functions; false otherwise
 *
 * @example
 * ```ts
 * isBulkStore(createInMemoryWorkflowJournalStore()) // true
 * isBulkStore(createInMemoryWorkflowSnapshotStore()) // false
 * ```
 */
export const isBulkStore: Guard<WorkflowJournalStoreInterface | QueueStoreInterface<string>> =
	whereOf<object, WorkflowJournalStoreInterface | QueueStoreInterface<string>>(
		objectOf({ save: isFunction, load: isFunction, remove: isFunction, clear: isFunction }),
		(_candidate): _candidate is WorkflowJournalStoreInterface | QueueStoreInterface<string> => true,
	)

/**
 * Checks whether a value carries the three stores of a {@link WorkflowStorage}: a `journal` member
 * and a `jobs` member the {@link isBulkStore} guard admits, and a `snapshots` member the
 * {@link isSnapshotStore} guard admits.
 *
 * @remarks
 * Reads each member through the `Reflect.get` function, so a prototype method satisfies the check.
 * A revoked proxy or a throwing accessor yields the `false` value rather than a throw.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-array object or function carrying the three
 * stores; false otherwise
 *
 * @example
 * ```ts
 * isWorkflowStorage(createInMemoryWorkflowStorage()) // true
 * isWorkflowStorage({ journal: {} }) // false
 * ```
 */
export const isWorkflowStorage: Guard<WorkflowStorage> = whereOf<object, WorkflowStorage>(
	objectOf({ journal: isBulkStore, snapshots: isSnapshotStore, jobs: isBulkStore }),
	(_candidate): _candidate is WorkflowStorage => true,
)

/**
 * Checks whether a value can be the initial `on` hooks bag of an emitter over the `TMap` event map.
 *
 * @remarks
 * A hook carries no checkable signature beyond callability, and the emitter checks each hook it
 * binds, so the check stops at the `isObject` guard of the `@orkestrel/contract` package (a
 * non-null object, an array included and a function excluded); the type argument names the event
 * map the caller binds the hooks to.
 *
 * @typeParam TMap - The event map the hooks serve
 * @param value - The value to check
 * @returns True if the `value` parameter is a non-null object; false otherwise
 *
 * @example
 * ```ts
 * isEmitterHooks<WorkflowEventMap>({ stop: () => undefined }) // true
 * isEmitterHooks<WorkflowEventMap>('stop') // false
 * ```
 */
export function isEmitterHooks<TMap extends EventMap>(value: unknown): value is EmitterHooks<TMap> {
	return isObject(value)
}

/**
 * Checks whether a value can be the listener-error handler of an emitter.
 *
 * @remarks
 * A handler carries no checkable signature beyond callability, so the check stops at a function.
 *
 * @param value - The value to check
 * @returns True if the `value` parameter is a function; false otherwise
 *
 * @example
 * ```ts
 * isEmitterErrorHandler((error: unknown, event: string) => undefined) // true
 * isEmitterErrorHandler({}) // false
 * ```
 */
export function isEmitterErrorHandler(value: unknown): value is EmitterErrorHandler {
	return isFunction(value)
}
