import type { AbortInterface } from '@orkestrel/abort'
import type { BudgetInterface, TokenUsage } from '@orkestrel/budget'
import type {
	JSONRecord,
	JSONValue,
	NumberShape,
	RawShape,
	Result,
	StringShape,
} from '@orkestrel/contract'
import type { DatabaseInterface } from '@orkestrel/database'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { PoolOptions } from '@orkestrel/pool'
import type { QueueStoreInterface } from '@orkestrel/queue'
import type { LogicalDefinition, ReasonInterface } from '@orkestrel/reason'
import type { WorkflowError } from './errors.js'

// === Definition family

/**
 * Represents the serializable definition of one task: its identity, an optional reference to
 * the behavior it runs, and its optional per-task `retries` and `timeout` overrides.
 *
 * @remarks
 * Pure JSON data that a user interface (UI) or a large language model (LLM) authors and the
 * definition contract admits. The `id` field is the positional identity within its phase; the
 * `name` field is the human label; the `description` field is optional prose. The `behavior` field
 * is a registry key that {@link WorkflowRunnerInterface} resolves against
 * {@link WorkflowRunnerOptions.functions} at dispatch. An omitted `behavior` field is the
 * deliberate no-op form and completes with the JSON `null` value; an unresolved present name keeps
 * the tree inspectable and refuses admission.
 */
export interface TaskDefinition {
	readonly id: string
	readonly name: string
	readonly description?: string
	readonly behavior?: string
	/**
	 * Sets the extra attempts after the first on failure, a non-negative safe integer.
	 *
	 * @remarks
	 * The workflow owns every attempt: the `ATTEMPT_SETTLEMENTS` constant decides a retry from it,
	 * and the substrate queue never retries. Default: no extra attempts. Persisted in a
	 * {@link TaskSnapshot}.
	 */
	readonly retries?: number
	/**
	 * Sets the per-attempt deadline in milliseconds, an integer from the `1` value through the
	 * `MAX_TIMEOUT_MS` constant.
	 *
	 * @remarks
	 * The `MAX_TIMEOUT_MS` constant is the `@orkestrel/timeout` constant, and every millisecond bound
	 * in this contract shares it. The workflow arms the deadline with the `@orkestrel/timeout`
	 * package; the substrate queue runs each attempt with no deadline of its own. Default: no
	 * deadline. Persisted in a {@link TaskSnapshot}.
	 */
	readonly timeout?: number
}

/**
 * Represents the serializable definition of one phase: its identity, its ordered tasks, an
 * optional resource throttle, and an optional `bail` override of the workflow policy.
 *
 * @remarks
 * Pure JSON data. The `tasks` field entries run concurrently. The `concurrency` field caps the
 * tasks in flight at once (a positive safe integer); default: unbounded. The `bail` field overrides
 * the workflow failure policy for this phase (`phase.bail ?? workflow.bail` expression).
 */
export interface PhaseDefinition {
	readonly id: string
	readonly name: string
	readonly description?: string
	readonly tasks: readonly TaskDefinition[]
	/** Caps the tasks in flight at once, a positive safe integer. Default: unbounded. */
	readonly concurrency?: number
	/** Sets the phase failure policy. Default: the workflow `bail` field. */
	readonly bail?: boolean
}

/**
 * Represents the serializable definition of a whole workflow: its identity, its ordered
 * phases, and the `bail` failure policy.
 *
 * @remarks
 * Pure JSON data: the root a UI or an LLM authors. The `phases` field entries run in order. The
 * `bail` field is the failure policy: the `false` value records a failed task as data and still
 * completes the workflow; the `true` value propagates the `failed` status from the first failed
 * task to the whole workflow. Default: the `false` value.
 */
export interface WorkflowDefinition {
	readonly id: string
	readonly name: string
	readonly description?: string
	readonly phases: readonly PhaseDefinition[]
	/**
	 * Sets the failure policy: the `false` value records a failed task and completes the workflow;
	 * the `true` value stops on the first failure.
	 */
	readonly bail?: boolean
}

// === Context chain

/**
 * Represents the ambient context of a workflow: the identity every level inherits.
 *
 * @remarks
 * The root of the context chain: {@link PhaseContext} and {@link TaskContext} both extend it.
 */
export interface WorkflowContext {
	readonly id: string
	readonly name: string
	readonly description?: string
}

/**
 * Represents the ambient context of a phase: its own identity plus the context of the
 * workflow it belongs to.
 */
export interface PhaseContext extends WorkflowContext {
	readonly workflow: WorkflowContext
}

/**
 * Represents the ambient context of a task: its own identity plus the context of the phase
 * (and, through it, the workflow) it belongs to.
 */
export interface TaskContext extends WorkflowContext {
	readonly phase: PhaseContext
}

/** Represents the minimal data to create a workflow context, a partial {@link WorkflowContext}. */
export type WorkflowInput = Partial<WorkflowContext>

/** Represents the minimal data to create a phase context, a partial {@link PhaseContext}. */
export type PhaseInput = Partial<PhaseContext>

/**
 * Represents the minimal data to create a task context: a partial {@link TaskContext} plus the
 * open `metadata` bag the task stores and snapshots without interpreting it.
 */
export interface TaskInput extends Partial<TaskContext> {
	/** Holds an open consumer bag, stored and snapshotted and never interpreted by the workflow. */
	readonly metadata?: JSONRecord
}

// === Activity

/**
 * Represents one identified span a running task reports active, with the moment the span
 * began: the shape {@link TaskActivityOperation} and {@link TaskConstraint} share.
 *
 * @remarks
 * The `id` field is unique within one complete activity report, the `name` field is the
 * human-readable label, and the `started` field is a finite non-negative reporter timestamp.
 */
export interface TaskSpan {
	readonly id: string
	readonly name: string
	readonly started: number
}

/** Represents one operation reported active when a running task's complete frame was accepted. */
export interface TaskActivityOperation extends TaskSpan {}

/**
 * Represents the aggregate progress a running task reported most recently.
 *
 * @remarks
 * The `progress` field and an optional `total` field are finite non-negative numbers; when the
 * `total` field is present it is at least the `progress` field. The `message` field is optional
 * observer-facing text.
 */
export interface TaskProgress {
	readonly progress: number
	readonly total?: number
	readonly message?: string
}

/** Represents one constraint reported active when a running task's complete frame was accepted. */
export interface TaskConstraint extends TaskSpan {}

/**
 * Represents one complete replacement of a running task's observable activity.
 *
 * @remarks
 * Default: an omitted collection is empty. The `note` field describes the frame while the
 * `progress.message` field describes the progress value. An omitted `progress` field clears the
 * previous aggregate progress.
 */
export interface TaskActivityInput {
	readonly note?: string
	readonly progress?: TaskProgress
	readonly operations?: readonly TaskActivityOperation[]
	readonly constraints?: readonly TaskConstraint[]
}

/** Represents the bounded, JSON-serializable activity a task reporter committed most recently. */
export interface TaskActivity {
	readonly note?: string
	readonly progress?: TaskProgress
	readonly operations: readonly TaskActivityOperation[]
	readonly constraints: readonly TaskConstraint[]
	readonly updated: number
}

// === Patches

/**
 * Represents a declarative partial update to a pending {@link TaskInterface}.
 *
 * @remarks
 * Mirrors the identity fields of {@link TaskDefinition}; never the `behavior`, `retries`,
 * `timeout`, or `id` field. Every field is optional; an omitted field is left unchanged.
 *
 * @example
 * ```ts
 * const result = phase.update('compile', { name: 'Compile sources' })
 * ```
 */
export interface TaskUpdate {
	readonly name?: string
	readonly description?: string
}

/**
 * Represents a declarative partial update to a pending {@link PhaseInterface}.
 *
 * @remarks
 * Mirrors the identity, throttle, and policy fields of {@link PhaseDefinition}; never the `id` or
 * `tasks` field. Every field is optional; an omitted field is left unchanged.
 *
 * @example
 * ```ts
 * const result = workflow.update('build', { concurrency: 4, bail: true })
 * ```
 */
export interface PhaseUpdate {
	readonly name?: string
	readonly description?: string
	readonly concurrency?: number
	readonly bail?: boolean
}

// === Error codes

/**
 * Names the machine-readable code of a {@link WorkflowError}.
 *
 * @remarks
 * - `TRANSITION` code: the `TASK_TRANSITIONS` constant refused an event, or the `RUN_ADMISSIONS`
 *   constant refused a tree that is running, terminal, destroyed, or carries an unresolved
 *   behavior.
 * - `RESTORE` code: a stored snapshot or journal entry failed admission, or replay met an entry the
 *   transition table refuses.
 * - `MUTATION` code: a gated structural or patch edit was refused.
 * - `SCHEDULE` code: work that cannot be scheduled: a refused definition, a tree with no task, a
 *   malformed factory option, a bound, a `concurrency` field, or a silence window out of range, a
 *   queue option the queue refuses, or a pool option, `create` hook, or `cleanup` hook that fails.
 * - `INVARIANT` code: an internal invariant did not hold, including a table that fails to settle
 *   when {@link LifecycleInterface} is constructed, or a store method received an argument outside
 *   its declared type.
 * - `CLAIM` code: a journal entry's id was already stored, so another writer holds the run, or a
 *   settled run of the same workflow id still holds its rows.
 * - `STORAGE` code: a store read or write failed for a reason other than a lost claim; the `cause`
 *   option holds the original error, so no database or queue error crosses the package boundary
 *   unwrapped.
 */
export type WorkflowErrorCode =
	| 'TRANSITION'
	| 'RESTORE'
	| 'MUTATION'
	| 'SCHEDULE'
	| 'INVARIANT'
	| 'CLAIM'
	| 'STORAGE'

/**
 * Declares the options a {@link WorkflowError} takes after its message.
 *
 * @remarks
 * The `code` option is the {@link WorkflowErrorCode} a `catch` clause branches on; the `context`
 * option names the node or the parameter at fault, and a refusal carrying several faults lists them
 * under the `faults` field.
 */
export interface WorkflowErrorOptions {
	readonly code: WorkflowErrorCode
	/**
	 * Holds the foreign error the runtime wraps, which `error.cause` option then returns unchanged.
	 */
	readonly cause?: unknown
	readonly context?: Readonly<Record<string, unknown>>
}

// === Lifecycle vocabulary

/**
 * Names the lifecycle vocabulary every level draws from: the `pending` status before it runs, the
 * `running` status while in flight, then one of the terminal states `completed`, `failed`,
 * `skipped`, or `stopped` status.
 *
 * @remarks
 * The `skipped` status means deliberately not run and the `stopped` status means ended early. Only
 * `completed` and `failed` box an outcome in a {@link TaskResult}.
 */
export type LifecycleStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'stopped'

/**
 * Names the events a task takes through the `TASK_TRANSITIONS` constant: the `start` event launches
 * an attempt, the `complete` and `fail` events settle a running task, the `skip` and `stop` events
 * end it without an outcome.
 */
export type LifecycleEvent = 'start' | 'complete' | 'fail' | 'skip' | 'stop'

/**
 * Represents one phase's contribution to the workflow presence fold: its
 * {@link LifecycleStatus} paired with the effective `bail` policy it runs under.
 *
 * @remarks
 * A `failed` phase sets {@link WorkflowPresence.halted} only when its `bail` field is the `true`
 * value; a `failed` phase whose `bail` field is the `false` value counts toward
 * {@link WorkflowPresence.completed}.
 */
export interface PhaseDerivation {
	/** Holds the phase's effective lifecycle status. */
	readonly status: LifecycleStatus
	readonly bail: boolean
}

// === Logic

/**
 * Represents the subject the `TASK_TRANSITIONS` constant reads: the task's current status, the
 * requested event, and whether an attempt remains.
 *
 * @remarks
 * The `retryable` field is the `attempts < retries + 1` expression, computed before the subject is
 * built.
 */
export interface TransitionSubject {
	readonly from: LifecycleStatus
	readonly event: LifecycleEvent
	readonly retryable: boolean
}

/**
 * Represents the answer of the `TASK_TRANSITIONS` constant for one {@link TransitionSubject}.
 *
 * @remarks
 * The `accepted` field is the `false` value for a refused event, whose `to` field equals the
 * subject's `from` field. The `rule` field is the id of the rule that matched, which resolves
 * against {@link LifecycleInterface.definitions}.
 */
export interface TransitionResult {
	readonly accepted: boolean
	readonly to: LifecycleStatus
	readonly rule: string
}

/**
 * Represents which statuses a phase's tasks hold, the subject the `STATUS_DERIVATIONS` constant
 * reads for a phase.
 *
 * @remarks
 * Each flag says whether at least one task holds that state, never how many do: the `started` field
 * (a task left `pending` status), the `open` field (a task is not terminal), the `failed`,
 * `stopped`, and `completed` statuses.
 */
export interface PhasePresence {
	readonly level: 'phase'
	readonly started: boolean
	readonly open: boolean
	readonly failed: boolean
	readonly stopped: boolean
	readonly completed: boolean
}

