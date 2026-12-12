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
 * Pure JSON data that a user interface (UI) or a large language model (LLM) authors and the definition contract admits. `id` is the
 * positional identity within its phase; `name` is the human label; `description` is optional
 * prose. `behavior` is a registry key that {@link WorkflowRunnerInterface} resolves against
 * {@link WorkflowRunnerOptions.functions} at dispatch. An omitted `behavior` is the deliberate
 * no-op form and completes with JSON `null`; an unresolved present name keeps the tree
 * inspectable and refuses admission.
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
	 * The workflow owns every attempt: `ATTEMPT_SETTLEMENTS` decides a retry from it, and the
	 * substrate queue never retries. Default: no extra attempts. Persisted in a
	 * {@link TaskSnapshot}.
	 */
	readonly retries?: number
	/**
	 * Sets the per-attempt deadline in milliseconds, an integer from `1` through `MAX_TIMEOUT_MS`.
	 *
	 * @remarks
	 * `MAX_TIMEOUT_MS` is the `@orkestrel/timeout` constant, and every millisecond bound in this
	 * contract shares it. The workflow arms the deadline with `@orkestrel/timeout`; the substrate queue runs each
	 * attempt with no deadline of its own. Default: no deadline. Persisted in a
	 * {@link TaskSnapshot}.
	 */
	readonly timeout?: number
}

/**
 * Represents the serializable definition of one phase: its identity, its ordered tasks, an
 * optional resource throttle, and an optional `bail` override of the workflow policy.
 *
 * @remarks
 * Pure JSON data. `tasks` run concurrently. `concurrency` caps the tasks in flight at once (a
 * positive safe integer); default: unbounded. `bail` overrides the workflow failure
 * policy for this phase (`phase.bail ?? workflow.bail`).
 */
export interface PhaseDefinition {
	readonly id: string
	readonly name: string
	readonly description?: string
	readonly tasks: readonly TaskDefinition[]
	/** Caps the tasks in flight at once, a positive safe integer. Default: unbounded. */
	readonly concurrency?: number
	/** Sets the phase failure policy. Default: the workflow `bail`. */
	readonly bail?: boolean
}

/**
 * Represents the serializable definition of a whole workflow: its identity, its ordered
 * phases, and the `bail` failure policy.
 *
 * @remarks
 * Pure JSON data: the root a UI or an LLM authors. `phases` run in order. `bail` is the failure
 * policy: `false` records a failed task as data and still completes the workflow; `true`
 * propagates `failed` from the first failed task to the whole workflow. Default: `false`.
 */
export interface WorkflowDefinition {
	readonly id: string
	readonly name: string
	readonly description?: string
	readonly phases: readonly PhaseDefinition[]
	/** Sets the failure policy: `false` records a failed task and completes the workflow; `true` stops on the first failure. */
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
 * `id` is unique within one complete activity report, `name` is the human-readable label, and
 * `started` is a finite non-negative reporter timestamp.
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
 * `progress` and an optional `total` are finite non-negative numbers; when `total` is present it
 * is at least `progress`. `message` is optional observer-facing text.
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
 * Default: an omitted collection is empty. `note` describes the frame while `progress.message` describes the progress value. Omitted
 * `progress` clears the previous aggregate progress.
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
 * Mirrors the identity fields of {@link TaskDefinition}; never `behavior`, `retries`, `timeout`,
 * or `id`. Every field is optional; an omitted field is left unchanged.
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
 * Mirrors the identity, throttle, and policy fields of {@link PhaseDefinition}; never `id` or
 * `tasks`. Every field is optional; an omitted field is left unchanged.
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
 * - `TRANSITION`: `TASK_TRANSITIONS` refused an event, or `RUN_ADMISSIONS` refused a tree that
 *   is running, terminal, destroyed, or carries an unresolved behavior.
 * - `RESTORE`: a stored snapshot or journal entry failed admission, or replay met an entry the
 *   transition table refuses.
 * - `MUTATION`: a gated structural or patch edit was refused.
 * - `SCHEDULE`: work that cannot be scheduled: a refused definition, a tree with no task, a
 *   malformed factory option, or a bound, a `concurrency`, or a silence window out of range.
 * - `INVARIANT`: an internal invariant did not hold, including a table that fails to settle
 *   when {@link LifecycleInterface} is constructed, or a store method received an argument
 *   outside its declared type.
 * - `CLAIM`: a journal entry's id was already stored, so another writer holds the run, or a
 *   settled run of the same workflow id still holds its rows.
 * - `STORAGE`: a store read or write failed for a reason other than a lost claim; `cause` holds
 *   the original error, so no database or queue error crosses the package boundary unwrapped.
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
 * `code` is the {@link WorkflowErrorCode} a `catch` branches on; `context` names the node or the
 * parameter at fault, and a refusal carrying several faults lists them under `faults`.
 */
export interface WorkflowErrorOptions {
	readonly code: WorkflowErrorCode
	/** Holds the foreign error the runtime wraps, which `error.cause` then returns unchanged. */
	readonly cause?: unknown
	readonly context?: Readonly<Record<string, unknown>>
}

// === Lifecycle vocabulary

/**
 * Names the lifecycle vocabulary every level draws from: `pending` before it runs, `running`
 * while in flight, then one of the terminal states `completed`, `failed`, `skipped`, or
 * `stopped`.
 *
 * @remarks
 * `skipped` means deliberately not run and `stopped` means ended early. Only `completed` and
 * `failed` box an outcome in a {@link TaskResult}.
 */
export type LifecycleStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'stopped'

/**
 * Names the events a task takes through `TASK_TRANSITIONS`: `start` launches an attempt,
 * `complete` and `fail` settle a running task, `skip` and `stop` end it without an outcome.
 */
export type LifecycleEvent = 'start' | 'complete' | 'fail' | 'skip' | 'stop'

/**
 * Represents one phase's contribution to the workflow presence fold: its
 * {@link LifecycleStatus} paired with the effective `bail` policy it runs under.
 *
 * @remarks
 * A `failed` phase sets {@link WorkflowPresence.halted} only when its `bail` is `true`; a
 * `failed` phase whose `bail` is `false` counts toward {@link WorkflowPresence.completed}.
 */
export interface PhaseDerivation {
	/** Holds the phase's effective lifecycle status. */
	readonly status: LifecycleStatus
	readonly bail: boolean
}

// === Logic

/**
 * Represents the subject `TASK_TRANSITIONS` reads: the task's current status, the requested
 * event, and whether an attempt remains.
 *
 * @remarks
 * `retryable` is `attempts < retries + 1`, computed before the subject is built.
 */
export interface TransitionSubject {
	readonly from: LifecycleStatus
	readonly event: LifecycleEvent
	readonly retryable: boolean
}

/**
 * Represents the answer of `TASK_TRANSITIONS` for one {@link TransitionSubject}.
 *
 * @remarks
 * `accepted` is `false` for a refused event, whose `to` equals the subject's `from`. `rule` is
 * the id of the rule that matched, which resolves against {@link LifecycleInterface.definitions}.
 */
export interface TransitionResult {
	readonly accepted: boolean
	readonly to: LifecycleStatus
	readonly rule: string
}

/**
 * Represents which statuses a phase's tasks hold, the subject `STATUS_DERIVATIONS` reads for a
 * phase.
 *
 * @remarks
 * Each flag says whether at least one task holds that state, never how many do: `started` (a
 * task left `pending`), `open` (a task is not terminal), `failed`, `stopped`, and `completed`.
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
 * Represents which statuses a workflow's phases hold, the subject `STATUS_DERIVATIONS` reads for
 * a workflow.
 *
 * @remarks
 * Each flag says whether at least one phase holds that state: `halted` (a phase `failed` under
 * `bail: true`), `started`, `open`, `stopped`, and `completed` (a phase `completed`, or `failed`
 * under `bail: false`). A forced override wins over the derived status and is never part of
 * the subject.
 */
export interface WorkflowPresence {
	readonly level: 'workflow'
	readonly halted: boolean
	readonly started: boolean
	readonly open: boolean
	readonly stopped: boolean
	readonly completed: boolean
}

/** Represents the answer of `STATUS_DERIVATIONS` for one presence subject. */
export interface DerivationResult {
	readonly status: LifecycleStatus
	readonly rule: string
}

/** Names whether a tree can enter a run, the `tree` axis of `RUN_ADMISSIONS`. */
export type RunReadiness = 'ready' | 'empty' | 'unresolved' | 'running' | 'terminal' | 'destroyed'

/**
 * Names the outcome of the opening journal claim: `claimed` (this writer stored the entry),
 * `lost` (another writer holds the id), or `unknown` (the write stayed unknown after a read).
 */
export type RunClaim = 'claimed' | 'lost' | 'unknown'

/**
 * Represents the subject `RUN_ADMISSIONS` reads before a run dispatches its first task.
 *
 * @remarks
 * `valid` reports whether the run `timeout` and every bound of a node that can still run are in
 * range; `aborted` reports whether a run bound fired before dispatch.
 */
export interface AdmissionSubject {
	readonly tree: RunReadiness
	readonly valid: boolean
	readonly claim: RunClaim
	readonly aborted: boolean
}

/**
 * Represents the answer of `RUN_ADMISSIONS` for one {@link AdmissionSubject}.
 *
 * @remarks
 * A refused run carries the `code` the runner rejects with. An admitted run with `stopped` set
 * settles `stopped` before any dispatch.
 */
export interface AdmissionResult {
	readonly admitted: boolean
	readonly stopped: boolean
	readonly code?: WorkflowErrorCode
	readonly rule: string
}

/**
 * Represents the subject `ATTEMPT_SETTLEMENTS` reads when one attempt ends.
 *
 * @remarks
 * `aborted` reports a genuine abort (a run bound, a task `stop` or `skip`, or a sibling
 * failure under `bail`); `expired` reports the attempt deadline; `rejected` reports that the
 * handler threw or rejected; `retryable` is `attempts < retries + 1`. The runner reads each flag from its own
 * handles, never from the identity of a thrown error.
 */
export interface SettlementSubject {
	readonly aborted: boolean
	readonly expired: boolean
	readonly rejected: boolean
	readonly retryable: boolean
}

/**
 * Represents the answer of `ATTEMPT_SETTLEMENTS`: the event the task takes next, with the
 * failure origin a `fail` records.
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
 * Construction evaluates `TASK_TRANSITIONS`, `STATUS_DERIVATIONS`, `RUN_ADMISSIONS`, and
 * `ATTEMPT_SETTLEMENTS` over each table's finite reachable domain through a logical reasoner,
 * and fails closed: a result with `success` false, a refusal, or a subject with other than one
 * `met` rule throws an `INVARIANT` {@link WorkflowError} carrying the refusals. Each method is
 * total over its subject domain and synchronous.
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
 * Declares the options for `createLifecycle`.
 *
 * @remarks
 * `reason` is a borrowed engine with a logical reasoner registered. Default: construction
 * builds and destroys its own `createReason({ reasoners: [createLogicalReasoner()], bail: false })`.
 */
export interface LifecycleOptions {
	readonly reason?: ReasonInterface
}

// === Task result

/**
 * Names where a task failure arose.
 *
 * @remarks
 * - `handler`: the task's {@link WorkflowFunction} threw or rejected, or its `behavior` had no
 *   registered handler.
 * - `timeout`: the per-attempt deadline expired on the final attempt.
 * - `recovery`: `restore` found the task `running` with no attempt left.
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
 * `result` is present exactly when `status` is `completed` (a `Success`) or `failed` (a
 * `Failure`). `timestamp` is when the result was created, in milliseconds since the epoch.
 */
export interface TaskResult {
	readonly task: TaskContext
	readonly phase: PhaseContext
	readonly workflow: WorkflowContext
	/** Holds the task's lifecycle status when the result was recorded. */
	readonly status: LifecycleStatus
	/** Holds the boxed outcome: present for `completed` and `failed`, absent otherwise. */
	readonly result?: Result<JSONValue, TaskFailure>
	readonly timestamp: number
}

// === Snapshots

/**
 * Represents a JSON-serializable snapshot of one task's state.
 *
 * @remarks
 * `result` is present after the task settled with an outcome. `metadata` is the open consumer
 * bag. `behavior`, `retries`, and `timeout` are the declarative settings the task carries.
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
	/** Records the per-attempt deadline (`1..MAX_TIMEOUT_MS`). Default: none. */
	readonly timeout?: number
	/** Holds the task's activity: pending omits it; running, completed, and failed require it. */
	readonly activity?: TaskActivity
}