/**
 * Represents which statuses a workflow's phases hold, the subject the `STATUS_DERIVATIONS` constant
 * reads for a workflow.
 *
 * @remarks
 * Each flag says whether at least one phase holds that state: the `halted` field (a phase `failed`
 * status under the `bail: true` value), the `started`, `open`, `stopped`, and `completed` fields (a
 * phase `completed`, or `failed` status under the `bail: false` value). A forced override wins over
 * the derived status and is never part of the subject.
 */
export interface WorkflowPresence {
	readonly level: 'workflow'
	readonly halted: boolean
	readonly started: boolean
	readonly open: boolean
	readonly stopped: boolean
	readonly completed: boolean
}

/** Represents the answer of the `STATUS_DERIVATIONS` constant for one presence subject. */
export interface DerivationResult {
	readonly status: LifecycleStatus
	readonly rule: string
}

/** Names whether a tree can enter a run, the `tree` axis of the `RUN_ADMISSIONS` constant. */
export type RunReadiness = 'ready' | 'empty' | 'unresolved' | 'running' | 'terminal' | 'destroyed'

/**
 * Names the outcome of the opening journal claim: the `claimed` outcome (this writer stored the
 * entry), the `lost` outcome (another writer holds the id), or the `unknown` outcome (the write
 * stayed unknown after a read).
 */
export type RunClaim = 'claimed' | 'lost' | 'unknown'

/**
 * Represents the subject the `RUN_ADMISSIONS` constant reads before a run dispatches its first
 * task.
 *
 * @remarks
 * The `valid` field reports whether the run `timeout` field and every bound of a node that can
 * still run are in range; the `aborted` field reports whether a run bound fired before dispatch.
 */
export interface AdmissionSubject {
	readonly tree: RunReadiness
	readonly valid: boolean
	readonly claim: RunClaim
	readonly aborted: boolean
}

/**
 * Represents the answer of the `RUN_ADMISSIONS` constant for one {@link AdmissionSubject}.
 *
 * @remarks
 * A refused run carries the `code` field the runner rejects with. An admitted run with the
 * `stopped` field set settles with the `stopped` status before any dispatch.
 */
export interface AdmissionResult {
	readonly admitted: boolean
	readonly stopped: boolean
	readonly code?: WorkflowErrorCode
	readonly rule: string
}

/**
 * Represents the subject the `ATTEMPT_SETTLEMENTS` constant reads when one attempt ends.
 *
 * @remarks
 * The `aborted` field reports a genuine abort (a run bound, a task `stop` or `skip` event, or a
 * sibling failure under the `bail` field); the `expired` field reports the attempt deadline; the
 * `rejected` field reports that the handler threw or rejected; the `retryable` field is the
 * `attempts < retries + 1` expression. The runner reads each flag from its own handles, never from
 * the identity of a thrown error.
 */
export interface SettlementSubject {
	readonly aborted: boolean
	readonly expired: boolean
	readonly rejected: boolean
	readonly retryable: boolean
}

/**
 * Represents the answer of the `ATTEMPT_SETTLEMENTS` constant: the event the task takes next, with
 * the failure origin a `fail` event records.
 */
export interface SettlementResult {
	readonly event: LifecycleEvent
	readonly origin?: TaskFailureOrigin
	readonly rule: string
}

/**
 * Declares the stateless evaluator every workflow decision goes through: it settles the four
 * tables at construction and answers each question by lookup.
 *
 * @remarks
 * Construction evaluates the `TASK_TRANSITIONS`, `STATUS_DERIVATIONS`, `RUN_ADMISSIONS`, and
 * `ATTEMPT_SETTLEMENTS` constants over each table's finite reachable domain through a logical
 * reasoner, and fails closed: a result with the `success` field false, a refusal, or a subject with
 * other than one `met` rule throws an `INVARIANT` {@link WorkflowError} carrying the refusals. Each
 * method is total over its subject domain and synchronous.
 *
 * @example
 * ```ts
 * const lifecycle = createLifecycle()
 * lifecycle.transition({ from: 'pending', event: 'start', retryable: true }).to // 'running'
 * ```
 */
export interface LifecycleInterface {
	/** Lists the settled tables as authored `LogicalDefinition` data, for narration and audit. */
	readonly definitions: readonly LogicalDefinition[]
	/**
	 * Answers whether a task takes an event, and the status it moves to.
	 *
	 * @param subject - The task's status, the event, and its attempt budget
	 * @returns The settled {@link TransitionResult}
	 */
	transition(subject: TransitionSubject): TransitionResult
	/**
	 * Derives a phase or workflow status from which statuses its children hold.
	 *
	 * @param presence - The presence subject of a phase or a workflow
	 * @returns The settled {@link DerivationResult}
	 */
	derive(presence: PhasePresence | WorkflowPresence): DerivationResult
	/**
	 * Decides whether a run enters, and whether it stops before dispatch.
	 *
	 * @param subject - The tree readiness, bounds, opening claim, and pre-dispatch abort
	 * @returns The settled {@link AdmissionResult}
	 */
	admit(subject: AdmissionSubject): AdmissionResult
	/**
	 * Decides which event an ended attempt applies among abort, expiry, a thrown error, and a retry.
	 *
	 * @param subject - What ended the attempt and whether an attempt remains
	 * @returns The settled {@link SettlementResult}
	 */
	settle(subject: SettlementSubject): SettlementResult
}

/**
 * Declares the options for the `createLifecycle` function.
 *
 * @remarks
 * The `reason` option is a borrowed engine with a logical reasoner registered. Default:
 * construction builds and destroys its own
 * `createReason({ reasoners: [createLogicalReasoner()], bail: false })` call.
 */
export interface LifecycleOptions {
	readonly reason?: ReasonInterface
}

// === Task result

/**
 * Names where a task failure arose.
 *
 * @remarks
 * - `handler` origin: the task's {@link WorkflowFunction} threw or rejected, or its `behavior`
 *   field had no registered handler.
 * - `timeout` origin: the per-attempt deadline expired on the final attempt.
 * - `recovery` origin: the `restore` method found the task `running` status with no attempt left,
 *   outside a forced `skipped` or `stopped` phase or workflow, whose sweep ends the task `stopped`
 *   status instead.
 */
export type TaskFailureOrigin = 'handler' | 'timeout' | 'recovery'

/** Represents a normalized JSON-safe task failure persisted without a stack or cause. */
export interface TaskFailure {
	readonly origin: TaskFailureOrigin
	readonly message: string
}

/**
 * Represents the structured outcome of a task: its full lineage, its terminal status, the
 * moment it settled, and its boxed outcome.
 *
 * @remarks
 * The `result` field is present exactly when the `status` field holds the `completed` status (a
 * `Success` result) or the `failed` status (a `Failure` result). The `timestamp` field is when the
 * result was created, in milliseconds since the epoch.
 */
export interface TaskResult {
	readonly task: TaskContext
	readonly phase: PhaseContext
	readonly workflow: WorkflowContext
	/** Holds the task's lifecycle status when the result was recorded. */
	readonly status: LifecycleStatus
	/**
	 * Holds the boxed outcome: present for the `completed` and `failed` statuses, absent otherwise.
	 */
	readonly result?: Result<JSONValue, TaskFailure>
	readonly timestamp: number
}

// === Snapshots

/**
 * Represents a JSON-serializable snapshot of one task's state.
 *
 * @remarks
 * The `result` field is present after the task settled with an outcome. The `metadata` field is the
 * open consumer bag. The `behavior`, `retries`, and `timeout` fields are the declarative settings
 * the task carries.
 */
export interface TaskSnapshot {
	readonly id: string
	readonly name: string
	readonly description?: string
	/** Holds the task's persisted lifecycle status. */
	readonly status: LifecycleStatus
	readonly result?: TaskResult
	readonly metadata: JSONRecord
	/** Counts the launches already consumed; zero while fresh and never reset by recovery. */
	readonly attempts: number
	/** Names the behavior registry key. */
	readonly behavior?: string
	/** Records the extra attempts after the first on failure. */
	readonly retries?: number
	/** Records the per-attempt deadline (`1..MAX_TIMEOUT_MS` range). Default: none. */
	readonly timeout?: number
	/** Holds the task's activity: pending omits it; running, completed, and failed require it. */
	readonly activity?: TaskActivity
}

/**
 * Represents a JSON-serializable snapshot of one phase's state.
 *
 * @remarks
 * The `status` field is the effective status. The `override` field is the forced status a
 * whole-phase `skip` or `stop` event left, present only while one is in force. The `bail` and
 * `concurrency` fields are the effective policy and throttle the phase runs under.
 */
export interface PhaseSnapshot {
	readonly id: string
	readonly name: string
	readonly description?: string
	/** Holds the phase's effective lifecycle status. */
	readonly status: LifecycleStatus
	/**
	 * Records the forced status of a whole-phase `skip` or `stop` event; present only while in force.
	 */
	readonly override?: LifecycleStatus
	/** Records the effective failure policy this phase runs under. */
	readonly bail: boolean
	/** Caps the tasks in flight at once. Default: unbounded. */
	readonly concurrency?: number
	readonly tasks: readonly TaskSnapshot[]
}

/**
 * Represents a JSON-serializable snapshot of a whole workflow at one journal sequence.
 *
 * @remarks
 * The snapshot is a cache of the journal fold: the `sequence` field names the last
 * {@link WorkflowEntry} it folds, so recovery replays only the entries after it, and a stale
 * snapshot costs replay time, never correctness. The `override` field records a whole-workflow
 * `skip` or `stop` event, or the vacuous `completed` status of a task-free tree. The `paused` field
 * records the workflow dispatch gate the `pause` and `resume` entries fold, so a recovered run
 * restores paused. The `created` and `updated` fields are milliseconds since the epoch.
 */
export interface WorkflowSnapshot {
	readonly id: string
	readonly name: string
	readonly description?: string
	/** Holds the workflow's effective lifecycle status. */
	readonly status: LifecycleStatus
	/**
	 * Records a whole-workflow `skip` or `stop` event, or the vacuous `completed` status; omitted
	 * when derived.
	 */
	readonly override?: LifecycleStatus
	/** Records the failure policy the workflow runs under. */
	readonly bail: boolean
	/** Records whether the workflow dispatch gate is closed. */
	readonly paused: boolean
	readonly phases: readonly PhaseSnapshot[]
	/** Names the last journal sequence this snapshot folds; the `0` value for the opening entry. */
	readonly sequence: number
	readonly created: number
	readonly updated: number
}

// === Journal and stores

/**
 * Names what one journal entry records.
 *
 * @remarks
 * The `execute` event claims the run and carries its initial snapshot; a {@link LifecycleEvent}
 * records a
 * task transition or a forced phase or workflow status; the `add`, `remove`, `move`, and `update`
 * events record a structural edit; the `pause` and `resume` events record the workflow dispatch
 * gate and take the `path: []` value only, because phase and task gates are never journaled;
 * the `restore` event claims the run again when {@link WorkflowRunnerInterface.restore} restores
 * it.
 */
export type WorkflowEntryEvent =
	| 'execute'
	| LifecycleEvent
	| 'add'
	| 'remove'
	| 'move'
	| 'update'
	| 'pause'
	| 'resume'
	| 'restore'

/**
 * Represents one append-only journal entry: the record of truth for a run.
 *
 * @remarks
 * - The `id` field is the `run` field, a colon, and the `sequence` field zero-padded to a fixed
 *   width, the one-column primary key whose insert-only write is the ownership claim.
 * - The `run` field is the workflow id: the run id is the workflow id.
 * - The `rule` field is the id of the table rule that accepted the event, absent for a structural
 *   edit, a gate, an opening or recovery claim, and a `stop` or `skip` status a caller forced.
 * - The `owner` field is the writer's token. A writer that saw an unknown outcome reads the entry
 *   at its sequence as its own write only under its token and its own `timestamp` field, so a
 *   token must name one live writer at a time. Two writers on one token and one clock stamp can
 *   read a refused write as stored, and so can a restart under one fixed token and one fixed
 *   clock stamp, which reads an earlier settled run's entry as its own.
 * - The `timestamp` field is when the entry was created, in milliseconds since the epoch.
 * - The `path` field holds the ids from the workflow down to the node the event targets: empty for
 *   the workflow, one id for a phase, two for a task. A `pause` or `resume` entry takes the
 *   `path: []` value only; phase and task gates are never journaled.
 * - The `attempt` field comes with a task `start` event; the `result` field with a task `complete`
 *   or `fail` event; the `snapshot` field with the `execute` event; the `definition` and `index`
 *   fields with the `add` event; the `index` field with the `move` event; the `patch` field with
 *   the `update` event.
 */
export interface WorkflowEntry {
	readonly id: string
	readonly run: string
	readonly sequence: number
	readonly event: WorkflowEntryEvent
	readonly rule?: string
	readonly owner: string
	readonly timestamp: number
	readonly path: readonly string[]
	readonly attempt?: number
	readonly result?: TaskResult
	readonly snapshot?: WorkflowSnapshot
	readonly definition?: PhaseDefinition | TaskDefinition
	readonly index?: number
	readonly patch?: PhaseUpdate | TaskUpdate
}

/**
 * Represents the part of a {@link WorkflowEntry} a caller supplies; the persistence coordinator
 * fills `id`, `run`, `sequence`, `owner`, and `timestamp` fields.
 */