/**
 * Represents a JSON-serializable snapshot of one phase's state.
 *
 * @remarks
 * `status` is the effective status. `override` is the forced status a whole-phase `skip` or
 * `stop` left, present only while one is in force. `bail` and `concurrency` are the effective
 * policy and throttle the phase runs under.
 */
export interface PhaseSnapshot {
	readonly id: string
	readonly name: string
	readonly description?: string
	/** Holds the phase's effective lifecycle status. */
	readonly status: LifecycleStatus
	/** Records the forced status of a whole-phase `skip` or `stop`; present only while in force. */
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
 * The snapshot is a cache of the journal fold: `sequence` names the last {@link WorkflowEntry} it
 * folds, so recovery replays only the entries after it, and a stale snapshot costs replay time,
 * never correctness. `override` records a whole-workflow `skip` or `stop`, or the vacuous
 * `completed` of a task-free tree. `paused` records the dispatch gate the `pause` and `resume`
 * entries fold, so a recovered run restores paused. `created` and `updated` are milliseconds
 * since the epoch.
 */
export interface WorkflowSnapshot {
	readonly id: string
	readonly name: string
	readonly description?: string
	/** Holds the workflow's effective lifecycle status. */
	readonly status: LifecycleStatus
	/** Records a whole-workflow `skip`, `stop`, or vacuous `completed`; omitted when derived. */
	readonly override?: LifecycleStatus
	/** Records the failure policy the workflow runs under. */
	readonly bail: boolean
	/** Records whether the dispatch gate is closed. */
	readonly paused: boolean
	readonly phases: readonly PhaseSnapshot[]
	/** Names the last journal sequence this snapshot folds; `0` for the opening entry. */
	readonly sequence: number
	readonly created: number
	readonly updated: number
}

// === Journal and stores

/**
 * Names what one journal entry records.
 *
 * @remarks
 * `execute` claims the run and carries its initial snapshot; a {@link LifecycleEvent} records a task
 * transition or a forced phase or workflow status; `add`, `remove`, `move`, and `update` record a
 * structural edit; `pause` and `resume` record the workflow dispatch gate and take `path: []`
 * only, because phase and task gates are never journaled; `restore` claims the run again when
 * {@link WorkflowRunnerInterface.restore} restores it.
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
 * - `id` is `run`, a colon, and `sequence` zero-padded to a fixed width, the one-column primary
 *   key whose insert-only write is the ownership claim.
 * - `run` is the workflow id: the run id is the workflow id.
 * - `rule` is the id of the table rule that accepted the event, absent for a structural edit, a
 *   gate, an opening or recovery claim, and a `stop` or `skip` status a caller forced.
 * - `owner` is the writer's token, so a writer that saw an unknown outcome recognizes its own
 *   stored entry after a read.
 * - `timestamp` is when the entry was created, in milliseconds since the epoch.
 * - `path` holds the ids from the workflow down to the node the event targets: empty for the
 *   workflow, one id for a phase, two for a task. A `pause` or `resume` entry takes `path: []`
 *   only; phase and task gates are never journaled.
 * - `attempt` comes with a task `start`; `result` with a task `complete` or `fail`; `snapshot`
 *   with `execute`; `definition` and `index` with `add`; `index` with `move`; `patch` with `update`.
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
 * fills `id`, `run`, `sequence`, `owner`, and `timestamp`.
 */
export type WorkflowEntryInput = Omit<
	WorkflowEntry,
	'id' | 'run' | 'sequence' | 'owner' | 'timestamp'
>

/**
 * Represents one row of the journal table: the key columns beside the whole
 * {@link WorkflowEntry} held as one opaque JSON column, read back as `unknown` and admitted on
 * load.
 */
export interface WorkflowEntryRow {
	readonly id: string
	readonly run: string
	readonly sequence: number
	/** Holds the whole entry as one opaque JSON value, admitted through its contract on load. */
	readonly entry: unknown
}

/**
 * Represents one row of the snapshot table: a workflow `id` plus its {@link WorkflowSnapshot}
 * held as one opaque JSON column, read back as `unknown` and admitted on `get`.
 */
export interface WorkflowSnapshotRow {
	readonly id: string
	/** Holds the whole snapshot as one opaque JSON value, admitted through its contract on `get`. */
	readonly snapshot: unknown
}

/**
 * Declares the point-access cache of {@link WorkflowSnapshot} values keyed by workflow id.
 *
 * @remarks
 * Every primitive is async. The snapshot carries its own id, so `set` takes no separate key. A
 * stored value that fails admission, or whose own id differs from the requested key, rejects
 * with a `RESTORE` {@link WorkflowError}, so a corrupt row stays distinct from an absent one.
 *
 * The run id is the workflow id, so one row caches one run. A settled run's snapshot row stays
 * as history beside its journal rows; a caller reuses the id only after `journal.remove(id)` and
 * `snapshots.delete(id)`.
 */
export interface WorkflowSnapshotStoreInterface {
	/**
	 * Resolves the stored snapshot for `id`, or `undefined` when none is stored.
	 *
	 * @param id - The workflow id to resolve
	 * @returns The admitted snapshot, or `undefined` when absent
	 */
	get(id: string): Promise<WorkflowSnapshot | undefined>
	/**
	 * Inserts or replaces a snapshot under its own `id`.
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
 * The run id is the workflow id. Every stored entry passes admission on `load`, and a corrupt
 * entry rejects with `RESTORE`.
 */
export interface WorkflowJournalStoreInterface {
	/**
	 * Inserts one entry under its own `id`, never replacing a stored entry.
	 *
	 * @remarks
	 * A stored id rejects with a `CLAIM` {@link WorkflowError}: another writer holds the run, or a
	 * settled run of the same workflow id kept its rows as history, so a second `execute` of a
	 * stored workflow id rejects `CLAIM`. Any other rejection leaves the claim unknown, and the
	 * writer reads the run before it retries.
	 *
	 * @param entry - The entry to append
	 */
	save(entry: WorkflowEntry): Promise<void>
	/**
	 * Lists the entries of one run in ascending `sequence`, from the first sequence past `after`.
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
	 * after `journal.remove(id)` and `snapshots.delete(id)`.
	 *
	 * @param run - The run id, which is the workflow id, to drop
	 */
	remove(run: string): Promise<void>
	/** Drops every entry of every run. */
	clear(): Promise<void>
}

/**
 * Represents the table schema `WORKFLOW_TABLES` declares: the journal `entries`, the snapshot
 * cache `snapshots`, and the run queue's pending-work index `jobs`.
 *
 * @remarks
 * Each column is a `@orkestrel/contract` shape, so `DatabaseInterface.table` types each handle.
 * The `jobs` columns match `StoredEntry<string>` from `@orkestrel/queue`, whose `input` is the run
 * id.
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
 * Declares the options for `createWorkflowStorage`.
 *
 * @remarks
 * `database` is the injected database, created over `WORKFLOW_TABLES` on any driver; the stores
 * own no driver.
 */
export interface WorkflowStorageOptions {
	readonly database: DatabaseInterface<WorkflowTableMap>
}

/**
 * Represents the three stores a durable runner composes, bound to one database by
 * `createWorkflowStorage` or assembled from in-memory stores.
 *
 * @remarks
 * `journal` is the record of truth; `snapshots` is the cache of its fold; `jobs` is the run
 * queue's outstanding-only index, saved on admission and removed on settle.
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
 * `start` fires when the workflow begins; `complete` when it derives `completed`; `fail` when a
 * phase fails under `bail` (carrying the failing {@link TaskResult}); `pause` and `resume` when its
 * runtime gate closes and opens; `skip` and `stop` when a status is forced; `add`, `remove`,
 * `move`, and `update` after an accepted edit; `destroy` when {@link WorkflowInterface.destroy}
 * tears the tree down, before the emitters are destroyed.
 */
export type WorkflowEventMap = {
	/** Signals that the workflow began, carrying its `id`. */
	readonly start: readonly [id: string]
	/** Signals that the workflow derived `completed`. */
	readonly complete: readonly []
	/** Signals that a phase failed under `bail`, carrying the failing task's result. */
	readonly fail: readonly [result: TaskResult]
	/** Signals that the workflow's runtime gate closed. */
	readonly pause: readonly []
	/** Signals that the workflow's runtime gate opened. */
	readonly resume: readonly []
	/** Signals that the workflow was forced to `skipped`. */
	readonly skip: readonly []
	/** Signals that the workflow was forced to `stopped`. */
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
	/** Signals that the phase began, carrying its `id`. */
	readonly start: readonly [id: string]
	/** Signals that the phase derived `completed`. */
	readonly complete: readonly []
	/** Signals that the phase derived `failed` after a task failure, carrying the failing task's result. */
	readonly fail: readonly [result: TaskResult]
	/** Signals that the phase's runtime gate closed. */
	readonly pause: readonly []
	/** Signals that the phase's runtime gate opened. */
	readonly resume: readonly []
	/** Signals that the phase was forced to `skipped`. */
	readonly skip: readonly []
	/** Signals that the phase was forced to `stopped`. */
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
 * `start` fires for every launched attempt; `complete` and `fail` carry the recorded
 * {@link TaskResult}; `report` and `pulse` carry the current activity; `silence` fires when
 * {@link TaskInterface.lapse} records a silence window that elapsed with no report or pulse.
 */
export type TaskEventMap = {
	/** Signals that an attempt began, carrying the task `id`. */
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
 * `on` wires initial {@link TaskEventMap} listeners; `metadata` is the open consumer bag carried
 * into the {@link TaskSnapshot}; `silence` overrides the workflow silence window
 * (`1..MAX_TIMEOUT_MS`), which the runner arms with `@orkestrel/timeout`.
 */
export interface TaskOptions {
	readonly on?: EmitterHooks<TaskEventMap>
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	/** Holds an open consumer bag, stored and snapshotted and never interpreted by the workflow. */
	readonly metadata?: JSONRecord
	/** Sets this task's silence window (`1..MAX_TIMEOUT_MS`) over the workflow default. */
	readonly silence?: number
}

/**
 * Declares the runtime options for one {@link PhaseInterface}.
 *
 * @remarks
 * `on` wires initial {@link PhaseEventMap} listeners; `tasks` keys per-task {@link TaskOptions}
 * by task `id`.
 */
export interface PhaseOptions {
	readonly on?: EmitterHooks<PhaseEventMap>
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	/** Holds the per-task {@link TaskOptions}, keyed by the task's `id`. */
	readonly tasks?: Readonly<Record<string, TaskOptions>>
}

/**
 * Declares the runtime options for a {@link WorkflowInterface}, the root `createWorkflow`
 * accepts.
 *
 * @remarks
 * - `on` wires initial {@link WorkflowEventMap} listeners; `error` handles listener throws.
 * - `bail` overrides the definition's failure policy. Default: `DEFAULT_BAIL` on a fresh build;
 *   a restore reads it from the snapshot.
 * - `phases` keys per-phase {@link PhaseOptions} by phase `id`.
 * - `silence` sets the default silence window (`1..MAX_TIMEOUT_MS`).
 * - `lifecycle` is the shared {@link LifecycleInterface} every node decides through. Default: the
 *   tree builds its own.
 * - `now` is the one clock every node of the tree reads, in milliseconds since the epoch. It
 *   stamps each result `timestamp`, each activity `updated`, and each snapshot `updated`.
 *   Default: `Date.now`, applied by `createWorkflow`; pass a fixed function to replay a tree
 *   deterministically.
 */
export interface WorkflowOptions {
	readonly on?: EmitterHooks<WorkflowEventMap>
	/** Sets the failure policy the live tree applies. */
	readonly bail?: boolean
	/** Holds the emitter's listener-error handler. */
	readonly error?: EmitterErrorHandler
	/** Holds the per-phase {@link PhaseOptions}, keyed by the phase's `id`. */
	readonly phases?: Readonly<Record<string, PhaseOptions>>
	/** Sets the default silence window (`1..MAX_TIMEOUT_MS`). */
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
 * Construction wiring `createWorkflow` owns and a consumer never writes:
 * `new Workflow(snapshot, mount)`. The factory applies the defaults (`lifecycle`: a built
 * evaluator, `now`: `Date.now`) so the class reads no host global and builds no evaluator of its
 * own.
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
 * Construction wiring a {@link WorkflowInterface} owns and a consumer never writes:
 * `new Phase(snapshot, mount)`. `escalate` is the upward step of the cascade; `options` is the
 * consumer's {@link PhaseOptions}, read once; `bail` overrides the snapshot's per-phase `bail`;
 * `silence` is the workflow default window handed to each task; `lifecycle` is the tree's shared
 * evaluator; `now` is the tree's one clock. Construction resolves the bag through `resolveOptionFields`. The `Phase`
 * constructor rejects an invalid bag or field with a `SCHEDULE` {@link WorkflowError} and two
 * tasks that share one id with a `MUTATION` {@link WorkflowError}.
 */
export interface PhaseMountOptions {
	/** Holds the live parent {@link WorkflowInterface}. */
	readonly workflow: WorkflowInterface
	/** Holds the cascade step the phase calls after it re-derives. */
	readonly escalate: () => void
	/** Holds the consumer's {@link PhaseOptions} for this phase, read once. */
	readonly options?: PhaseOptions
	/** Overrides the snapshot's persisted per-phase `bail`. */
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
 * `new Task(snapshot, mount)`: the snapshot carries the task's identity and its whole restore
 * state. `escalate` is the upward step of the cascade; `options` is the consumer's
 * {@link TaskOptions}, read once, whose `metadata` wins over the snapshot's; `silence` is the
 * workflow default window; `lifecycle` is the tree's shared evaluator; `now` is the tree's one
 * clock. Construction resolves the
 * bag through `resolveOptionFields`. The `Task` constructor rejects an invalid bag or field with
 * a `SCHEDULE` {@link WorkflowError}, effective metadata that cannot be read or cloned with a
 * `RESTORE` {@link WorkflowError}, and a malformed `snapshot.activity` with a `MUTATION`
 * {@link WorkflowError}.
 */
export interface TaskMountOptions {
	/** Holds the live parent {@link PhaseInterface}, whose `context` and `workflow` carry lineage. */
	readonly phase: PhaseInterface
	/** Holds the cascade step the task calls after its own event. */
	readonly escalate: () => void
	/** Holds the consumer's {@link TaskOptions} for this task, read once. */
	readonly options?: TaskOptions
	/** Sets the workflow default silence window that `options.silence` overrides. */
	readonly silence?: number
	/** Holds the tree's shared evaluator. */
	readonly lifecycle: LifecycleInterface
	/** Holds the tree's one clock. */
	readonly now: () => number
}

// === Entity interfaces

/**
 * Declares the live leaf state machine for one {@link TaskDefinition}: an observable task whose
 * {@link LifecycleStatus} advances only through `TASK_TRANSITIONS`.
 *
 * @remarks
 * - **State machine.** Each transition asks {@link LifecycleInterface.transition}; a refused event
 *   throws a `TRANSITION` {@link WorkflowError} and leaves the status unchanged.
 * - **Runtime state.** `paused` and `silent` are runtime-only and never persisted. The task holds
 *   no signal, timer, or handler: the runner owns the attempt signal, the deadline, the silence
 *   timer, and the resolved handler, and drives this entity through its methods.
 * - **Observable.** The owned `emitter` fires after each state change.
 */
export interface TaskInterface {
	readonly emitter: EmitterInterface<TaskEventMap>
	readonly id: string
	readonly name: string
	/** Holds this task's prose, or `undefined` when none was declared. */
	readonly description: string | undefined
	readonly context: TaskContext
	readonly phase: PhaseInterface
	readonly workflow: WorkflowInterface
	/** Holds this task's lifecycle status, set by its own transitions. */
	readonly status: LifecycleStatus
	/** Counts the launches already consumed; zero while fresh and one-based after launch. */
	readonly attempts: number
	/** Holds the recorded outcome after the task settled with one, else `undefined`. */
	readonly result: TaskResult | undefined
	/** Names the behavior registry key, or `undefined` for the no-op form. */
	readonly behavior: string | undefined
	/** Holds the extra attempts after the first on failure; `undefined` means none. */
	readonly retries: number | undefined
	/** Holds the per-attempt deadline in milliseconds; `undefined` means no deadline. */
	readonly timeout: number | undefined
	/** Holds the activity the reporter committed most recently, absent while pending. */
	readonly activity: TaskActivity | undefined
	/** Holds the effective silence window, or `undefined` when neither level sets one. */
	readonly silence: number | undefined
	/** Reports whether the current silence window elapsed with no report or pulse. */
	readonly silent: boolean
	/** Reports whether this task's cooperative gate is paused. */
	readonly paused: boolean
	/** Launches the next attempt, from `pending` or from a retrying `running`, and emits `start`. */
	start(): void
	/**
	 * Settles this running task as `completed`, boxing its value as a `Success`.
	 *
	 * @param value - The JSON value the handler produced
	 * @throws Thrown when `value` is not plain JSON data, as a `MUTATION` {@link WorkflowError}
	 */
	complete(value: JSONValue): void
	/**
	 * Settles this running task as `failed`, boxing a normalized failure as a `Failure`.
	 *
	 * @param error - The normalized {@link TaskFailure} to persist
	 */
	fail(error: TaskFailure): void
	/** Moves this task to `skipped` and emits `skip`. */
	skip(): void
	/** Moves this task to `stopped` and emits `stop`, so a driving runner aborts its attempt. */
	stop(): void
	/**
	 * Replaces the complete observable activity of this running task and clears `silent`.
	 *
	 * @param input - The complete operations, progress, and constraints replacement
	 * @returns The accepted frame; `MUTATION` for invalid input or `TRANSITION` when not running
	 */
	report(input: TaskActivityInput): Result<TaskActivity, WorkflowError>
	/**
	 * Confirms liveness without replacing the activity, and clears `silent`.
	 *
	 * @returns True if the pulse was committed while the task is running; false otherwise
	 */
	pulse(): boolean
	/**
	 * Records that the runner's silence window elapsed with no report or pulse, sets `silent`, and
	 * emits `silence`.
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
	 * @throws Thrown when the task is not `pending` or the patch is refused, as a `MUTATION` {@link WorkflowError}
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
 * whose status `STATUS_DERIVATIONS` derives from its tasks' presence, unless an override is in
 * force.
 *
 * @remarks
 * - **Derived status.** The phase folds its tasks into a {@link PhasePresence} and asks
 *   {@link LifecycleInterface.derive}; a change emits.
 * - **Override.** `skip` and `stop` force the status; the override survives a snapshot.
 * - **Runtime gate.** `paused` is runtime-only and never persisted; a driving runner pauses the
 *   phase queue on `pause` and resumes it on `resume`.
 * - **Edits.** `add` mints and inserts a task; while `running`, only a pure append is accepted.
 */
export interface PhaseInterface {
	readonly emitter: EmitterInterface<PhaseEventMap>
	readonly id: string
	readonly name: string
	/** Holds this phase's prose, or `undefined` when none was declared. */
	readonly description: string | undefined
	readonly context: PhaseContext
	readonly workflow: WorkflowInterface
	/** Holds this phase's effective lifecycle status. */
	readonly status: LifecycleStatus
	/** Reports the effective failure policy (`phase.bail ?? workflow.bail`). */
	readonly bail: boolean
	/** Caps the tasks in flight at once. Default: unbounded, reported as `undefined`. */
	readonly concurrency: number | undefined
	/** Reports whether the phase gate is paused; runtime-only. */
	readonly paused: boolean
	readonly tasks: TaskManagerInterface
	/** Looks up one live task by its `id`. */
	task(id: string): TaskInterface | undefined
	/** Lists the settled tasks' results in positional order. */
	results(): readonly TaskResult[]
	/** Forces this phase to `skipped`; a no-op after the status is terminal. */
	skip(): void
	/** Forces this phase to `stopped`; a no-op after the status is terminal. */
	stop(): void
	/** Closes the phase gate; a no-op when paused or terminal. */
	pause(): void
	/** Opens the phase gate; a no-op unless paused. */
	resume(): void
	/**
	 * Mints a live task from `definition` and inserts it into this phase.
	 *
	 * @remarks
	 * While `pending`, any valid `index` is accepted; while `running`, only a pure append; while
	 * terminal, never. A `pending` phase that sits before its workflow's pending suffix (a later
	 * phase already ran) or whose workflow is terminal refuses every insertion, because its
	 * position is fixed. A duplicate id or a definition the task contract refuses is a `MUTATION`
	 * failure whose `context.faults` lists every fault.
	 *
	 * @param definition - The {@link TaskDefinition} to mint a live task from
	 * @param index - The insertion position. Default: the end
	 * @returns A {@link Result} boxing the inserted task, or a `MUTATION` failure
	 */
	add(definition: TaskDefinition, index?: number): Result<TaskInterface, WorkflowError>
	/**
	 * Removes the pending task `id`; accepted only while this phase is `pending`.
	 *
	 * @param id - The task id to remove
	 * @returns A {@link Result} boxing the removed task, or a `MUTATION` failure
	 */
	remove(id: string): Result<TaskInterface, WorkflowError>
	/**
	 * Repositions the pending task `id`; accepted only while this phase is `pending`.
	 *
	 * @param id - The task id to move
	 * @param index - The destination position
	 * @returns A {@link Result} boxing the moved task, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<TaskInterface, WorkflowError>
	/**
	 * Applies a validated patch to the pending task `id`; accepted only while this phase is `pending`.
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
	 * @throws Thrown when the phase is not `pending` or the patch is refused, as a `MUTATION` {@link WorkflowError}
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
 * root whose status `STATUS_DERIVATIONS` derives from its phases' presence under `bail`, unless
 * an override is in force.
 *
 * @remarks
 * - **Derived status.** The workflow folds its phases' {@link PhaseDerivation} values into a
 *   {@link WorkflowPresence} and asks {@link LifecycleInterface.derive}.
 * - **Override.** `skip` and `stop` force the status; `complete` forces only a task-free pending
 *   tree. The override survives a snapshot.
 * - **Gate and teardown.** `destroyed` is runtime-only and never persisted. The workflow holds
 *   no signal: `destroy` emits `destroy` so a driving runner aborts its work in flight.
 * - **Edits.** `add`, `remove`, `move`, and `update` accept only positions within the pending
 *   suffix, the contiguous trailing run of `pending` phases.
 */
export interface WorkflowInterface {
	readonly emitter: EmitterInterface<WorkflowEventMap>
	readonly id: string
	readonly name: string
	/** Holds this workflow's prose, or `undefined` when none was declared. */
	readonly description: string | undefined
	readonly context: WorkflowContext
	readonly bail: boolean
	/** Holds this workflow's effective lifecycle status. */
	readonly status: LifecycleStatus
	readonly phases: PhaseManagerInterface
	/** Reports whether the workflow gate is paused; carried in the {@link WorkflowSnapshot}. */
	readonly paused: boolean
	/** Reports whether {@link WorkflowInterface.destroy} tore this workflow down; runtime-only. */
	readonly destroyed: boolean
	/** Looks up one live phase by its `id`. */
	phase(id: string): PhaseInterface | undefined
	/** Lists every settled task's result across all phases, in positional order. */
	results(): readonly TaskResult[]
	/** Forces this workflow to `skipped`; a no-op after the status is terminal. */
	skip(): void
	/** Forces this workflow to `stopped`; a no-op after the status is terminal. */
	stop(): void
	/** Forces a pending, task-free workflow to `completed`; a no-op otherwise. */
	complete(): void
	/**
	 * Closes the workflow gate; a no-op when paused, terminal, or destroyed.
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
	 * Opens the workflow gate; a no-op unless paused.
	 *
	 * @example
	 * ```ts
	 * workflow.resume()
	 * workflow.paused // false
	 * ```
	 */
	resume(): void
	/**
	 * Tears this workflow down: marks it destroyed, forces non-terminal nodes to `stopped`, emits
	 * `destroy`, then destroys the task, phase, and workflow emitters in ownership order; idempotent.
	 *
	 * @example
	 * ```ts
	 * workflow.destroy()
	 * workflow.destroyed // true
	 * ```
	 */
	destroy(): void
	/**
	 * Mints a live phase and its tasks from `definition` and inserts it into this workflow.
	 *
	 * @remarks
	 * Refused while terminal or destroyed. The target position (`index ?? phases.count`) must fall
	 * within the pending suffix. A duplicate id or a definition the phase contract refuses is a
	 * `MUTATION` failure whose `context.faults` lists every fault.
	 *
	 * @param definition - The {@link PhaseDefinition} to mint from
	 * @param index - The insertion position. Default: the end
	 * @returns A {@link Result} boxing the inserted phase, or a `MUTATION` failure
	 */
	add(definition: PhaseDefinition, index?: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Removes the pending phase `id` from the pending suffix.
	 *
	 * @param id - The phase id to remove
	 * @returns A {@link Result} boxing the removed phase, or a `MUTATION` failure
	 */
	remove(id: string): Result<PhaseInterface, WorkflowError>
	/**
	 * Repositions the pending phase `id` within the pending suffix.
	 *
	 * @param id - The phase id to move
	 * @param index - The destination position
	 * @returns A {@link Result} boxing the moved phase, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Applies a validated patch to the pending phase `id` within the pending suffix.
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
 * `id`, a gating {@link LifecycleStatus}, and a `patch` the store applies after validation.
 *
 * @typeParam TPatch - The declarative partial update the entity's `patch` accepts
 */
export interface CollectionEntryInterface<TPatch> {
	readonly id: string
	readonly status: LifecycleStatus
	/** Applies an already validated patch to the entry. */
	patch(value: TPatch): void
}

/**
 * Declares an insertion-ordered store of {@link CollectionEntryInterface} entities keyed by `id`, with the
 * gated mutation quartet a manager delegates to.
 *
 * @remarks
 * `append` is the build-time wiring path and throws a `MUTATION` {@link WorkflowError} on a
 * duplicate id; `add`, `remove`, `move`, and `update` are its `Result` counterparts, gating on the
 * target's existence, `pending` status, id, and bounds. The store is event-free.
 *
 * @typeParam TEntry - The stored entity
 * @typeParam TPatch - The declarative partial update `update` validates and applies
 */
export interface CollectionInterface<TEntry, TPatch> {
	readonly count: number
	/**
	 * Adds `entry` at the end, throwing a `MUTATION` error on a duplicate `id`.
	 *
	 * @param entry - The entity to append
	 */
	append(entry: TEntry): void
	/**
	 * Inserts `entry` at `index`.
	 *
	 * @param entry - The entity to insert
	 * @param index - The insertion position (`[0, count]`). Default: the end
	 * @returns A {@link Result} boxing the inserted entity, or a `MUTATION` failure
	 */
	add(entry: TEntry, index?: number): Result<TEntry, WorkflowError>
	/**
	 * Removes the pending entity `id`.
	 *
	 * @param id - The entity id to remove
	 * @returns A {@link Result} boxing the removed entity, or a `MUTATION` failure
	 */
	remove(id: string): Result<TEntry, WorkflowError>
	/**
	 * Repositions the pending entity `id` to `index`.
	 *
	 * @param id - The entity id to move
	 * @param index - The destination position (`[0, count)`)
	 * @returns A {@link Result} boxing the moved entity, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<TEntry, WorkflowError>
	/**
	 * Applies a validated patch to the pending entity `id`.
	 *
	 * @param id - The entity id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched entity, or a `MUTATION` failure
	 */
	update(id: string, patch: TPatch): Result<TEntry, WorkflowError>
	/**
	 * Looks up one stored entity by its `id`.
	 *
	 * @param id - The entity id to resolve
	 * @returns The stored entity, or `undefined` when none is stored under `id`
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
 * plus `count`, and the gated mutations the phase delegates to after its own gating.
 */
export interface TaskManagerInterface {
	readonly count: number
	/**
	 * Adds `task` at the end, throwing a `MUTATION` error on a duplicate `id`.
	 *
	 * @param task - The live task to append
	 */
	append(task: TaskInterface): void
	/**
	 * Inserts `task` at `index`.
	 *
	 * @param task - The live task to insert
	 * @param index - The insertion position (`[0, count]`). Default: the end
	 * @returns A {@link Result} boxing the inserted task, or a `MUTATION` failure
	 */
	add(task: TaskInterface, index?: number): Result<TaskInterface, WorkflowError>
	/**
	 * Removes the pending task `id`.
	 *
	 * @param id - The task id to remove
	 * @returns A {@link Result} boxing the removed task, or a `MUTATION` failure
	 */
	remove(id: string): Result<TaskInterface, WorkflowError>
	/**
	 * Repositions the pending task `id` to `index`.
	 *
	 * @param id - The task id to move
	 * @param index - The destination position (`[0, count)`)
	 * @returns A {@link Result} boxing the moved task, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<TaskInterface, WorkflowError>
	/**
	 * Applies a validated {@link TaskUpdate} to the pending task `id`.
	 *
	 * @param id - The task id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched task, or a `MUTATION` failure
	 */
	update(id: string, patch: TaskUpdate): Result<TaskInterface, WorkflowError>
	/**
	 * Looks up one held task by its `id`.
	 *
	 * @param id - The task id to resolve
	 * @returns The live task, or `undefined` when none is held under that id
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
	 * Adds `phase` at the end, throwing a `MUTATION` error on a duplicate `id`.
	 *
	 * @param phase - The live phase to append
	 */
	append(phase: PhaseInterface): void
	/**
	 * Inserts `phase` at `index`.
	 *
	 * @param phase - The live phase to insert
	 * @param index - The insertion position (`[0, count]`). Default: the end
	 * @returns A {@link Result} boxing the inserted phase, or a `MUTATION` failure
	 */
	add(phase: PhaseInterface, index?: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Removes the pending phase `id`.
	 *
	 * @param id - The phase id to remove
	 * @returns A {@link Result} boxing the removed phase, or a `MUTATION` failure
	 */
	remove(id: string): Result<PhaseInterface, WorkflowError>
	/**
	 * Repositions the pending phase `id` to `index`.
	 *
	 * @param id - The phase id to move
	 * @param index - The destination position (`[0, count)`)
	 * @returns A {@link Result} boxing the moved phase, or a `MUTATION` failure
	 */
	move(id: string, index: number): Result<PhaseInterface, WorkflowError>
	/**
	 * Applies a validated {@link PhaseUpdate} to the pending phase `id`.
	 *
	 * @param id - The phase id to patch
	 * @param patch - The fields to update
	 * @returns A {@link Result} boxing the patched phase, or a `MUTATION` failure
	 */
	update(id: string, patch: PhaseUpdate): Result<PhaseInterface, WorkflowError>
	/**
	 * Looks up one held phase by its `id`.
	 *
	 * @param id - The phase id to resolve
	 * @returns The live phase, or `undefined` when none is held under that id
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
 * rejection fails the attempt, and `ATTEMPT_SETTLEMENTS` decides between a retry and `fail`. Long
 * work must honour `controller.signal`.
 *
 * @typeParam TResource - The pooled resource each attempt leases; `undefined` without a pool
 */
export type WorkflowFunction<TResource = undefined> = (
	controller: TaskControllerInterface<TResource>,
) => Promise<JSONValue> | JSONValue

/**
 * Declares the behavior registry: workflow function names mapped to their
 * {@link WorkflowFunction} handlers.
 *
 * @typeParam TResource - The pooled resource each attempt leases; `undefined` without a pool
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
 * - `signal` fires on the attempt deadline, a task `stop` or `skip`, a run bound, `destroy`, or a
 *   sibling failure under `bail`.
 * - `input` is the task's `metadata` bag; `{}` when none.
 * - `resource` is the value this attempt leased from the runner's one pool; `undefined` for a
 *   runner built without a pool.
 * - `wait()` parks on the workflow, phase, and task gates until each opens by its `resume` event,
 *   its node settles by a `skip` or `stop` event, or the attempt `signal` aborts.
 * - `results()` lists every settled task's result across finished phases.
 *
 * @typeParam TResource - The pooled resource each attempt leases; `undefined` without a pool
 */
export interface TaskControllerInterface<TResource = undefined> {
	/** Fires on the attempt deadline, a task stop or skip, a run abort, or a sibling failure. */
	readonly signal: AbortSignal
	readonly aborted: boolean
	/** Holds the task's open `metadata` bag; `{}` when none. */
	readonly input: JSONRecord
	readonly task: TaskContext
	/** Reports the one-based launch this handle represents. */
	readonly attempt: number
	/**
	 * Reports whether the workflow, phase, or task gate is paused; a gate whose node is terminal
	 * reads open.
	 */
	readonly paused: boolean
	/** Holds the resource leased for this attempt; `undefined` without a pool. */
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
 * `report` and `pulse` are runner-owned closures that refuse after `signal` aborts or a later
 * attempt supersedes this one; `results` reads the settled results of the finished phases. The
 * handle reads its context, input, and gates from `task`. Construction resolves the bag through `resolveOptionFields`. The `TaskController`
 * constructor rejects an invalid bag or field with a `SCHEDULE` {@link WorkflowError}.
 *
 * @typeParam TResource - The pooled resource each attempt leases; `undefined` without a pool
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
 * `status` is the workflow's effective status at settle: `completed` under `bail: false` even with
 * failed tasks, `failed` under `bail: true`, `stopped` on a run abort, timeout, or budget. `durable`
 * and `fault` are omitted when the runner holds no {@link WorkflowStorage}.
 */
export interface WorkflowResult {
	readonly workflow: WorkflowInterface
	/** Holds the workflow's effective lifecycle status at settle. */
	readonly status: LifecycleStatus
	readonly results: readonly TaskResult[]
	/** Reports whether the final entry and snapshot reached storage. */
	readonly durable?: boolean
	/** Records the first required journal write that failed. */
	readonly fault?: WorkflowFault
}

/**
 * Names a runner-owned durability boundary: the opening entry, an attempt's `start`, an
 * attempt's settlement, a change (a dispatch gate, a forced status, or a structural edit), and the
 * final snapshot.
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
 * `record` appends at `sequence + 1` with the runner's owner token. The first failed required
 * write is kept in `fault` and stops the run. Edits a caller makes on the live tree are recorded
 * after their events fire.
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
	 * When the journal rejects the write with any code other than `CLAIM`, the writer reads the run
	 * and matches the stored entry's `owner` to settle the outcome; false means the write stays
	 * unknown after that owner read.
	 *
	 * @param entry - The event, path, and payload to append
	 * @returns True if this writer stored the entry; false otherwise
	 * @throws Thrown when the claim is lost because another writer stored that id, as a `CLAIM` {@link WorkflowError}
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
 * `workflow` is the live tree whose edits it records; `storage` holds the journal and the
 * snapshot cache; `owner` is the runner's writer token; `now` is the runner's injected clock, the
 * only source of an entry's `timestamp`, so two runs over one fixed clock write one journal;
 * `sequence` is the last stored sequence a recovered run resumes after. Default: none, for a fresh
 * run.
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
 * The construction half is {@link WorkflowOptions} without `lifecycle` and `now`, because the
 * runner builds every tree over its own evaluator and its own injected clock. The bounds fold through `AbortSignal.any`; a fire of
 * any of them aborts every attempt in flight, skips the remaining work, and settles the run
 * `stopped`.
 * - `signal`: an external abort.
 * - `timeout`: a whole-run deadline in milliseconds (`1..MAX_TIMEOUT_MS`).
 * - `budget`: a whole-run cost ceiling over {@link TokenUsage}; the runner folds its `signal` and
 *   starts it. One in-flight run holds a budget at a time, because `start` replaces the signal a
 *   second run would read; an `execute` that passes a budget another in-flight run holds rejects
 *   `SCHEDULE`.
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
 * `start` fires after a run is admitted, carrying its live tree, so a listener reaches a
 * recovered run's controls; `finish` fires after a run settles, carrying its result.
 */
export type WorkflowRunnerEventMap = {
	/** Signals that a run was admitted, carrying its live workflow. */
	readonly start: readonly [workflow: WorkflowInterface]
	/** Signals that a run finished, carrying its result. */
	readonly finish: readonly [result: WorkflowResult]
}

/**
 * Declares the options for `createWorkflowRunner` without a pool, so every handler reads
 * `controller.resource` as `undefined`.
 *
 * @remarks
 * - `on` and `error` wire the {@link WorkflowRunnerEventMap} emitter.
 * - `pacer` paces phase boundaries with a cooperative `yield`. Default: `createFlowPacer()`.
 * - `functions` is the behavior registry every task resolves its `behavior` against at dispatch,
 *   for executed and recovered runs alike.
 * - `storage` makes every run durable and enables `restore`. Default: runs are not durable.
 * - `lifecycle` is the shared evaluator. Default: the runner builds its own.
 * - `concurrency` caps the runs in flight on the run queue. Default: unbounded.
 * - `owner` is the writer token stamped on every journal entry. Default: a random universally
 *   unique identifier (UUID), drawn by `createWorkflowRunner`.
 * - `pool` is never present on this form; {@link PooledWorkflowRunnerOptions} carries one.
 *
 * `createWorkflowRunner` overloads on the two forms:
 * `(options?: WorkflowRunnerOptions) => WorkflowRunnerInterface` and
 * `<TResource>(options: PooledWorkflowRunnerOptions<TResource>) => WorkflowRunnerInterface`.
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
	 * Reads the clock that stamps each journal entry, task `started`, and result `timestamp` in
	 * milliseconds since the epoch. Default: `Date.now`; pass a fixed function to replay a run
	 * deterministically.
	 */
	readonly now?: () => number
	/** Refuses a pool on this form, so a pooled bag matches only the pooled overload. */
	readonly pool?: never
}

/**
 * Declares the options for `createWorkflowRunner` with a pool: the no-pool fields beside a
 * required `pool` and a registry whose handlers read the leased resource.
 *
 * @remarks
 * The runner builds exactly one `Pool` from `pool` and owns it for its lifetime. Each attempt
 * acquires a lease inside its per-phase queue attempt over the attempt signal and releases it
 * when its handler settles, so `pool.max` bounds the leased resources across every phase of every
 * run in flight. An attempt that aborts settles at the abort; a handler that ignores its signal
 * keeps its lease, and runs outside the phase `concurrency` count, until it settles.
 * `functions` handlers read the lease as `controller.resource`.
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
 * resolves from either options form, with every default applied.
 *
 * @remarks
 * `pacer`, `functions`, `lifecycle`, `now`, and `owner` are required here, because
 * `createWorkflowRunner` applies their defaults (`createFlowPacer()`, an empty registry, a built
 * `Lifecycle`, `Date.now`, and a random universally unique identifier). `pool` is always present:
 * the no-pool form passes a pool whose `create` returns `undefined`, so one run engine serves
 * both forms.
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
 * `queue` owns concurrency, order, and the pause gate of each phase; the workflow owns every
 * attempt: each phase queue runs with `retries: 0` and `timeout: 0`, the runner arms the attempt
 * deadline itself, and `ATTEMPT_SETTLEMENTS` decides each retry. A pooled runner owns one pool,
 * and each attempt leases from it inside its queue attempt. With storage, the runner journals
 * each entry before the effect it permits and indexes each outstanding run on the run queue's
 * store; delivery is at-least-once, so handlers stay idempotent on the task id and `attempt`.
 *
 * The run id is the workflow id. A settled run's journal and snapshot rows stay as history, so a
 * second `execute` of a stored workflow id rejects `CLAIM`; a caller reuses an id only after
 * `journal.remove(id)` and `snapshots.delete(id)`.
 */
export interface WorkflowRunnerInterface {
	readonly emitter: EmitterInterface<WorkflowRunnerEventMap>
	/**
	 * Builds the live tree from a definition and runs it to a terminal {@link WorkflowResult}.
	 *
	 * @remarks
	 * Under `bail: false` every task settles and the workflow completes; under `bail: true` the
	 * first failure aborts its siblings and skips the remaining work. A run bound settles the run
	 * `stopped`; `execute` resolves, never rejects, on an abort. A definition the contract
	 * refuses, a tree with no task, or a bound out of range rejects `SCHEDULE`; a refused admission
	 * rejects with the code `RUN_ADMISSIONS` names; a lost opening claim rejects `CLAIM`.
	 *
	 * The run id is the workflow id. A settled run's journal and snapshot rows stay as history, so
	 * a second `execute` of a stored workflow id rejects `CLAIM`; a caller reuses an id only after
	 * `journal.remove(id)` and `snapshots.delete(id)`.
	 *
	 * @param definition - The {@link WorkflowDefinition} to build and run
	 * @param options - The construction options and the run bounds
	 * @returns The run's terminal {@link WorkflowResult}, whose `workflow` is the built tree
	 */
	execute(definition: WorkflowDefinition, options?: WorkflowRunOptions): Promise<WorkflowResult>
	/**
	 * Runs an already-built, caller-owned live tree, the entity-native counterpart of the
	 * definition form.
	 *
	 * @remarks
	 * Requires a `pending`, undestroyed tree with no prior run claim; a stored workflow id rejects
	 * `CLAIM` under the same run-identity rule as the definition form. The caller controls the same
	 * entity mid-run through `pause`, `resume`, `add`, `stop`, and `destroy`; the phase loop
	 * re-reads the live managers, so an accepted append runs in the same run.
	 *
	 * @param workflow - The live {@link WorkflowInterface} to run
	 * @param options - The run bounds; the construction half does not apply to a built tree
	 * @returns The run's terminal {@link WorkflowResult}, whose `workflow` is the same entity
	 */
	execute(
		workflow: WorkflowInterface,
		options?: Omit<WorkflowRunOptions, keyof WorkflowOptions>,
	): Promise<WorkflowResult>
	/**
	 * Restores every outstanding run from storage, one read and no polling.
	 *
	 * @remarks
	 * Each outstanding job is re-admitted on the run queue. Its run reads the snapshot cache,
	 * replays the journal past the snapshot's `sequence` through `TASK_TRANSITIONS`, appends a
	 * `restore` entry as its claim, settles each `running` task under a forced `skipped` or
	 * `stopped` phase or workflow as `stopped` and each other `running` task with no attempt left
	 * as `failed` with origin `recovery`, and continues at the first phase that is not terminal.
	 * Attempts never replenish. A replayed entry the table refuses settles that run with a
	 * `RESTORE` fault and keeps its rows. Without storage it resolves an empty list.
	 *
	 * @returns The results of every recovered run, in job order, after each settles
	 */
	restore(): Promise<readonly WorkflowResult[]>
	/**
	 * Aborts every run in flight, awaits each run's settlement and its final writes, awaits each
	 * queue's cleanup and the run queue's, destroys the runner's one pool when it has one, then
	 * destroys the emitter last; idempotent. Destroying the run queue empties its job store.
	 *
	 * @returns The stable teardown barrier
	 * @throws Thrown when a queue or the pool fails to tear down, as a {@link WorkflowError}
	 */
	destroy(): Promise<void>
}

// === Manager

/**
 * Declares the options for `createWorkflowManager`.
 *
 * @remarks
 * `store` is the snapshot store `open` hydrates from and `save` writes to. Default: the manager
 * is registry-only. The store holds manager-owned snapshots: manager trees are not journaled, so
 * never pass the `snapshots` store of a runner's `WorkflowStorage`, whose rows cache a journaled
 * run at a named `sequence`. `lifecycle` is the shared evaluator every minted or hydrated tree
 * decides through. Default: `createWorkflowManager` builds one. `now` is the clock every minted
 * or hydrated tree reads. Default: `Date.now`, applied by `createWorkflowManager`.
 */
export interface WorkflowManagerOptions {
	/** Holds the snapshot store backing `open` and `save`; never a runner's journaled snapshots. */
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
 * Construction wiring `createWorkflowManager` owns and a consumer never writes:
 * `new WorkflowManager(mount)`. The factory applies the defaults (`lifecycle`: a built
 * evaluator, `now`: `Date.now`) so the class reads no host global and builds no evaluator of its
 * own.
 */
export interface WorkflowManagerMountOptions extends WorkflowManagerOptions {
	/** Holds the evaluator every minted or hydrated tree decides through. */
	readonly lifecycle: LifecycleInterface
	/** Holds the clock every minted or hydrated tree reads. */
	readonly now: () => number
}

/**
 * Declares a store-backed registry of {@link WorkflowInterface} values keyed by `id`, in
 * insertion order.
 *
 * @remarks
 * `add` mints from a {@link WorkflowDefinition} and overwrites an id already registered. `open`
 * resolves a registered workflow or hydrates one from `store`; same-id misses share one read, and
 * a later `add`, `remove`, or `clear` wins over an earlier pending read. `save` captures a
 * snapshot at invocation and writes same-id snapshots in invocation order. Without a store,
 * `open` resolves only registered ids and `save` resolves `false`. The manager is event-free.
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
	 * Looks up one registered workflow by its `id`.
	 *
	 * @param id - The workflow id to resolve
	 * @returns The registered workflow, or `undefined` when none is registered under that id
	 */
	workflow(id: string): WorkflowInterface | undefined
	/**
	 * Lists the registered workflows in insertion order.
	 *
	 * @returns Every registered workflow
	 */
	workflows(): readonly WorkflowInterface[]
	/**
	 * Mints a live workflow from `definition` and registers it under `definition.id`.
	 *
	 * @param definition - The {@link WorkflowDefinition} to build the live tree from
	 * @returns The minted, registered {@link WorkflowInterface}
	 */
	add(definition: WorkflowDefinition): WorkflowInterface
	/**
	 * Resolves a workflow by id from the registry, or hydrates it from `store`.
	 *
	 * @remarks
	 * Rejects with `RESTORE` when the stored snapshot fails admission or names another id, and with
	 * `STORAGE` (the store's rejection as `cause`) when `store` rejects the read.
	 *
	 * @param id - The workflow id to open
	 * @returns The resolved workflow, or `undefined` when neither registered nor stored
	 */
	open(id: string): Promise<WorkflowInterface | undefined>
	/**
	 * Persists a registered workflow's snapshot to `store`.
	 *
	 * @remarks
	 * Manager trees are not journaled, so `store` is never a runner's journaled `snapshots`
	 * store: a manager write there would overwrite the cache of a run whose journal holds later
	 * entries. Rejects with `STORAGE` (the store's rejection as `cause`) when `store` rejects the
	 * write.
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
	/** Carries a signal whose abort rejects a pending yield or delay with its `reason`. */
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
 * routes to the emitter's own `error` handler (the `error` option), never onto this domain map
 * and never into the one-shot, fail-fast, spawn-tracking engine. Every emit sits after the
 * relevant unit-launch, settle, or drain transition, so a throwing observer cannot unbalance the
 * outstanding-unit count gate or skip fail-fast. Subscribe through `runner.emitter.on(...)`.
 *
 * @typeParam TResult - The value a unit resolves; the `finish` payload is the run's ordered
 *   `readonly TResult[]`
 */
export type FlowRunnerEventMap<TResult> = {
	/** Signals that `execute` began, emitted once at the top of a non-empty run. */
	readonly start: readonly []
	/** Signals that a unit's handler began running, carrying the unit's id (declared or spawned). */
	readonly launch: readonly [id: string]
	/** Signals that a sibling unit was spawned, carrying its id and the spawning parent's id when known. */
	readonly spawn: readonly [id: string, parent: string | undefined]
	/** Signals that a unit completed successfully, carrying its id after its outcome was recorded. */
	readonly complete: readonly [id: string]
	/** Signals that a unit failed, carrying its id and the error (always `unknown`). */
	readonly fail: readonly [id: string, error: unknown]
	/** Signals that the batch settled, carrying the run's ordered results (the same array `execute` resolves). */
	readonly finish: readonly [results: readonly TResult[]]
	/** Signals that the run was aborted (fail-fast, a user `abort`, or `destroy`), carrying the abort reason. */
	readonly abort: readonly [reason: unknown]
}

/**
 * Declares the per-unit handle a {@link FlowHandler} receives.
 *
 * @remarks
 * One `FlowController` is built per attempt of each unit the {@link FlowRunnerInterface} runs (a
 * declared input or a spawned sibling); `id` stays the same across a unit's attempts. It exposes
 * the running unit's identity, input, abort signal, and the controls to cooperate with the run:
 * - `id` is the unit's identifier (a random UUID).
 * - `input` is the unit's work input.
 * - `signal` fires on the unit's own `abort()`, a runner-level `abort` (the runner aborts every
 *   unit), or this attempt's timeout expiring (it reflects the underlying queue attempt's signal,
 *   which any-combines all three).
 * - `aborted` reports whether the unit's signal has fired.
 * - `attempt` is the one-based launch the handle represents.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value a unit resolves
 */
export interface FlowControllerInterface<TInput, TResult> {
	readonly id: string
	readonly input: TInput
	/** Fires on the unit's own `abort()`, a runner-level abort, or this attempt's timeout. */
	readonly signal: AbortSignal
	readonly aborted: boolean
	/** Reports the one-based launch this handle represents. */
	readonly attempt: number
	/**
	 * Adds a sibling unit to the run; returns its result promise.
	 *
	 * @remarks
	 * **Fire-and-track.** The spawned unit is routed through the same backing queue
	 * as every declared unit, so it runs (in FIFO wake order) and its result
	 * joins the run's ordered output after the declared units, in spawn order. The
	 * runner's `execute` awaits the full transitive spawn closure (it tracks an
	 * outstanding-unit count, not a one-time snapshot), so a caller does not need to
	 * await the returned promise to make the sibling run.
	 *
	 * **Deadlock caveat.** On a bounded-`concurrency` runner, never `await` a
	 * promise from `spawn` inline within a handler: the handler holds a queue
	 * slot while it awaits, and if every slot is held by a handler awaiting its own
	 * spawn, no slot is free to run the spawns and the run deadlocks. The intended
	 * pattern is fan-out: `spawn` siblings and return, letting the runner drain them.
	 *
	 * @param input - The sibling unit's work input
	 * @returns The sibling's result promise (it runs whether or not it is awaited)
	 */
	spawn(input: TInput): Promise<TResult>
	/**
	 * Aborts this unit by firing its `signal` with the optional reason.
	 *
	 * @param reason - An optional abort reason carried on the signal
	 */
	abort(reason?: unknown): void
}

/**
 * Declares the construction options for a {@link FlowControllerInterface}, the bag its constructor
 * takes after the unit's positional `input`.
 *
 * @remarks
 * - **Positional contract.** `new FlowController(input, options)`: the {@link FlowRunnerInterface}
 *   builds one per attempt of each unit it dispatches (`id` stays the same across a unit's
 *   attempts), and the handle requires every one of these.
 * - **Input outside the bag.** `input` is the unit's open work input, passed positionally rather than
 *   as an option, so this bag holds only validated fields (`id`, `abort`, `signal`, `spawn`,
 *   `attempt`), each read one time.
 * - **Abort split.** `signal` is the queue attempt's signal, which any-combines the unit's
 *   own `abort`, the runner-level abort, and the per-attempt timeout; `abort` is the unit's own
 *   handle and the source of truth for `aborted` and `abort(reason)`.
 * - **Spawn.** `spawn` is the runner's launch-a-sibling callback; it routes the sibling through the
 *   same queue (see {@link FlowControllerInterface.spawn} for the inline-await deadlock caveat).
 * - **Option resolution.** Construction resolves the bag through `resolveOptionFields`; the
 *   `FlowController` constructor rejects an invalid bag or field with a `SCHEDULE`
 *   {@link WorkflowError}.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value a unit resolves
 */
export interface FlowControllerOptions<TInput, TResult> {
	/** Holds the unit's identifier. */
	readonly id: string
	/** Holds the unit's own abort handle, the source of truth for `aborted` and `abort`. */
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
 * The unit's `id` and `signal` stay owned by the `FlowRunner` (it mints the id and owns the
 * per-unit abort), so only the two reliability knobs are exposed here. Each field overrides the
 * runner-level `retries` and `timeout` default for that one unit; an omitted field falls back
 * to the default. This is the per-unit slice of the backing queue's `@orkestrel/queue`
 * `QueueEntryOptions` surfaced as is; the queue already resolves default to override.
 */
export interface FlowEntryOptions {
	readonly retries?: number
	readonly timeout?: number
}

/**
 * Declares the options for `createFlowRunner`.
 *
 * @remarks
 * - `handler` runs each unit's work against its {@link FlowControllerInterface};
 *   rejecting fails the unit (and, after retries are exhausted, fails the run).
 * - `concurrency` is the maximum units in flight at once, a positive safe integer. Default: `1`
 *   (ordered, one at a time).
 * - `retries` is the extra attempts per unit on failure (or a per-attempt timeout), a
 *   nonnegative safe integer. Default: `0`.
 * - `timeout` is the per-attempt deadline in milliseconds, an integer in `0..2_147_483_647`,
 *   where `0` disables the deadline. Default: `0`.
 * - `entries` holds per-entry `retries` and `timeout` overrides, resolved from each
 *   input; it falls back to the runner-level `retries` and `timeout` defaults.
 * - `on` is the reserved {@link EmitterHooks} key: initial listeners for the runner's
 *   {@link FlowRunnerEventMap}, wired at construction (for example, `{ finish: (r) => log(r) }`).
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
 * One-shot: `execute` runs the unit set one time and resolves their results. A `FlowRunner`
 * does not reimplement concurrency or retries; it composes the workers `Queue`
 * (the backpressure, retry, and timeout engine), routing every unit (declared and
 * spawned) through it so spawned work runs. The queue is the only retry owner.
 *
 * Exposes a typed {@link FlowRunnerInterface.emitter} carrying its run lifecycle moments
 * ({@link FlowRunnerEventMap}) for fire-and-forget observers, alongside the eventual `execute`
 * result. Emitting is observation-only: every event fires after the relevant unit-launch,
 * settle, or drain transition, so a buggy observer cannot reorder or corrupt the one-shot,
 * fail-fast, spawn-tracking engine. The emitter isolates a listener throw and routes it to
 * its `error` handler (the `error` option), never the run. Subscribe through
 * `runner.emitter.on(...)`.
 *
 * @typeParam TInput - The unit's work input
 * @typeParam TResult - The value a unit resolves
 */
export interface FlowRunnerInterface<TInput, TResult> {
	readonly emitter: EmitterInterface<FlowRunnerEventMap<TResult>>
	/** Counts the units launched and not yet settled. */
	readonly count: number
	readonly stopped: boolean
	/** Reports whether the runner is paused (resumable, no further dispatch); rides the backing queue's own `paused`. */
	readonly paused: boolean
	/**
	 * Runs all `inputs`, and anything they spawn, to completion and resolves their results in order.
	 *
	 * @remarks
	 * The declared inputs come first (in input order), then the spawned units (in spawn order).
	 * One-shot: a second call throws. **Fail-fast:** the first unit failure (after
	 * its retries) aborts every other in-flight and pending unit and rejects the run
	 * with that error; later failures are ignored. An empty `inputs` resolves to `[]`.
	 *
	 * @param inputs - The declared units to run
	 * @returns The units' results, in order (declared first, then spawns)
	 */
	execute(inputs: readonly TInput[]): Promise<readonly TResult[]>
	/**
	 * Injects one more unit into a run already in flight, from outside any unit's handler.
	 *
	 * @remarks
	 * The live counterpart to `FlowController.spawn`: the seam through which a subscribed run
	 * offers a unit appended from outside any handler to the same execution substrate.
	 * Returns `undefined` synchronously, without throwing, when the
	 * runner is not mid-`execute`, or the run has already fully drained; the
	 * caller reads `undefined` as "not accepted". Otherwise the unit is routed through
	 * the same backing queue as a declared unit or a spawned sibling (the runner's
	 * outstanding-unit count gate keeps the in-flight `execute` awaiting it) and emits
	 * the {@link FlowRunnerEventMap.spawn} event; its result promise resolves after the unit
	 * settles.
	 *
	 * @param input - The unit's work input
	 * @returns The unit's result promise, or `undefined` when no in-flight run can accept it
	 */
	spawn(input: TInput): Promise<TResult> | undefined
	/**
	 * Aborts every in-flight and pending unit and the backing queue, so a running `execute`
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