export type WorkflowEntryInput = Omit<
	WorkflowEntry,
	'id' | 'run' | 'sequence' | 'owner' | 'timestamp'
>

/**
 * Represents one row of the journal table: the key columns beside the whole {@link WorkflowEntry}
 * held as one opaque JSON column, read back as the `unknown` type and admitted on load.
 */
export interface WorkflowEntryRow {
	readonly id: string
	readonly run: string
	readonly sequence: number
	/** Holds the whole entry as one opaque JSON value, admitted through its contract on load. */
	readonly entry: unknown
}

/**
 * Represents one row of the snapshot table: a workflow `id` field plus its {@link WorkflowSnapshot}
 * held as one opaque JSON column, read back as the `unknown` type and admitted on the `get` method.
 */
export interface WorkflowSnapshotRow {
	readonly id: string
	/**
	 * Holds the whole snapshot as one opaque JSON value, admitted through its contract on the `get`
	 * method.
	 */
	readonly snapshot: unknown
}

/**
 * Declares the point-access cache of {@link WorkflowSnapshot} values keyed by workflow id.
 *
 * @remarks
 * Every primitive is async. The snapshot carries its own id, so the `set` method takes no separate
 * key. A stored value that fails admission, or whose own id differs from the requested key, rejects
 * with a `RESTORE` {@link WorkflowError}, so a corrupt row stays distinct from an absent one.
 *
 * The run id is the workflow id, so one row caches one run. A settled run's snapshot row stays as
 * history beside its journal rows; a caller reuses the id only after the `journal.remove(id)` and
 * `snapshots.delete(id)` calls.
 */
export interface WorkflowSnapshotStoreInterface {
	/**
	 * Resolves the stored snapshot for the `id` parameter, or the `undefined` value when none is
	 * stored.
	 *
	 * @param id - The workflow id to resolve
	 * @returns The admitted snapshot, or the `undefined` value when absent
	 */
	get(id: string): Promise<WorkflowSnapshot | undefined>
	/**
	 * Inserts or replaces a snapshot under its own `id` field.
	 *
	 * @param snapshot - The snapshot to store
	 */
	set(snapshot: WorkflowSnapshot): Promise<void>
	/**
	 * Drops a snapshot by id; an absent id is a no-op.
	 *
	 * @param id - The workflow id to drop
	 */
	delete(id: string): Promise<void>
}

/**
 * Declares the bulk-restore journal of {@link WorkflowEntry} values: insert-only writes, ordered
 * reads per run, and removal by run.
 *
 * @remarks
 * The run id is the workflow id. Every stored entry passes admission on the `load` method, and a
 * corrupt entry rejects with the `RESTORE` code.
 */
export interface WorkflowJournalStoreInterface {
	/**
	 * Inserts one entry under its own `id` field, never replacing a stored entry.
	 *
	 * @remarks
	 * A stored id rejects with a `CLAIM` {@link WorkflowError}: another writer holds the run, or a
	 * settled run of the same workflow id kept its rows as history, so a second `execute` call of a
	 * stored workflow id rejects with the `CLAIM` code. Any other rejection leaves the claim unknown,
	 * and the writer reads the run before it retries.
	 *
	 * @param entry - The entry to append
	 */
	save(entry: WorkflowEntry): Promise<void>
	/**
	 * Lists the entries of one run in ascending the `sequence` field, from the first sequence past
	 * the `after` parameter.
	 *
	 * @param run - The run id to read
	 * @param after - The last sequence already folded. Default: the opening entry
	 * @returns The admitted entries, in sequence order
	 */
	load(run: string, after?: number): Promise<readonly WorkflowEntry[]>
	/**
	 * Drops every entry of one run; an absent run is a no-op.
	 *
	 * @remarks
	 * A settled run's entries stay as history until this call. A caller reuses a workflow id only
	 * after the `journal.remove(id)` and `snapshots.delete(id)` calls.
	 *
	 * @param run - The run id, which is the workflow id, to drop
	 */
	remove(run: string): Promise<void>
	/** Drops every entry of every run. */
	clear(): Promise<void>
}

/**
 * Represents the table schema `WORKFLOW_TABLES` constant declares: the journal `entries` field, the
 * snapshot cache `snapshots` field, and the run queue's pending-work index `jobs` field.
 *
 * @remarks
 * Each column is a `@orkestrel/contract` package shape, so the `DatabaseInterface.table` method
 * types each handle. The
 * `jobs` columns match the `StoredEntry<string>` type from the `@orkestrel/queue` package, whose
 * `input` field is the run id.
 */
export type WorkflowTableMap = {
	readonly entries: {
		readonly id: StringShape
		readonly run: StringShape
		readonly sequence: NumberShape
		readonly entry: RawShape
	}
	readonly snapshots: {
		readonly id: StringShape
		readonly snapshot: RawShape
	}
	readonly jobs: {
		readonly id: StringShape
		readonly input: StringShape
		readonly attempts: NumberShape
	}
}

/**
 * Declares the options for the `createWorkflowStorage` function.
 *
 * @remarks
 * The `database` option is the injected database, created over the `WORKFLOW_TABLES` constant on
 * any driver; the stores own no driver.
 */
export interface WorkflowStorageOptions {
	readonly database: DatabaseInterface<WorkflowTableMap>
}

/**
 * Represents the three stores a durable runner composes, bound to one database by the
 * `createWorkflowStorage` function or assembled from in-memory stores.
 *
 * @remarks
 * The `journal` field is the record of truth; the `snapshots` field is the cache of its fold; the
 * `jobs` field is the run queue's outstanding-only index, saved on admission and removed on settle.
 */
export interface WorkflowStorage {
	readonly journal: WorkflowJournalStoreInterface
	readonly snapshots: WorkflowSnapshotStoreInterface
	readonly jobs: QueueStoreInterface<string>
}

// === Event maps

/**
 * Declares the push observation surface of a {@link WorkflowInterface}.
 *
 * @remarks
 * The `start` event fires when the workflow begins; the `complete` event when it derives the
 * `completed` status; the `fail` event when a phase fails under the `bail` field (carrying the
 * failing {@link TaskResult}); the `pause` and `resume` events when its runtime gate closes and
 * opens; the `skip` and `stop` events when a status is forced; the `add`, `remove`, `move`, and
 * `update` events after an accepted edit; the `destroy` event when
 * {@link WorkflowInterface.destroy} tears the tree down, before the emitters are destroyed.
 */
export type WorkflowEventMap = {
	/** Signals that the workflow began, carrying its `id` field. */
	readonly start: readonly [id: string]
	/** Signals that the workflow derived `completed` status. */
	readonly complete: readonly []
	/** Signals that a phase failed under the `bail` field, carrying the failing task's result. */
	readonly fail: readonly [result: TaskResult]
	/** Signals that the workflow's runtime gate closed. */
	readonly pause: readonly []
	/** Signals that the workflow's runtime gate opened. */
	readonly resume: readonly []
	/** Signals that the workflow was forced to the `skipped` status. */
	readonly skip: readonly []
	/** Signals that the workflow was forced to the `stopped` status. */
	readonly stop: readonly []
	/** Signals that a phase was inserted, carrying the phase and its final index. */
	readonly add: readonly [phase: PhaseInterface, index: number]
	/** Signals that a phase was removed. */
	readonly remove: readonly [phase: PhaseInterface]
	/** Signals that a phase was repositioned, carrying the phase and its final index. */
	readonly move: readonly [phase: PhaseInterface, index: number]
	/** Signals that a phase was patched. */
	readonly update: readonly [phase: PhaseInterface]
	/** Signals that the workflow is being destroyed, so a driving run aborts its work in flight. */
	readonly destroy: readonly []
}

/**
 * Declares the push observation surface of a {@link PhaseInterface}, analogous to
 * {@link WorkflowEventMap} and scoped to one phase.
 */
export type PhaseEventMap = {
	/** Signals that the phase began, carrying its `id` field. */
	readonly start: readonly [id: string]
	/** Signals that the phase derived `completed` status. */
	readonly complete: readonly []
	/**
	 * Signals that the phase derived `failed` status after a task failure, carrying the failing
	 * task's result.
	 */
	readonly fail: readonly [result: TaskResult]
	/** Signals that the phase's runtime gate closed. */
	readonly pause: readonly []
	/** Signals that the phase's runtime gate opened. */
	readonly resume: readonly []
	/** Signals that the phase was forced to the `skipped` status. */
	readonly skip: readonly []
	/** Signals that the phase was forced to the `stopped` status. */
	readonly stop: readonly []
	/** Signals that a task was inserted, carrying the task and its final index. */
	readonly add: readonly [task: TaskInterface, index: number]
	/** Signals that a task was removed. */
	readonly remove: readonly [task: TaskInterface]
	/** Signals that a task was repositioned, carrying the task and its final index. */
	readonly move: readonly [task: TaskInterface, index: number]
	/** Signals that a task was patched. */
	readonly update: readonly [task: TaskInterface]
}

/**
 * Declares the push observation surface of a {@link TaskInterface}.
 *
 * @remarks
 * The `start` event fires for every launched attempt; the `complete` and `fail` events carry the
 * recorded {@link TaskResult}; the `report` and `pulse` events carry the current activity; the
 * `silence` event fires when {@link TaskInterface.lapse} records a silence window that elapsed with
 * no report or pulse.
 */
export type TaskEventMap = {
	/** Signals that an attempt began, carrying the task `id` field. */
	readonly start: readonly [id: string]
	/** Signals that the task completed, carrying its result. */
	readonly complete: readonly [result: TaskResult]
	/** Signals that the task failed, carrying its result. */
	readonly fail: readonly [result: TaskResult]
	/** Signals that the task's runtime gate closed. */
	readonly pause: readonly []
	/** Signals that the task's runtime gate opened. */
	readonly resume: readonly []
	/** Signals that the task was skipped. */
	readonly skip: readonly []
	/** Signals that the task was stopped. */
	readonly stop: readonly []
	/** Signals that a complete activity replacement was committed. */
	readonly report: readonly [activity: TaskActivity]
	/** Signals that the task confirmed liveness without replacing its activity. */
	readonly pulse: readonly [activity: TaskActivity]
	/** Signals that no report or pulse arrived during the effective silence window. */
	readonly silence: readonly []
}

// === Runtime options and mount options

/**
 * Declares the runtime options for one {@link TaskInterface}.
 *
 * @remarks
 * The `on` option wires initial {@link TaskEventMap} listeners; the `metadata` option is the open
 * consumer bag carried into the {@link TaskSnapshot}; the `silence` option overrides the workflow
 * silence window (`1..MAX_TIMEOUT_MS` range), which the runner arms with the `@orkestrel/timeout`
 * package.
 */
export interface TaskOptions {
	readonly on?: EmitterHooks<TaskEventMap>
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	/** Holds an open consumer bag, stored and snapshotted and never interpreted by the workflow. */
	readonly metadata?: JSONRecord
	/** Sets this task's silence window (`1..MAX_TIMEOUT_MS` range) over the workflow default. */
	readonly silence?: number
}

/**
 * Declares the runtime options for one {@link PhaseInterface}.
 *
 * @remarks
 * The `on` option wires initial {@link PhaseEventMap} listeners; the `tasks` option keys per-task
 * {@link TaskOptions} by the task `id` field.
 */
export interface PhaseOptions {
	readonly on?: EmitterHooks<PhaseEventMap>
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	/** Holds the per-task {@link TaskOptions}, keyed by the task's `id` field. */
	readonly tasks?: Readonly<Record<string, TaskOptions>>
}

/**
 * Declares the runtime options for a {@link WorkflowInterface}, the root `createWorkflow` function
 * accepts.
 *
 * @remarks
 * - The `on` option wires initial {@link WorkflowEventMap} listeners; the `error` option handles
 *   listener throws.
 * - The `bail` option overrides the definition's failure policy. Default: the `DEFAULT_BAIL`
 *   constant on a fresh build; a restore reads it from the snapshot.
 * - The `phases` option keys per-phase {@link PhaseOptions} by the phase `id` field.
 * - The `silence` option sets the default silence window (`1..MAX_TIMEOUT_MS` range).
 * - The `lifecycle` option is the shared {@link LifecycleInterface} every node decides through.
 *   Default: one evaluator `createWorkflow` function builds per call, so a caller of repeated
 *   `createWorkflow` calls passes one `createLifecycle` result.
 * - The `now` option is the one clock every node of the tree reads, in milliseconds since the
 *   epoch. It stamps each result `timestamp` field, each activity `updated` field, and each
 *   snapshot `updated` field. Default: the `Date.now` function, applied by the `createWorkflow`
 *   function; pass a fixed function to replay a tree deterministically.
 */
export interface WorkflowOptions {
	readonly on?: EmitterHooks<WorkflowEventMap>
	/** Sets the failure policy the live tree applies. */
	readonly bail?: boolean
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	/** Holds the per-phase {@link PhaseOptions}, keyed by the phase's `id` field. */
	readonly phases?: Readonly<Record<string, PhaseOptions>>
	/** Sets the default silence window (`1..MAX_TIMEOUT_MS` range). */
	readonly silence?: number
	/** Holds the shared evaluator every node of the tree decides through. */
	readonly lifecycle?: LifecycleInterface
	/** Reads the clock every node of the tree stamps its records with. */
	readonly now?: () => number
}

/**
 * Declares the resolved options the `Workflow` constructor takes after its snapshot, the
 * consumer's {@link WorkflowOptions} with the shared evaluator and the clock fixed.
 *
 * @remarks
 * Construction wiring the `createWorkflow` function owns and a consumer never writes: the
 * `new Workflow(snapshot, mount)` expression. The factory applies the defaults (`lifecycle` option:
 * a built evaluator, the `now` option: the `Date.now` function) so the class reads no host global
 * and builds no evaluator of its own.
 */
export interface WorkflowMountOptions extends WorkflowOptions {
	/** Holds the tree's shared evaluator. */
	readonly lifecycle: LifecycleInterface
	/** Holds the tree's one clock. */
	readonly now: () => number
}

/**
 * Declares the mount options a live {@link PhaseInterface} takes after its {@link PhaseSnapshot},
 * binding the phase to the tree it joins.
 *
 * @remarks
 * Construction wiring a {@link WorkflowInterface} owns and a consumer never writes: the
 * `new Phase(snapshot, mount)` expression. The `escalate` option is the upward step of the cascade;
 * the `options` option is the consumer's {@link PhaseOptions}, read once; the `bail` option
 * overrides the snapshot's per-phase `bail` field; the `silence` option is the workflow default
 * window handed to
 * each task; the `lifecycle` option is the tree's shared evaluator; the `now` option is the tree's
 * one clock. Construction resolves the bag through the `resolveOptionFields` function. The `Phase`
 * constructor rejects an invalid bag or field with a `SCHEDULE` {@link WorkflowError} and two tasks
 * that share one id with a `MUTATION` {@link WorkflowError}.
 */
export interface PhaseMountOptions {
	/** Holds the live parent {@link WorkflowInterface}. */
	readonly workflow: WorkflowInterface
	/** Holds the cascade step the phase calls after it re-derives. */
	readonly escalate: () => void
	/** Holds the consumer's {@link PhaseOptions} for this phase, read once. */
	readonly options?: PhaseOptions
	/** Overrides the snapshot's persisted per-phase `bail` field. */
	readonly bail?: boolean
	/** Sets the workflow default silence window handed to each task. */
	readonly silence?: number
	/** Holds the tree's shared evaluator. */
	readonly lifecycle: LifecycleInterface
	/** Holds the tree's one clock. */
	readonly now: () => number
}

/**
 * Declares the mount options a live {@link TaskInterface} takes after its {@link TaskSnapshot},
 * binding the task to the phase it joins.
 *
 * @remarks
 * The `new Task(snapshot, mount)` expression: the snapshot carries the task's identity and its
 * whole restore state. The `escalate` option is the upward step of the cascade; the `options`
 * option is the consumer's {@link TaskOptions}, read once, whose `metadata` field wins over the
 * snapshot's; the `silence` option is the workflow default window; the `lifecycle` option is the
 * tree's shared evaluator; the `now` option is the tree's one clock. Construction resolves the bag
 * through the `resolveOptionFields` function. The `Task` constructor rejects an invalid bag or
 * field with a `SCHEDULE` {@link WorkflowError}, effective metadata that cannot be read or cloned
 * with a `RESTORE` {@link WorkflowError}, and a malformed `snapshot.activity` field with a
 * `MUTATION` {@link WorkflowError}.
 */
export interface TaskMountOptions {
	/**
	 * Holds the live parent {@link PhaseInterface}, whose `context` and `workflow` fields carry
	 * lineage.
	 */
	readonly phase: PhaseInterface
	/** Holds the cascade step the task calls after its own event. */
	readonly escalate: () => void
	/** Holds the consumer's {@link TaskOptions} for this task, read once. */
	readonly options?: TaskOptions
	/** Sets the workflow default silence window that the `options.silence` field overrides. */
	readonly silence?: number
	/** Holds the tree's shared evaluator. */
	readonly lifecycle: LifecycleInterface
	/** Holds the tree's one clock. */
	readonly now: () => number
}

// === Entity interfaces

/**
 * Declares the live leaf state machine for one {@link TaskDefinition}: an observable task whose
 * {@link LifecycleStatus} advances only through the `TASK_TRANSITIONS` constant.
 *
 * @remarks
 * - **State machine.** Each transition asks {@link LifecycleInterface.transition}; a refused event
 *   throws a `TRANSITION` {@link WorkflowError} and leaves the status unchanged.
 * - **Runtime state.** The `paused` and `silent` fields are runtime-only and never persisted. The
 *   task holds no signal, timer, or handler: the runner owns the attempt signal, the deadline, the
 *   silence timer, and the resolved handler, and drives this entity through its methods.
 * - **Observable.** The owned `emitter` field fires after each state change.
 */
export interface TaskInterface {
	readonly emitter: EmitterInterface<TaskEventMap>
	readonly id: string
	readonly name: string
	/** Holds this task's prose, or the `undefined` value when none was declared. */
	readonly description: string | undefined
	readonly context: TaskContext
	readonly phase: PhaseInterface
	readonly workflow: WorkflowInterface
	/** Holds this task's lifecycle status, set by its own transitions. */
	readonly status: LifecycleStatus
	/** Counts the launches already consumed; zero while fresh and one-based after launch. */
	readonly attempts: number
	/** Holds the recorded outcome after the task settled with one, else the `undefined` value. */
	readonly result: TaskResult | undefined
	/** Names the behavior registry key, or the `undefined` value for the no-op form. */
	readonly behavior: string | undefined
	/** Holds the extra attempts after the first on failure; the `undefined` value means none. */
	readonly retries: number | undefined
	/** Holds the per-attempt deadline in milliseconds; the `undefined` value means no deadline. */
	readonly timeout: number | undefined
	/** Holds the activity the reporter committed most recently, absent while pending. */
	readonly activity: TaskActivity | undefined
	/** Holds the effective silence window, or the `undefined` value when neither level sets one. */
	readonly silence: number | undefined
	/** Reports whether the current silence window elapsed with no report or pulse. */
	readonly silent: boolean
	/** Reports whether this task's cooperative gate is paused. */
	readonly paused: boolean
	/**
	 * Launches the next attempt, from the `pending` status or from a retrying `running` status, and
	 * emits the `start` event.
	 */
	start(): void
	/**
	 * Settles this running task with the `completed` status, boxing its value as a `Success` result.
	 *
	 * @param value - The JSON value the handler produced
	 * @throws Thrown when the `value` parameter is not plain JSON data, as a `MUTATION`
	 * {@link WorkflowError}
	 */
	complete(value: JSONValue): void
	/**
	 * Settles this running task with the `failed` status, boxing a normalized failure as a `Failure`
	 * result.
	 *
	 * @param error - The normalized {@link TaskFailure} to persist
	 */
	fail(error: TaskFailure): void
	/** Moves this task to the `skipped` status and emits the `skip` event. */
	skip(): void
	/**
	 * Moves this task to the `stopped` status and emits the `stop` event, so a driving runner aborts
	 * its attempt.
	 */
	stop(): void
	/**
	 * Replaces the complete observable activity of this running task and clears the `silent` field.
	 *
	 * @param input - The complete operations, progress, and constraints replacement
	 * @returns The accepted frame; the `MUTATION` code for invalid input or the `TRANSITION` code
	 * when not running
	 */
	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError>
	/**
	 * Confirms liveness without replacing the activity, and clears the `silent` field.
	 *
	 * @returns True if the pulse was committed while the task is running; false otherwise
	 */
	pulse(): boolean
	/**
	 * Records that the runner's silence window elapsed with no report or pulse, sets the `silent`
	 * field, and emits the `silence` event.
	 *
	 * @returns True if the task is running and was not already silent; false otherwise
	 */
	lapse(): boolean
	/** Closes this task's cooperative gate while pending or running; idempotent. */
	pause(): void
	/** Opens this task's cooperative gate; idempotent. */
	resume(): void
	/**
	 * Applies a validated declarative patch to this pending task.
	 *
	 * @param value - The {@link TaskUpdate} fields to apply
	 * @throws Thrown when the task is not in the `pending` status or the patch is refused, as a
	 * `MUTATION` {@link WorkflowError}
	 */
	patch(value: TaskUpdate): void
	/**
	 * Serializes this task's identity, status, result, metadata, attempts, settings, and activity.
	 *
	 * @returns The pure-JSON {@link TaskSnapshot} of this leaf
	 */
	snapshot(): TaskSnapshot
}

/**
 * Declares the live derived state machine for one {@link PhaseDefinition}: an observable phase
 * whose status the `STATUS_DERIVATIONS` constant derives from its tasks' presence, unless an
 * override is in force.
 *
 * @remarks
 * - **Derived status.** The phase folds its tasks into a {@link PhasePresence} and asks
 *   {@link LifecycleInterface.derive}; a change emits.
 * - **Override.** The `skip` and `stop` methods force the status; the override survives a
 *   snapshot.
 * - **Runtime gate.** The `paused` field is runtime-only and never persisted; a driving runner
 *   pauses the phase queue on the `pause` method and resumes it on the `resume` method.
 * - **Edits.** The `add` method mints and inserts a task; while in the `running` status, only a
 *   pure append is accepted.
 */
export interface PhaseInterface {
	readonly emitter: EmitterInterface<PhaseEventMap>
	readonly id: string
	readonly name: string
	/** Holds this phase's prose, or the `undefined` value when none was declared. */
	readonly description: string | undefined
	readonly context: PhaseContext
	readonly workflow: WorkflowInterface
	/** Holds this phase's effective lifecycle status. */
	readonly status: LifecycleStatus
	/** Reports the effective failure policy (`phase.bail ?? workflow.bail` expression). */
	readonly bail: boolean
	/** Caps the tasks in flight at once. Default: unbounded, reported as the `undefined` value. */
	readonly concurrency: number | undefined
	/** Reports whether the phase gate is paused; runtime-only. */
	readonly paused: boolean
	readonly tasks: TaskManagerInterface
	/** Looks up one live task by its `id` parameter. */
	task(id: string): TaskInterface | undefined
	/** Lists the settled tasks' results in positional order. */
	results(): readonly TaskResult[]
	/** Forces this phase to the `skipped` status; a no-op after the status is terminal. */
	skip(): void
	/** Forces this phase to the `stopped` status; a no-op after the status is terminal. */
	stop(): void
	/** Closes the phase gate; a no-op when paused or terminal. */
	pause(): void
	/** Opens the phase gate; a no-op unless paused. */
	resume(): void
	/**
	 * Mints a live task from the `definition` parameter and inserts it into this phase.
	 *
	 * @remarks
	 * While in the `pending` status, any valid `index` parameter is accepted; while in the `running`
	 * status, only a pure append; while terminal, never. A `pending` phase that sits before its
	 * workflow's pending suffix (a later phase already ran) or whose workflow is terminal refuses
	 * every insertion, because its position is fixed. A duplicate id or a definition the task
	 * contract refuses is a `MUTATION` failure whose `context.faults` field lists every fault.
	 *
	 * @param definition - The {@link TaskDefinition} to mint a live task from
	 * @param index - The insertion position. Default: the end
	 * @returns A {@link Result} boxing the inserted task, or a `MUTATION` failure
	 */
	add(definition: TaskDefinition, index?: number): Result<TaskInterface, WorkflowError>
	/**
	 * Removes the pending task that `id` parameter names; accepted only while this phase is in the
	 * `pending` status.
	 *
	 * @param id - The task id to remove
	 * @returns A {@link Result} boxing the removed task, or a `MUTATION` failure
	 */
	remove(id: string): Result<TaskInterface, WorkflowError>
	/**
	 * Repositions the pending task that `id` parameter names; accepted only while this phase is in
	 * the `pending` status.
	 *
	 * @param id - The task id to move
	 * @param index - The destination position
	 * @returns A {@link Result} boxing the moved task, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<TaskInterface, WorkflowError>
	/**
	 * Applies a validated patch to the pending task that `id` parameter names; accepted only while
	 * this phase is in the `pending` status.
	 *
	 * @param id - The task id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched task, or a `MUTATION` failure
	 */
	update(id: string, patch: TaskUpdate): Result<TaskInterface, WorkflowError>
	/**
	 * Applies a validated declarative patch to this pending phase.
	 *
	 * @param value - The {@link PhaseUpdate} fields to apply
	 * @throws Thrown when the phase is not in the `pending` status or the patch is refused, as a
	 * `MUTATION` {@link WorkflowError}
	 */
	patch(value: PhaseUpdate): void
	/**
	 * Serializes this phase and its tasks.
	 *
	 * @returns The pure-JSON {@link PhaseSnapshot} of this phase
	 */
	snapshot(): PhaseSnapshot
}

/**
 * Declares the live derived state machine for a whole {@link WorkflowDefinition}: the observable
 * root whose status the `STATUS_DERIVATIONS` constant derives from its phases' presence under the
 * `bail` field, unless an override is in force.
 *
 * @remarks
 * - **Derived status.** The workflow folds its phases' {@link PhaseDerivation} values into a
 *   {@link WorkflowPresence} and asks {@link LifecycleInterface.derive}.
 * - **Override.** The `skip` and `stop` methods force the status; the `complete` method forces only
 *   a task-free pending tree. The override survives a snapshot.
 * - **Gate and teardown.** The `destroyed` field is runtime-only and never persisted. The workflow
 *   holds no signal: the `destroy` method emits the `destroy` event so a driving runner aborts its
 *   work in flight.
 * - **Edits.** The `add`, `remove`, `move`, and `update` methods accept only positions within the
 *   pending suffix, the contiguous trailing run of `pending` phases.
 */
export interface WorkflowInterface {
	readonly emitter: EmitterInterface<WorkflowEventMap>
	readonly id: string
	readonly name: string
	/** Holds this workflow's prose, or the `undefined` value when none was declared. */
	readonly description: string | undefined
	readonly context: WorkflowContext
	readonly bail: boolean
	/** Holds this workflow's effective lifecycle status. */
	readonly status: LifecycleStatus
	readonly phases: PhaseManagerInterface
	/** Reports whether the workflow dispatch gate is closed; kept in the {@link WorkflowSnapshot}. */
	readonly paused: boolean
	/** Reports whether {@link WorkflowInterface.destroy} tore this workflow down; runtime-only. */
	readonly destroyed: boolean
	/** Looks up one live phase by its `id` parameter. */
	phase(id: string): PhaseInterface | undefined
	/** Lists every settled task's result across all phases, in positional order. */
	results(): readonly TaskResult[]
	/** Forces this workflow to the `skipped` status; a no-op after the status is terminal. */
	skip(): void
	/** Forces this workflow to the `stopped` status; a no-op after the status is terminal. */
	stop(): void
	/** Forces a pending, task-free workflow to the `completed` status; a no-op otherwise. */
	complete(): void
	/**
	 * Closes the workflow dispatch gate; a no-op when paused, terminal, or destroyed.
	 *
	 * @remarks
	 * A driving runner pauses dispatch at the next task and the next phase boundary; a task in
	 * flight is never suspended, and the run's timeout and budget keep counting.
	 *
	 * @example
	 * ```ts
	 * workflow.pause()
	 * workflow.paused // true
	 * ```
	 */
	pause(): void
	/**
	 * Opens the workflow dispatch gate; a no-op unless paused.
	 *
	 * @example
	 * ```ts
	 * workflow.resume()
	 * workflow.paused // false
	 * ```
	 */
	resume(): void
	/**
	 * Tears this workflow down: marks it destroyed, forces non-terminal nodes to the `stopped`
	 * status, emits the `destroy` event, then destroys the task, phase, and workflow emitters in
	 * ownership order; idempotent.
	 *
	 * @example
	 * ```ts
	 * workflow.destroy()
	 * workflow.destroyed // true
	 * ```
	 */
	destroy(): void
	/**
	 * Mints a live phase and its tasks from the `definition` parameter and inserts it into this
	 * workflow.
	 *
	 * @remarks
	 * Refused while terminal or destroyed. The target position (`index ?? phases.count` expression)
	 * must fall within the pending suffix. A duplicate id or a definition the phase contract refuses
	 * is a `MUTATION` failure whose `context.faults` lists every fault.
	 *
	 * @param definition - The {@link PhaseDefinition} to mint from
	 * @param index - The insertion position. Default: the end
	 * @returns A {@link Result} boxing the inserted phase, or a `MUTATION` failure
	 */
	add(definition: PhaseDefinition, index?: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Removes the pending phase that `id` parameter names from the pending suffix.
	 *
	 * @param id - The phase id to remove
	 * @returns A {@link Result} boxing the removed phase, or a `MUTATION` failure
	 */
	remove(id: string): Result<PhaseInterface, WorkflowError>
	/**
	 * Repositions the pending phase that `id` parameter names within the pending suffix.
	 *
	 * @param id - The phase id to move
	 * @param index - The destination position
	 * @returns A {@link Result} boxing the moved phase, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Applies a validated patch to the pending phase that `id` parameter names within the pending
	 * suffix.
	 *
	 * @param id - The phase id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched phase, or a `MUTATION` failure
	 */
	update(id: string, patch: PhaseUpdate): Result<PhaseInterface, WorkflowError>
	/**
	 * Serializes the whole live tree at the journal sequence the tree last folded.
	 *
	 * @returns The pure-JSON {@link WorkflowSnapshot}
	 */
	snapshot(): WorkflowSnapshot
}

// === Positional collection

/**
 * Declares what the {@link CollectionInterface} store requires of the entities it holds: a stable
 * `id` field, a gating {@link LifecycleStatus}, and a `patch` call the store applies after
 * validation.
 *
 * @typeParam TPatch - The declarative partial update the entity's `patch` method accepts
 */
export interface CollectionEntryInterface<TPatch> {
	readonly id: string
	readonly status: LifecycleStatus
	/** Applies an already validated patch to the entry. */
	patch(value: TPatch): void
}

/**
 * Declares an insertion-ordered store of {@link CollectionEntryInterface} entities keyed by the
 * `id` field, with the gated mutation quartet a manager delegates to.
 *
 * @remarks
 * The `append` method is the build-time wiring path and throws a `MUTATION` {@link WorkflowError}
 * on a duplicate id; the `add`, `remove`, `move`, and `update` methods are its `Result` type
 * counterparts, gating on the target's existence, `pending` status, id, and bounds. The store is
 * event-free.
 *
 * @typeParam TEntry - The stored entity
 * @typeParam TPatch - The declarative partial update `update` method validates and applies
 */
export interface CollectionInterface<TEntry, TPatch> {
	readonly count: number
	/**
	 * Adds the `entry` parameter at the end, throwing a `MUTATION` error on a duplicate `id` field.
	 *
	 * @param entry - The entity to append
	 */
	append(entry: TEntry): void
	/**
	 * Inserts the `entry` parameter at the `index` parameter.
	 *
	 * @param entry - The entity to insert
	 * @param index - The insertion position (`[0, count]` range). Default: the end
	 * @returns A {@link Result} boxing the inserted entity, or a `MUTATION` failure
	 */
	add(entry: TEntry, index?: number): Result<TEntry, WorkflowError>
	/**
	 * Removes the pending entity that `id` parameter names.
	 *
	 * @param id - The entity id to remove
	 * @returns A {@link Result} boxing the removed entity, or a `MUTATION` failure
	 */
	remove(id: string): Result<TEntry, WorkflowError>
	/**
	 * Repositions the pending entity that `id` parameter names to the `index` parameter.
	 *
	 * @param id - The entity id to move
	 * @param index - The destination position (`[0, count)` range)
	 * @returns A {@link Result} boxing the moved entity, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<TEntry, WorkflowError>
	/**
	 * Applies a validated patch to the pending entity that `id` parameter names.
	 *
	 * @param id - The entity id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched entity, or a `MUTATION` failure
	 */
	update(id: string, patch: TPatch): Result<TEntry, WorkflowError>
	/**
	 * Looks up one stored entity by its `id` parameter.
	 *
	 * @param id - The entity id to resolve
	 * @returns The stored entity, or the `undefined` value when none is stored under the `id`
	 * parameter
	 */
	entry(id: string): TEntry | undefined
	/**
	 * Lists every stored entity in positional order.
	 *
	 * @returns The stored entities, in insertion order
	 */
	entries(): readonly TEntry[]
}

// === Manager interfaces

/**
 * Declares the lean child manager of a {@link PhaseInterface}'s live tasks: positional accessors
 * plus the `count` field, and the gated mutations the phase delegates to after its own gating.
 */
export interface TaskManagerInterface {
	readonly count: number
	/**
	 * Adds the `task` parameter at the end, throwing a `MUTATION` error on a duplicate `id` field.
	 *
	 * @param task - The live task to append
	 */
	append(task: TaskInterface): void
	/**
	 * Inserts the `task` parameter at the `index` parameter.
	 *
	 * @param task - The live task to insert
	 * @param index - The insertion position (`[0, count]` range). Default: the end
	 * @returns A {@link Result} boxing the inserted task, or a `MUTATION` failure
	 */
	add(task: TaskInterface, index?: number): Result<TaskInterface, WorkflowError>
	/**
	 * Removes the pending task that `id` parameter names.
	 *
	 * @param id - The task id to remove
	 * @returns A {@link Result} boxing the removed task, or a `MUTATION` failure
	 */
	remove(id: string): Result<TaskInterface, WorkflowError>
	/**
	 * Repositions the pending task that `id` parameter names to the `index` parameter.
	 *
	 * @param id - The task id to move
	 * @param index - The destination position (`[0, count)` range)
	 * @returns A {@link Result} boxing the moved task, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<TaskInterface, WorkflowError>
	/**
	 * Applies a validated {@link TaskUpdate} to the pending task that `id` parameter names.
	 *
	 * @param id - The task id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched task, or a `MUTATION` failure
	 */
	update(id: string, patch: TaskUpdate): Result<TaskInterface, WorkflowError>
	/**
	 * Looks up one held task by its `id` parameter.
	 *
	 * @param id - The task id to resolve
	 * @returns The live task, or the `undefined` value when none is held under that id
	 */
	task(id: string): TaskInterface | undefined
	/**
	 * Lists the held tasks in positional order.
	 *
	 * @returns Every live task, in positional order
	 */
	tasks(): readonly TaskInterface[]
}

/**
 * Declares the lean child manager of a {@link WorkflowInterface}'s live phases, the phase
 * analogue of {@link TaskManagerInterface}.
 */
export interface PhaseManagerInterface {
	readonly count: number
	/**
	 * Adds the `phase` parameter at the end, throwing a `MUTATION` error on a duplicate `id` field.
	 *
	 * @param phase - The live phase to append
	 */
	append(phase: PhaseInterface): void
	/**
	 * Inserts the `phase` parameter at the `index` parameter.
	 *
	 * @param phase - The live phase to insert
	 * @param index - The insertion position (`[0, count]` range). Default: the end
	 * @returns A {@link Result} boxing the inserted phase, or a `MUTATION` failure
	 */
	add(phase: PhaseInterface, index?: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Removes the pending phase that `id` parameter names.
	 *
	 * @param id - The phase id to remove
	 * @returns A {@link Result} boxing the removed phase, or a `MUTATION` failure
	 */
	remove(id: string): Result<PhaseInterface, WorkflowError>
	/**
	 * Repositions the pending phase that `id` parameter names to the `index` parameter.
	 *
	 * @param id - The phase id to move
	 * @param index - The destination position (`[0, count)` range)
	 * @returns A {@link Result} boxing the moved phase, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Applies a validated {@link PhaseUpdate} to the pending phase that `id` parameter names.
	 *
	 * @param id - The phase id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched phase, or a `MUTATION` failure
	 */
	update(id: string, patch: PhaseUpdate): Result<PhaseInterface, WorkflowError>
	/**
	 * Looks up one held phase by its `id` parameter.
	 *
	 * @param id - The phase id to resolve
	 * @returns The live phase, or the `undefined` value when none is held under that id
	 */
	phase(id: string): PhaseInterface | undefined
	/**
	 * Lists the held phases in positional order.
	 *
	 * @returns Every live phase, in positional order
	 */
	phases(): readonly PhaseInterface[]
}

// === Runner

/**
 * Declares the registered behavior a task runs, resolved by name through the
 * {@link WorkflowRegistry}.
 *
 * @remarks
 * Receives a {@link TaskControllerInterface}. A returned value completes the task; a throw or a
 * rejection fails the attempt, and the `ATTEMPT_SETTLEMENTS` constant decides between a retry and
 * the `fail` event. Long work must honour the `controller.signal` field.
 *
 * @typeParam TResource - The pooled resource each attempt leases; the `undefined` value without a
 * pool
 */
export type WorkflowFunction<TResource = undefined> = (
	controller: TaskControllerInterface<TResource>,
) => Promise<JSONValue> | JSONValue

/**
 * Declares the behavior registry: workflow function names mapped to their
 * {@link WorkflowFunction} handlers.
 *
 * @typeParam TResource - The pooled resource each attempt leases; the `undefined` value without a
 * pool
 */
export type WorkflowRegistry<TResource = undefined> = Readonly<
	Record<string, WorkflowFunction<TResource>>
>

/**
 * Declares the per-attempt handle a {@link WorkflowFunction} receives: the attempt's
 * abort signal, the task's input and lineage, the leased resource, and read access to settled
 * results.
 *
 * @remarks
 * - The `signal` field fires on the attempt deadline, a task `stop` or `skip` event, a run bound,
 *   the `destroy` method, or a sibling failure under the `bail` field.
 * - The `input` field is the task's `metadata` bag; the `{}` value when none.
 * - The `resource` field is the value this attempt leased from the runner's one pool; the
 *   `undefined` value for a runner built without a pool.
 * - The `wait()` call parks on the workflow, phase, and task gates until each opens by its `resume`
 *   event, its node settles by a `skip` or `stop` event, or the attempt `signal` field aborts.
 * - The `results()` call lists every settled task's result across finished phases.
 *
 * @typeParam TResource - The pooled resource each attempt leases; the `undefined` value without a
 * pool
 */
export interface TaskControllerInterface<TResource = undefined> {
	/** Fires on the attempt deadline, a task stop or skip, a run abort, or a sibling failure. */
	readonly signal: AbortSignal
	readonly aborted: boolean
	/** Holds the task's open `metadata` bag; the `{}` value when none. */
	readonly input: JSONRecord
	readonly task: TaskContext
	/** Reports the one-based launch this handle represents. */
	readonly attempt: number
	/**
	 * Reports whether the workflow, phase, or task gate is paused; a gate whose node is terminal
	 * reads open.
	 */
	readonly paused: boolean
	/** Holds the resource leased for this attempt; the `undefined` value without a pool. */
	readonly resource: TResource
	/**
	 * Replaces this running task's complete observable activity.
	 *
	 * @param input - The complete operations, progress, and constraints replacement
	 * @returns The accepted frame, or a `TRANSITION` failure after this attempt lost the task
	 */
	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError>
	/**
	 * Confirms liveness without replacing activity.
	 *
	 * @returns True if the pulse was committed while this attempt owns the task; false otherwise
	 */
	pulse(): boolean
	/**
	 * Parks while any workflow, phase, or task gate is paused, or until the signal aborts; a gate
	 * whose node is terminal reads open.
	 *
	 * @returns A promise that resolves when every gate is open or the signal aborts
	 */
	wait(): Promise<void>
	/** Lists every settled task's result across finished phases. */
	results(): readonly TaskResult[]
}

/**
 * Declares the construction options of a {@link TaskControllerInterface}, built by the runner
 * for each attempt.
 *
 * @remarks
 * The `report` and `pulse` options are runner-owned closures that refuse after the `signal` option
 * aborts or a later attempt supersedes this one; the `results` option reads the settled results of
 * the finished phases. The handle reads its context, input, and gates from the `task` option.
 * Construction resolves the bag through the `resolveOptionFields` function. The `TaskController`
 * constructor rejects an invalid bag or field with a `SCHEDULE` {@link WorkflowError}.
 *
 * @typeParam TResource - The pooled resource each attempt leases; the `undefined` value without a
 * pool
 */
export interface TaskControllerOptions<TResource = undefined> {
	/** Holds the attempt signal. */
	readonly signal: AbortSignal
	/** Holds the live task the handle serves. */
	readonly task: TaskInterface
	/** Holds the one-based launch the handle represents. */
	readonly attempt: number
	/** Holds the resource leased for this attempt. */
	readonly resource: TResource
	/** Reads every settled task's result across finished phases. */
	readonly results: () => readonly TaskResult[]
	/** Commits a complete activity replacement while this attempt owns the task. */
	readonly report: (input: TaskActivityInput) => Result<TaskActivity, WorkflowError>
	/** Confirms liveness while this attempt owns the task. */
	readonly pulse: () => boolean
}

/**
 * Represents the outcome of one run: the settled live workflow, its final status, the flattened
 * results, and the durability outcome when the runner holds storage.
 *
 * @remarks
 * The `status` field is the workflow's effective status at settle: the `completed` status under the
 * `bail: false` value even with failed tasks, the `failed` status under the `bail: true` value, the
 * `stopped` status on a run abort, timeout, or budget. The `durable` and `fault` fields are omitted
 * when the runner holds no {@link WorkflowStorage}.
 */
export interface WorkflowResult {
	readonly workflow: WorkflowInterface
	/** Holds the workflow's effective lifecycle status at settle. */
	readonly status: LifecycleStatus
	readonly results: readonly TaskResult[]
	/** Reports whether the final entry and snapshot reached storage and the run's stored job was removed. */
	readonly durable?: boolean
	/** Records the first required journal write that failed. */
	readonly fault?: WorkflowFault
}

/**
 * Names a runner-owned durability boundary: the opening entry, an attempt's `start` event, an
 * attempt's settlement, a change (a `pause` or `resume` event of the workflow dispatch gate, a
 * forced status, or a structural edit), and the final snapshot.
 */
export type WorkflowCheckpoint = 'initial' | 'attempt' | 'settlement' | 'change' | 'final'

/** Represents a normalized durability failure surfaced as run result data. */
export interface WorkflowFault {
	readonly checkpoint: WorkflowCheckpoint
	readonly message: string
	readonly task?: string
	readonly attempt?: number
}

/**
 * Declares the per-run journal writer a durable run composes: it appends each entry before the
 * effect it permits and caches the fold as a snapshot.
 *
 * @remarks
 * The `record` method appends at the next sequence with the runner's owner token: the `0` value for
 * the first entry of a fresh run, else the `sequence + 1` expression. The first failed required
 * write is kept in the `fault` field and stops the run. Edits a caller makes on the live tree are
 * recorded after their events fire.
 */
export interface WorkflowPersistenceInterface {
	/** Names the last sequence this writer stored; undefined before its first entry stores. */
	readonly sequence: number | undefined
	/** Records the first required write that failed, if one did. */
	readonly fault: WorkflowFault | undefined
	/**
	 * Appends one entry at the next sequence.
	 *
	 * @remarks
	 * When the journal rejects the write with any code other than the `CLAIM` code, the writer reads
	 * the run and matches the stored entry's `owner` and `timestamp` fields against its own write to
	 * settle the outcome; false means the write stays unknown after that owner read.
	 *
	 * @param entry - The event, path, and payload to append
	 * @returns True if this writer stored the entry; false otherwise
	 * @throws Thrown when the claim is lost because another write stored that id, as a `CLAIM` {@link WorkflowError}
	 */
	record(entry: WorkflowEntryInput): Promise<boolean>
	/**
	 * Stops observing the tree and writes the snapshot cache at the last stored sequence.
	 *
	 * @returns True if the final state reached storage; false otherwise
	 */
	finalize(): Promise<boolean>
	/** Stops observing the live tree; idempotent. */
	detach(): void
}

/**
 * Declares the construction options of a {@link WorkflowPersistenceInterface}.
 *
 * @remarks
 * The `workflow` option is the live tree whose edits it records; the `storage` option holds the
 * journal and the snapshot cache; the `owner` option is the runner's writer token, which must name
 * one live writer at a time, because two writers on one token and one clock stamp can read a
 * refused write as stored, and so can a restart under one fixed token and one fixed clock stamp,
 * which reads an earlier settled run's entry as its own; the `now` option is the runner's injected
 * clock, the only source of an entry's `timestamp` field, so two runs over one fixed clock write
 * one journal; the `sequence` option is the last stored sequence a recovered run resumes after.
 * Default: none, for a fresh run.
 */
export interface WorkflowPersistenceOptions {
	readonly workflow: WorkflowInterface
	readonly storage: WorkflowStorage
	readonly owner: string
	readonly now: () => number
	readonly sequence?: number
}

/**
 * Declares the options for one {@link WorkflowRunnerInterface.execute} call: the tree's
 * construction options beside the run bounds.
 *
 * @remarks
 * The construction half is {@link WorkflowOptions} without the `lifecycle` and `now` options,
 * because the runner builds every tree over its own evaluator and its own injected clock. The
 * bounds fold through the `AbortSignal.any` function; a fire of any of them aborts every attempt in
 * flight, skips the remaining work, and settles the run with the `stopped` status.
 * - `signal` option: an external abort.
 * - `timeout` option: a whole-run deadline in milliseconds (`1..MAX_TIMEOUT_MS` range).
 * - `budget` option: a whole-run cost ceiling over {@link TokenUsage}; the runner folds its
 *   `signal` field and starts it. One in-flight run holds a budget at a time, because the `start`
 *   event replaces the signal a second run would read; an `execute` call that passes a budget
 *   another in-flight run holds rejects with the `SCHEDULE` code.
 *
 * A recovered run carries none of these bounds, because none is persisted.
 */
export type WorkflowRunOptions = Omit<WorkflowOptions, 'lifecycle' | 'now'> & {
	readonly signal?: AbortSignal
	readonly timeout?: number
	readonly budget?: BudgetInterface<TokenUsage>
}

/**
 * Declares the push observation surface of a {@link WorkflowRunnerInterface}.
 *
 * @remarks
 * The `start` event fires after a run is admitted, carrying its live tree, so a listener reaches a
 * recovered run's controls; the `finish` event fires after a run settles, carrying its result.
 */
export type WorkflowRunnerEventMap = {
	/** Signals that a run was admitted, carrying its live workflow. */
	readonly start: readonly [workflow: WorkflowInterface]
	/** Signals that a run finished, carrying its result. */
	readonly finish: readonly [result: WorkflowResult]
}

/**
 * Declares the options for the `createWorkflowRunner` function without a pool, so every handler
 * reads the `controller.resource` field as the `undefined` value.
 *
 * @remarks
 * - The `on` and `error` options wire the {@link WorkflowRunnerEventMap} emitter.
 * - The `pacer` option paces phase boundaries with a cooperative `yield` method. Default: the
 *   `createFlowPacer()` call.
 * - The `functions` option is the behavior registry every task resolves its `behavior` field
 *   against at dispatch, for executed and recovered runs alike.
 * - The `storage` option makes every run durable and enables the `restore` method. Default: runs
 *   are not durable.
 * - The `lifecycle` option is the shared evaluator every run decides through. Default: one
 *   evaluator `createWorkflowRunner` function builds.
 * - The `now` option is the clock that stamps each journal entry and each record a run's tree
 *   writes. Default: the `Date.now` function, applied by the `createWorkflowRunner` function.
 * - The `concurrency` option caps the runs in flight on the run queue. Default: unbounded.
 * - The `owner` option is the writer token stamped on every journal entry. A fixed token must name
 *   one live writer at a time: two writers on one token and one clock stamp can read a refused
 *   write as stored. Default: a random universally unique identifier (UUID), drawn by the
 *   `createWorkflowRunner` function.
 * - The `pool` option is never present on this form; {@link PooledWorkflowRunnerOptions} carries
 *   one.
 *
 * `createWorkflowRunner` overloads on the two forms: the
 * `(options?: WorkflowRunnerOptions) => WorkflowRunnerInterface` and
 * `<TResource>(options: PooledWorkflowRunnerOptions<TResource>) => WorkflowRunnerInterface`
 * signatures.
 */
export interface WorkflowRunnerOptions {
	readonly on?: EmitterHooks<WorkflowRunnerEventMap>
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	readonly pacer?: FlowPacerInterface
	readonly functions?: WorkflowRegistry
	readonly storage?: WorkflowStorage
	readonly lifecycle?: LifecycleInterface
	readonly concurrency?: number
	readonly owner?: string
	/**
	 * Reads the clock that stamps each journal entry `timestamp` field, result `timestamp` field,
	 * activity `updated` field, and snapshot `updated` field in milliseconds since the epoch.
	 * Default: the `Date.now` function, applied by the `createWorkflowRunner` function; pass a fixed
	 * function to replay a run deterministically.
	 */
	readonly now?: () => number
	/** Refuses a pool on this form, so a pooled bag matches only the pooled overload. */
	readonly pool?: never
}

/**
 * Declares the options for the `createWorkflowRunner` function with a pool: the no-pool fields
 * beside a required `pool` option and a registry whose handlers read the leased resource.
 *
 * @remarks
 * The runner builds exactly one `Pool` class from the `pool` option and owns it for its lifetime.
 * Each attempt acquires a lease inside its per-phase queue attempt over the attempt signal and
 * releases it when its handler settles, so the `pool.max` option bounds the leased resources across
 * every
 * phase of every run in flight. An attempt that aborts settles at the abort; a handler that ignores
 * its signal keeps its lease, and runs outside the phase `concurrency` count, until it settles.
 * `functions` handlers read the lease as the `controller.resource` field.
 *
 * @typeParam TResource - The pooled resource each attempt leases
 */
export interface PooledWorkflowRunnerOptions<TResource> extends Omit<
	WorkflowRunnerOptions,
	'functions' | 'pool'
> {
	readonly functions?: WorkflowRegistry<TResource>
	readonly pool: PoolOptions<TResource>
}

/**
 * Declares the parameter of the `WorkflowRunner` constructor: the options `createWorkflowRunner`
 * function resolves from either options form, with every default applied.
 *
 * @remarks
 * The `pacer`, `functions`, `lifecycle`, `now`, and `owner` options are required here, because the
 * `createWorkflowRunner` function applies their defaults (`createFlowPacer()` call, an empty
 * registry, a built `Lifecycle` class, the `Date.now` function, and a random universally unique
 * identifier). The `pool` option is always present: the no-pool form passes a pool whose `create`
 * hook returns the `undefined` value, so one run engine serves both forms.
 *
 * @typeParam TResource - The pooled resource each attempt leases
 */
export interface WorkflowRunnerMountOptions<TResource> extends Omit<
	PooledWorkflowRunnerOptions<TResource>,
	'pacer' | 'functions' | 'lifecycle' | 'now' | 'owner'
> {
	readonly pacer: FlowPacerInterface
	readonly functions: WorkflowRegistry<TResource>
	readonly lifecycle: LifecycleInterface
	readonly now: () => number
	readonly owner: string
}

/**
 * Declares the shell that runs a live {@link WorkflowInterface} tree: phases in order, tasks
 * concurrent through one queue per phase, every decision taken from {@link LifecycleInterface}.
 *
 * @remarks
 * The `queue` substrate owns concurrency, order, and the pause gate of each phase; the workflow
 * owns every attempt: each phase queue runs with the `retries: 0` and `timeout: 0` values, the
 * runner arms the attempt deadline itself, and the `ATTEMPT_SETTLEMENTS` constant decides each
 * retry. A pooled runner owns one pool, and each attempt leases from it inside its queue attempt.
 * With storage, the runner journals each entry before the effect it permits and indexes each
 * outstanding run on the run queue's store; delivery is at-least-once, so handlers stay idempotent
 * on the task id and the `attempt` field.
 *
 * The run id is the workflow id. A settled run's journal and snapshot rows stay as history, so a
 * second `execute` call of a stored workflow id rejects with the `CLAIM` code; a caller reuses an
 * id only after the `journal.remove(id)` and `snapshots.delete(id)` calls.
 */
export interface WorkflowRunnerInterface {
	readonly emitter: EmitterInterface<WorkflowRunnerEventMap>
	/**
	 * Builds the live tree from a definition and runs it to a terminal {@link WorkflowResult}.
	 *
	 * @remarks
	 * Under the `bail: false` value every task settles and the workflow completes; under the
	 * `bail: true` value the first failure aborts its siblings and skips the remaining work. A run
	 * bound settles the run with the `stopped` status; the `execute` method resolves, never rejects,
	 * on an abort. A definition the contract refuses, a tree with no task, or a bound out of range
	 * rejects with the `SCHEDULE` code; a refused admission rejects with the code the
	 * `RUN_ADMISSIONS` constant names; a lost opening claim rejects with the `CLAIM` code.
	 *
	 * The run id is the workflow id. A settled run's journal and snapshot rows stay as history, so a
	 * second `execute` call of a stored workflow id rejects with the `CLAIM` code; a caller reuses an
	 * id only after the `journal.remove(id)` and `snapshots.delete(id)` calls.
	 *
	 * @param definition - The {@link WorkflowDefinition} to build and run
	 * @param options - The construction options and the run bounds
	 * @returns The run's terminal {@link WorkflowResult}, whose `workflow` field is the built tree
	 */
	execute(definition: WorkflowDefinition, options?: WorkflowRunOptions): Promise<WorkflowResult>
	/**
	 * Runs an already-built, caller-owned live tree, the entity-native counterpart of the
	 * definition form.
	 *
	 * @remarks
	 * Requires an undestroyed tree in the `pending` status with no prior run claim; a stored workflow
	 * id rejects with the `CLAIM` code under the same run-identity rule as the definition form. The
	 * caller controls the same entity mid-run through the `pause`, `resume`, `add`, `skip`, `stop`,
	 * and `destroy` methods; the phase loop re-reads the live managers, so an accepted append runs in
	 * the same run.
	 *
	 * @param workflow - The live {@link WorkflowInterface} to run
	 * @param options - The run bounds; the construction half does not apply to a built tree
	 * @returns The run's terminal {@link WorkflowResult}, whose `workflow` field is the same entity
	 */
	execute(
		workflow: WorkflowInterface,
		options?: Omit<WorkflowRunOptions, keyof WorkflowOptions>,
	): Promise<WorkflowResult>
	/**
	 * Restores every outstanding run from storage, one read and no polling.
	 *
	 * @remarks
	 * Every job's snapshot cache and journal are read, and every tree is built, before any run
	 * starts. Each outstanding job is re-admitted on the run queue. Its run replays the journal past
	 * the snapshot's `sequence` field through the `TASK_TRANSITIONS` constant, appends a `restore`
	 * entry as its claim, settles each `running` task under a forced `skipped` or `stopped` phase or
	 * workflow with the `stopped` status and each other `running` task with no attempt left with the
	 * `failed` status with the `recovery` origin, and continues at the first phase that is not
	 * terminal. Attempts never replenish. A replayed entry the table refuses settles that run with a
	 * `RESTORE` fault and keeps its rows. Without storage it resolves an empty list.
	 *
	 * @returns The results of every recovered run, in job order, after each settles
	 * @throws Thrown before any run starts when the job store, a snapshot cache, or a journal cannot
	 * be read, as a `STORAGE` {@link WorkflowError}; thrown before any run starts for a job with no
	 * snapshot and no opening entry, or for a tree the `Workflow` constructor refuses, as a `RESTORE`
	 * {@link WorkflowError}; thrown after every run settles when a queue or the pool refuses a run,
	 * with that run's error
	 */
	restore(): Promise<readonly WorkflowResult[]>
	/**
	 * Aborts every run in flight, awaits each run's settlement and its final writes, awaits each
	 * queue's cleanup and the run queue's, destroys the runner's one pool when it has one, then
	 * destroys the emitter last; idempotent. Destroying the run queue empties its job store. A failed
	 * teardown still destroys the emitter and rejects with a `WorkflowError` instance: the `STORAGE`
	 * code for a failed job-store removal in the run queue, and the `SCHEDULE` code for a failed pool
	 * cleanup or a failure in both.
	 *
	 * @returns The stable teardown barrier
	 * @throws Thrown when a queue or the pool fails to tear down, as a {@link WorkflowError}: a queue
	 * `store` or `cleanup` failure as the `STORAGE` code, any other queue failure as the `SCHEDULE`
	 * code, and a pool `create` or `cleanup` failure as the `SCHEDULE` code
	 */
	destroy(): Promise<void>
}

// === Manager

/**
 * Declares the options for the `createWorkflowManager` function.
 *
 * @remarks
 * The `store` option is the snapshot store the `open` method hydrates from and the `save` method
 * writes to. Default: the manager is registry-only. The store holds manager-owned snapshots:
 * manager trees are not journaled, so never pass the `snapshots` store of a runner's
 * `WorkflowStorage` interface, whose rows cache a journaled run at a named `sequence` field. The
 * `lifecycle` option is the shared evaluator every minted or hydrated tree decides through.
 * Default: the `createWorkflowManager` function builds one. The `now` option is the clock every
 * minted or hydrated tree reads. Default: the `Date.now` function, applied by the
 * `createWorkflowManager` function.
 */
export interface WorkflowManagerOptions {
	/**
	 * Holds the snapshot store backing `open` and `save` methods; never a runner's journaled
	 * snapshots.
	 */
	readonly store?: WorkflowSnapshotStoreInterface
	/** Holds the shared evaluator every minted or hydrated tree decides through. */
	readonly lifecycle?: LifecycleInterface
	/** Holds the clock every minted or hydrated tree reads. */
	readonly now?: () => number
}

/**
 * Declares the resolved options the `WorkflowManager` constructor takes, the consumer's
 * {@link WorkflowManagerOptions} with the shared evaluator and the clock fixed.
 *
 * @remarks
 * Construction wiring the `createWorkflowManager` function owns and a consumer never writes: the
 * `new WorkflowManager(mount)` expression. The factory applies the defaults (`lifecycle` option: a
 * built evaluator, the `now` option: the `Date.now` function) so the class reads no host global and
 * builds no evaluator of its own.
 */
export interface WorkflowManagerMountOptions extends WorkflowManagerOptions {
	/** Holds the evaluator every minted or hydrated tree decides through. */
	readonly lifecycle: LifecycleInterface
	/** Holds the clock every minted or hydrated tree reads. */
	readonly now: () => number
}

/**
 * Declares a store-backed registry of {@link WorkflowInterface} values keyed by the `id` field, in
 * insertion order.
 *
 * @remarks
 * The `add` method mints from a {@link WorkflowDefinition} and overwrites an id already registered.
 * The `open` method resolves a registered workflow or hydrates one from the `store` option; same-id
 * misses share one read, and a later `add`, `remove`, or `clear` call wins over an earlier pending
 * read. The `save` method captures a snapshot at invocation and writes same-id snapshots in
 * invocation order. Without a store, the `open` method resolves only registered ids and the `save`
 * method resolves the `false` value. The manager is event-free.
 *
 * @example
 * ```ts
 * import { createWorkflowManager } from '@orkestrel/workflow'
 *
 * const manager = createWorkflowManager()
 * const workflow = manager.add(definition)
 * manager.count // 1
 * ```
 */
export interface WorkflowManagerInterface {
	readonly count: number
	/**
	 * Looks up one registered workflow by its `id` parameter.
	 *
	 * @param id - The workflow id to resolve
	 * @returns The registered workflow, or the `undefined` value when none is registered under that
	 * id
	 */
	workflow(id: string): WorkflowInterface | undefined
	/**
	 * Lists the registered workflows in insertion order.
	 *
	 * @returns Every registered workflow
	 */
	workflows(): readonly WorkflowInterface[]
	/**
	 * Mints a live workflow from the `definition` parameter and registers it under the
	 * `definition.id` field.
	 *
	 * @param definition - The {@link WorkflowDefinition} to build the live tree from
	 * @returns The minted, registered {@link WorkflowInterface}
	 */
	add(definition: WorkflowDefinition): WorkflowInterface
	/**
	 * Resolves a workflow by id from the registry, or hydrates it from the `store` option.
	 *
	 * @remarks
	 * Rejects with the `RESTORE` code when the stored snapshot fails admission or names another id,
	 * and with the `STORAGE` code (the store's rejection as the `cause` option) when the `store`
	 * option rejects the read.
	 *
	 * @param id - The workflow id to open
	 * @returns The resolved workflow, or the `undefined` value when neither registered nor stored
	 */
	open(id: string): Promise<WorkflowInterface | undefined>
	/**
	 * Persists a registered workflow's snapshot to the `store` option.
	 *
	 * @remarks
	 * Manager trees are not journaled, so the `store` option is never a runner's journaled
	 * `snapshots` store: a manager write there would overwrite the cache of a run whose journal holds
	 * later entries. Rejects with the `STORAGE` code (the store's rejection as the `cause` option)
	 * when the `store` option rejects the write.
	 *
	 * @param id - The id of the registered workflow to persist
	 * @returns True if the snapshot was persisted; false otherwise
	 */
	save(id: string): Promise<boolean>
	/** Drops every registered workflow, one at a time. */
	remove(): void
	/**
	 * Drops a batch of registered workflows, one per id.
	 *
	 * @remarks
	 * Returns false when any id is not registered.
	 *
	 * @param ids - The workflow ids to drop
	 * @returns True if every id was removed; false otherwise
	 */
	remove(ids: readonly string[]): boolean
	/**
	 * Drops one registered workflow by id.
	 *
	 * @param id - The workflow id to drop
	 * @returns True if the id was registered and removed; false otherwise
	 */
	remove(id: string): boolean
	/** Empties the registry, dropping every registered workflow. */
	clear(): void
}

// === Generic substrate

/** Names the relative urgency hint for cooperative pacing. */
export type FlowPacerPriority = 'user' | 'normal' | 'background'

/** Declares the options for a single cooperative yield or delay. */
export interface FlowPacerOptions {
	/**
	 * Carries a relative urgency hint.
	 *
	 * @remarks
	 * A host face can use the hint to choose the host's turn; the portable default treats every
	 * priority the same.
	 */
	readonly priority?: FlowPacerPriority
	/** Carries a signal whose abort rejects a pending yield or delay with its `reason` field. */
	readonly signal?: AbortSignal
}

/**
 * Declares a cooperative pacing seam whose each method returns a promise that resolves when the
 * host gives the caller its next turn, or after a delay; it takes no task and orders no work.
 *
 * @remarks
 * A loop decides what to do. The pacer is abort-aware: a pending yield or delay rejects with the
 * signal's reason when aborted.
 */
export interface FlowPacerInterface {
	/** Yields control back to the host so other work (I/O, timers, rendering) can run. */
	yield(options?: FlowPacerOptions): Promise<void>
	/** Waits at least `ms` milliseconds. */
	delay(ms: number, options?: FlowPacerOptions): Promise<void>
}

/**
 * Declares the push observation surface of a {@link FlowRunnerInterface}, the run lifecycle a
 * fire-and-forget observer subscribes to beside the eventual `execute` result.
 *
 * @remarks
 * Listener isolation belongs to the emitter: every event is emitted directly and a listener throw
 * routes to the emitter's own `error` handler (the `error` option), never onto this domain map and
 * never into the one-shot, fail-fast, spawn-tracking engine. Every emit sits after the relevant
 * unit-launch, settle, or drain transition, so a throwing observer cannot unbalance the
 * outstanding-unit count gate or skip fail-fast. Subscribe through the `runner.emitter.on(...)`
 * call.
 *
 * @typeParam TResult - The value a unit resolves; the `finish` payload is the run's ordered
 * `readonly TResult[]` type
 */
export type FlowRunnerEventMap<TResult> = {
	/** Signals that the `execute` method began, emitted once at the top of a non-empty run. */
	readonly start: readonly []
	/** Signals that a unit's handler began running, carrying the unit's id (declared or spawned). */
	readonly launch: readonly [id: string]
	/** Signals that a sibling unit was spawned, carrying its id and the spawning parent's id when known. */
	readonly spawn: readonly [id: string, parent: string | undefined]
	/** Signals that a unit completed successfully, carrying its id after its outcome was recorded. */
	readonly complete: readonly [id: string]
	/** Signals that a unit failed, carrying its id and the error (always `unknown` type). */
	readonly fail: readonly [id: string, error: unknown]
	/**
	 * Signals that the batch settled, carrying the run's ordered results (the same array the
	 * `execute` method resolves).
	 */
	readonly finish: readonly [results: readonly TResult[]]
	/**
	 * Signals that the run was aborted (fail-fast, a user `abort`, or `destroy` method), carrying the
	 * abort reason.
	 */
	readonly abort: readonly [reason: unknown]
}

/**
 * Declares the per-unit handle a {@link FlowHandler} receives.
 *
 * @remarks
 * One `FlowController` class is built per attempt of each unit the {@link FlowRunnerInterface} runs
 * (a declared input or a spawned sibling); the `id` field stays the same across a unit's attempts.
 * It exposes the running unit's identity, input, abort signal, and the controls to cooperate with
 * the run:
 * - The `id` field is the unit's identifier (a random UUID).
 * - The `input` field is the unit's work input.
 * - The `signal` field fires on the unit's own `abort()` call, a runner-level `abort` method (the
 *   runner aborts every unit), or this attempt's timeout expiring (it reflects the underlying queue
 *   attempt's signal, which any-combines all three).
 * - The `aborted` field reports whether the unit's signal has fired.
 * - The `attempt` field is the one-based launch the handle represents.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value a unit resolves
 */
export interface FlowControllerInterface<TInput, TResult> {
	readonly id: string
	readonly input: TInput
	/** Fires on the unit's own `abort()` call, a runner-level abort, or this attempt's timeout. */
	readonly signal: AbortSignal
	readonly aborted: boolean
	/** Reports the one-based launch this handle represents. */
	readonly attempt: number
	/**
	 * Adds a sibling unit to the run; returns its result promise.
	 *
	 * @remarks
	 * **Fire-and-track.** The spawned unit is routed through the same backing queue as every declared
	 * unit, so it runs (in FIFO wake order) and its result joins the run's ordered output after the
	 * declared units, in spawn order. The runner's `execute` method awaits the full transitive spawn
	 * closure (it tracks an outstanding-unit count, not a one-time snapshot), so a caller does not
	 * need to await the returned promise to make the sibling run.
	 *
	 * **Deadlock caveat.** On a runner with a bounded `concurrency` option, never apply the `await`
	 * operator to a promise from the `spawn` method inline within a handler: the handler holds a
	 * queue slot while it awaits, and if every slot is held by a handler awaiting its own spawn, no
	 * slot is free to run the spawns and the run deadlocks. The intended pattern is fan-out: call the
	 * `spawn` method for each sibling and return, letting the runner drain them.
	 *
	 * @param input - The sibling unit's work input
	 * @returns The sibling's result promise (it runs whether or not it is awaited)
	 */
	spawn(input: TInput): Promise<TResult>
	/**
	 * Aborts this unit by firing its `signal` field with the optional reason.
	 *
	 * @param reason - An optional abort reason carried on the signal
	 */
	abort(reason?: unknown): void
}

/**
 * Declares the construction options for a {@link FlowControllerInterface}, the bag its constructor
 * takes after the unit's positional `input` field.
 *
 * @remarks
 * - **Positional contract.** The `new FlowController(input, options)` expression: the
 *   {@link FlowRunnerInterface} builds one per attempt of each unit it dispatches (`id` option
 *   stays the same across a unit's attempts), and the handle requires every one of these.
 * - **Input outside the bag.** The `input` field is the unit's open work input, passed positionally
 *   rather than as an option, so this bag holds only validated fields (`id`, `abort`, `signal`,
 *   `spawn`, `attempt` options), each read one time.
 * - **Abort split.** The `signal` option is the queue attempt's signal, which any-combines the
 *   unit's own `abort` option, the runner-level abort, and the per-attempt timeout; the `abort`
 *   option is the unit's own handle and the source of truth for the `aborted` field and the
 *   `abort(reason)` call.
 * - **Spawn.** The `spawn` option is the runner's launch-a-sibling callback; it routes the sibling
 *   through the same queue (see {@link FlowControllerInterface.spawn} for the inline-await deadlock
 *   caveat).
 * - **Option resolution.** Construction resolves the bag through the `resolveOptionFields`
 *   function; the `FlowController` constructor rejects an invalid bag or field with a `SCHEDULE`
 *   {@link WorkflowError}.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value a unit resolves
 */
export interface FlowControllerOptions<TInput, TResult> {
	/** Holds the unit's identifier. */
	readonly id: string
	/**
	 * Holds the unit's own abort handle, the source of truth for the `aborted` field and the `abort`
	 * option.
	 */
	readonly abort: AbortInterface
	/** Holds the queue attempt's signal, which fires on the unit abort, the runner abort, or the timeout. */
	readonly signal: AbortSignal
	/** Launches a sibling unit through the same queue and resolves its result. */
	readonly spawn: (input: TInput) => Promise<TResult>
	/** Holds the one-based launch the handle represents. */
	readonly attempt: number
}

/**
 * Runs one unit's work, given its {@link FlowControllerInterface}.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value the handler resolves for a unit
 */
export type FlowHandler<TInput, TResult> = (
	controller: FlowControllerInterface<TInput, TResult>,
) => Promise<TResult> | TResult

/**
 * Declares the per-entry reliability overrides for one unit, resolved from the unit's input
 * through {@link FlowRunnerOptions.entries}.
 *
 * @remarks
 * The unit's `id` and `signal` fields stay owned by the `FlowRunner` class (it mints the id and
 * owns the per-unit abort), so only the two reliability knobs are exposed here. Each field
 * overrides the runner-level `retries` and `timeout` default for that one unit; an omitted field
 * falls back to the default. This is the per-unit slice of the backing queue's
 * `QueueEntryOptions` interface from the `@orkestrel/queue` package, surfaced as is; the queue
 * already resolves default to override.
 */
export interface FlowEntryOptions {
	readonly retries?: number
	readonly timeout?: number
}

/**
 * Declares the options for the `createFlowRunner` function.
 *
 * @remarks
 * - The `handler` option runs each unit's work against its {@link FlowControllerInterface};
 *   rejecting fails the unit (and, after retries are exhausted, fails the run).
 * - The `concurrency` option is the maximum units in flight at once, a positive safe integer.
 *   Default: the `1` value (ordered, one at a time).
 * - The `retries` option is the extra attempts per unit on failure (or a per-attempt timeout), a
 *   nonnegative safe integer. Default: the `0` value.
 * - The `timeout` option is the per-attempt deadline in milliseconds, an integer in the
 *   `0..2_147_483_647` range, where the `0` value disables the deadline. Default: the `0` value.
 * - The `entries` option holds per-entry `retries` and `timeout` overrides, resolved from each
 *   input; it falls back to the runner-level `retries` and `timeout` defaults.
 * - The `on` option is the reserved {@link EmitterHooks} key: initial listeners for the runner's
 *   {@link FlowRunnerEventMap}, wired at construction (for example, the `{ finish: (r) => log(r) }`
 *   signature).
 */
export interface FlowRunnerOptions<TInput, TResult> {
	readonly on?: EmitterHooks<FlowRunnerEventMap<TResult>>
	/** Holds the emitter's listener-error handler; a listener throw routes here, not to a domain event. */
	readonly error?: EmitterErrorHandler
	readonly handler: FlowHandler<TInput, TResult>
	readonly concurrency?: number
	readonly retries?: number
	readonly timeout?: number
	/** Resolves per-entry `retries` and `timeout` overrides from each input; falls back to the runner-level defaults. */
	readonly entries?: (input: TInput) => FlowEntryOptions
}

/**
 * Declares a runner over one flow: a flat, dynamic set of units, the declared inputs plus the
 * siblings they spawn, run through one bounded queue, with results ordered declared units first
 * and spawned units after.
 *
 * @remarks
 * One-shot: the `execute` method runs the unit set one time and resolves their results. A
 * `FlowRunner` class does not reimplement concurrency or retries; it composes the
 * `@orkestrel/queue` package's `Queue` class (the backpressure, retry, and timeout engine), routing
 * every unit (declared and spawned) through it so spawned work runs. The queue is the only retry
 * owner.
 *
 * Exposes a typed {@link FlowRunnerInterface.emitter} carrying its run lifecycle moments
 * ({@link FlowRunnerEventMap}) for fire-and-forget observers, alongside the eventual `execute`
 * result. Emitting is observation-only: every event fires after the relevant unit-launch, settle,
 * or drain transition, so a buggy observer cannot reorder or corrupt the one-shot, fail-fast,
 * spawn-tracking engine. The emitter isolates a listener throw and routes it to its `error` handler
 * (the `error` option), never the run. Subscribe through the `runner.emitter.on(...)` call.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value a unit resolves
 */
export interface FlowRunnerInterface<TInput, TResult> {
	readonly emitter: EmitterInterface<FlowRunnerEventMap<TResult>>
	/** Counts the units launched and not yet settled. */
	readonly count: number
	readonly stopped: boolean
	/**
	 * Reports whether the runner is paused (resumable, no further dispatch); rides the backing
	 * queue's own `paused` field.
	 */
	readonly paused: boolean
	/**
	 * Runs all `inputs` parameter, and anything they spawn, to completion and resolves their results
	 * in order.
	 *
	 * @remarks
	 * The declared inputs come first (in input order), then the spawned units (in spawn order).
	 * One-shot: a second call throws. **Fail-fast:** the first unit failure (after its retries)
	 * aborts every other in-flight and pending unit and rejects the run with that error; later
	 * failures are ignored. An empty `inputs` parameter resolves to the `[]` value.
	 *
	 * @param inputs - The declared units to run
	 * @returns The units' results, in order (declared first, then spawns)
	 */
	execute(inputs: readonly TInput[]): Promise<readonly TResult[]>
	/**
	 * Injects one more unit into a run already in flight, from outside any unit's handler.
	 *
	 * @remarks
	 * The live counterpart to the `FlowController.spawn` method: the seam through which a subscribed
	 * run offers a unit appended from outside any handler to the same execution substrate. Returns
	 * the `undefined` value synchronously, without throwing, when no `execute` call is in flight, or
	 * the run has already fully drained; the caller reads the `undefined` value as "not accepted".
	 * Otherwise the unit is routed through the same backing queue as a declared unit or a spawned
	 * sibling (the runner's outstanding-unit count gate keeps the in-flight `execute` call awaiting
	 * it) and emits the {@link FlowRunnerEventMap.spawn} event; its result promise resolves after the
	 * unit settles.
	 *
	 * @param input - The unit's work input
	 * @returns The unit's result promise, or the `undefined` value when no in-flight run can accept
	 * it
	 */
	spawn(input: TInput): Promise<TResult> | undefined
	/**
	 * Aborts every in-flight and pending unit and the backing queue, so a running `execute` call
	 * rejects.
	 *
	 * @param reason - An optional abort reason propagated to every unit's signal
	 * @returns The stable cleanup barrier
	 */
	abort(reason?: unknown): Promise<void>
	/**
	 * Suspends dispatch, resumable; idempotent.
	 *
	 * @remarks
	 * The backing queue holds the next dispatch while any in-flight unit finishes.
	 *
	 * @example
	 * ```ts
	 * runner.pause()
	 * runner.paused // true
	 * ```
	 */
	pause(): void
	/**
	 * Continues a paused runner; idempotent.
	 *
	 * @example
	 * ```ts
	 * runner.resume()
	 * runner.paused // false
	 * ```
	 */
	resume(): void
	/**
	 * Ends the runner permanently without dispatching a further unit; idempotent.
	 *
	 * @remarks
	 * Every already-in-flight unit runs to completion and settles normally. A never-dispatched
	 * (still-pending) unit is rejected by the backing queue and is not recorded as a failure, so
	 * it never trips fail-fast, while a genuine in-flight failure still does. The `execute`
	 * promise resolves rather than rejects after every unit has settled, with whatever results
	 * completed.
	 *
	 * @returns The stable cleanup barrier
	 *
	 * @example
	 * ```ts
	 * const runner = createFlowRunner({ handler: (c) => c.input, concurrency: 1 })
	 * const results = runner.execute([1, 2, 3])
	 * runner.stop() // the in-flight unit finishes; the rest are dropped
	 * await results // resolves with whatever settled, never rejects
	 * ```
	 */
	stop(): Promise<void>
	/**
	 * Tears the runner down, awaiting backing-queue cleanup before destroying the emitter last.
	 *
	 * @returns The stable teardown barrier
	 */
	destroy(): Promise<void>
}

// === Host operation

/** Arms one host operation and returns its abort closure. */
export type HostOperationFunction = (
	complete: () => void,
	fail: (error: unknown) => void,
) => () => void

/** Exposes the settlement of one owned host operation. */
export interface HostOperationInterface {
	readonly promise: Promise<void>
}

/** Declares the options for one owned host operation. */
export interface HostOperationOptions {
	/** Carries the signal whose abort aborts the owned host operation. */
	readonly signal?: AbortSignal
}
