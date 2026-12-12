# Workflow

> A workflow engine in two halves: reason tables that decide every task transition, derived
> status, run admission, and attempt settlement, and a runner that enacts each decision over a
> queue, a pool, and durable stores.

The logic half holds every decision as data. Four authored `LogicalDefinition` tables
(`TASK_TRANSITIONS`, `STATUS_DERIVATIONS`, `RUN_ADMISSIONS`, and `ATTEMPT_SETTLEMENTS`) state
the task lifecycle, the derived status of a phase or a workflow, the admission of a run, and
the settlement of one attempt. The `Lifecycle` class settles the four tables through a
`@orkestrel/reason` logical reasoner when it is constructed and answers each question by
lookup. The entity tree (the `Workflow`, `Phase`, and `Task` classes) asks that one evaluator
before each change, and the `WorkflowManager` class is a registry of live trees.

The runner half enacts those decisions. The `WorkflowRunner` class runs a tree: phases in
order, the tasks of a phase concurrently through one `@orkestrel/queue` queue per phase, and
each attempt through a `TaskController` handle. A pooled runner owns one `@orkestrel/pool`
pool and leases a resource per attempt. With storage, the runner journals each entry before
the effect it permits, so the `restore` method recovers a run a crash interrupted. The generic
trio (the `FlowRunner`, `FlowController`, and `FlowPacer` classes) runs a flat, dynamic set of
units through one bounded queue, with no tree and no tables.

Definitions, snapshots, results, and journal entries are pure JSON. The core face carries every
class and decision and reads no host global except the stated defaults (`Date.now` and a random
UUID). The browser face (`@orkestrel/workflow/browser`) and the server face
(`@orkestrel/workflow/server`) hold only the host pacers. Source: [`src/core`](../src/core),
[`src/browser`](../src/browser), and [`src/server`](../src/server).

## Surface

### Run a workflow

Create a runner over a behavior registry, then execute a definition and read its result:

```ts
import { createWorkflowRunner } from '@orkestrel/workflow'

const runner = createWorkflowRunner({ functions: { compile: () => 'built' } })
const result = await runner.execute({
	id: 'release',
	name: 'Release',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
		},
	],
})
result.status // 'completed'
```

### Factories

Each factory resolves its options bag and returns the entity its interface names:

| Name                                  | Kind     | Signature                                                                                                                                                    | Summary                                                                                                                                      |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `createLifecycle`                     | function | `(options?: LifecycleOptions) => LifecycleInterface`                                                                                                         | Creates a `LifecycleInterface` that evaluates the four lifecycle tables one time and answers by lookup.                                      |
| `createWorkflow`                      | function | `(definition: WorkflowDefinition, options?: WorkflowOptions) => WorkflowInterface`                                                                           | Creates a live `WorkflowInterface` tree from a definition, every node in the `pending` status.                                               |
| `createWorkflowManager`               | function | `(options?: WorkflowManagerOptions) => WorkflowManagerInterface`                                                                                             | Creates a `WorkflowManagerInterface` registry whose trees share one evaluator and one clock.                                                 |
| `createFlowRunner`                    | function | `<TInput, TResult>(options: FlowRunnerOptions<TInput, TResult>) => FlowRunnerInterface<TInput, TResult>`                                                     | Creates a one-shot `FlowRunnerInterface` over one flow handler.                                                                              |
| `createFlowPacer`                     | function | `() => FlowPacerInterface`                                                                                                                                   | Creates a portable `FlowPacerInterface` that paces work on the host's timer turns.                                                           |
| `createHostOperation`                 | function | `(start: HostOperationFunction, options?: HostOperationOptions) => HostOperationInterface`                                                                   | Creates a `HostOperationInterface` over one abortable host operation.                                                                        |
| `createHostDelay`                     | function | `(ms: number, options?: HostOperationOptions) => Promise<void>`                                                                                              | Creates an abortable host delay that resolves after `ms` milliseconds.                                                                       |
| `createInMemoryWorkflowJournalStore`  | function | `() => WorkflowJournalStoreInterface`                                                                                                                        | Creates an empty `InMemoryWorkflowJournalStore` journal.                                                                                     |
| `createDatabaseWorkflowJournalStore`  | function | `(table: TableInterface<WorkflowEntryRow>) => WorkflowJournalStoreInterface`                                                                                 | Creates a `DatabaseWorkflowJournalStore` journal over one `entries` table.                                                                   |
| `createInMemoryWorkflowSnapshotStore` | function | `() => WorkflowSnapshotStoreInterface`                                                                                                                       | Creates an empty `InMemoryWorkflowSnapshotStore` snapshot cache.                                                                             |
| `createDatabaseWorkflowSnapshotStore` | function | `(table: TableInterface<WorkflowSnapshotRow>) => WorkflowSnapshotStoreInterface`                                                                             | Creates a `DatabaseWorkflowSnapshotStore` snapshot cache over one `snapshots` table.                                                         |
| `createWorkflowStorage`               | function | `(options: WorkflowStorageOptions) => WorkflowStorage`                                                                                                       | Creates the `WorkflowStorage` stores a durable runner composes, bound to the `entries`, `snapshots`, and `jobs` tables of one database.      |
| `createInMemoryWorkflowStorage`       | function | `() => WorkflowStorage`                                                                                                                                      | Creates the `WorkflowStorage` stores held in memory, for a runner that needs no durability.                                                  |
| `createWorkflowPersistence`           | function | `(options: WorkflowPersistenceOptions) => WorkflowPersistenceInterface`                                                                                      | Creates the `WorkflowPersistenceInterface` journal writer of one durable run over a live tree and its storage.                               |
| `createWorkflowRunner`                | function | `((options?: WorkflowRunnerOptions) => WorkflowRunnerInterface) & (<TResource>(options: PooledWorkflowRunnerOptions<TResource>) => WorkflowRunnerInterface)` | Creates a `WorkflowRunnerInterface` that runs live workflow trees, without a pool or with one, over one evaluator, one clock, and one pacer. |

### Classes

Each class implements the interface its factory returns; construct one directly only where no factory fits:

| Name                            | Kind  | Signature                                                                                                                                   | Summary                                                                                                                                                                                                                                                                                 |
| ------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Lifecycle`                     | class | `new (options?: LifecycleOptions) => LifecycleInterface`                                                                                    | Answers every workflow decision from the four lifecycle tables, evaluated one time at construction.                                                                                                                                                                                     |
| `Task`                          | class | `new (snapshot: TaskSnapshot, mount: TaskMountOptions) => TaskInterface`                                                                    | Represents the live leaf state machine of one task: an observable whose `LifecycleStatus` advances only through the answers `LifecycleInterface.transition` gives.                                                                                                                      |
| `TaskManager`                   | class | `new () => TaskManagerInterface`                                                                                                            | Represents the lean child manager of one phase's live tasks: the task accessors over one positional `Collection` admitting patches through the `taskUpdateContract` contract.                                                                                                           |
| `Phase`                         | class | `new (snapshot: PhaseSnapshot, mount: PhaseMountOptions) => PhaseInterface`                                                                 | Represents the live derived state machine of one phase: an observable whose status is the answer `LifecycleInterface.derive` gives over its tasks' presence, unless an override is in force.                                                                                            |
| `PhaseManager`                  | class | `new () => PhaseManagerInterface`                                                                                                           | Represents the lean child manager of one workflow's live phases: the phase accessors over one positional `Collection` admitting patches through the `phaseUpdateContract` contract.                                                                                                     |
| `Workflow`                      | class | `new (snapshot: WorkflowSnapshot, mount: WorkflowMountOptions) => WorkflowInterface`                                                        | Represents the live root of a workflow tree: an observable whose status is the answer `LifecycleInterface.derive` gives over its phases' presence under each `bail` policy, unless an override is in force.                                                                             |
| `WorkflowManager`               | class | `new (mount: WorkflowManagerMountOptions) => WorkflowManagerInterface`                                                                      | Represents the store-backed registry of live workflows keyed by the `id` field, in insertion order.                                                                                                                                                                                     |
| `Collection`                    | class | `new <TEntry extends CollectionEntryInterface<TPatch>, TPatch>(contract: ContractInterface<TPatch>) => CollectionInterface<TEntry, TPatch>` | Represents the insertion-ordered store of entities keyed by the `id` field that the task and phase managers delegate their gated mutations to.                                                                                                                                          |
| `WorkflowRunner`                | class | `new <TResource>(options: WorkflowRunnerMountOptions<TResource>) => WorkflowRunnerInterface`                                                | Represents the shell that runs a live workflow tree: phases in order, the tasks of each phase concurrent through one `@orkestrel/queue` queue, one lease per attempt from one `@orkestrel/pool` pool, and every decision taken from the runner's `LifecycleInterface`.                  |
| `TaskController`                | class | `new <TResource = undefined>(options: TaskControllerOptions<TResource>) => TaskControllerInterface<TResource>`                              | Represents the handle one attempt of one workflow task receives: the attempt signal, the task's input and lineage, the leased resource, the cooperative gates, and read access to settled results.                                                                                      |
| `WorkflowPersistence`           | class | `new (options: WorkflowPersistenceOptions) => WorkflowPersistenceInterface`                                                                 | Represents the journal writer of one durable run: the coordinator appends each entry at the next sequence under the runner's owner token, records the caller's structural edits of the live tree, and caches the live tree's snapshot at the last stored sequence when the run settles. |
| `InMemoryWorkflowJournalStore`  | class | `new () => WorkflowJournalStoreInterface`                                                                                                   | Represents the in-memory journal: one map of admitted entries per run, held for the life of the instance.                                                                                                                                                                               |
| `DatabaseWorkflowJournalStore`  | class | `new (table: TableInterface<WorkflowEntryRow>) => WorkflowJournalStoreInterface`                                                            | Represents the durable journal over one `entries` table of a database created on the `WORKFLOW_TABLES` constant.                                                                                                                                                                        |
| `InMemoryWorkflowSnapshotStore` | class | `new () => WorkflowSnapshotStoreInterface`                                                                                                  | Represents the in-memory snapshot cache: one admitted snapshot per workflow id, held for the life of the instance.                                                                                                                                                                      |
| `DatabaseWorkflowSnapshotStore` | class | `new (table: TableInterface<WorkflowSnapshotRow>) => WorkflowSnapshotStoreInterface`                                                        | Represents the durable snapshot cache over one `snapshots` table of a database created on the `WORKFLOW_TABLES` constant.                                                                                                                                                               |
| `FlowRunner`                    | class | `new <TInput, TResult>(options: FlowRunnerOptions<TInput, TResult>) => FlowRunnerInterface<TInput, TResult>`                                | Represents a one-shot runner over one flow: the declared inputs and the siblings they spawn run through one bounded `@orkestrel/queue` queue, with results ordered declared units first.                                                                                                |
| `FlowController`                | class | `new <TInput, TResult>(input: TInput, options: FlowControllerOptions<TInput, TResult>) => FlowControllerInterface<TInput, TResult>`         | Represents the handle one attempt of one flow unit receives: the unit's identity, input, abort, and attempt number, and the control that spawns a sibling unit.                                                                                                                         |
| `FlowPacer`                     | class | `new () => FlowPacerInterface`                                                                                                              | Represents the portable pacer: each call resolves on a later host turn of a zero-delay or `ms` timer, through the one timer boundary the `createHostDelay` factory arms.                                                                                                                |
| `HostOperation`                 | class | `new (start: HostOperationFunction, options?: HostOperationOptions) => HostOperationInterface`                                              | Represents one owned host operation: it arms the operation, owns its abort, and settles its promise exactly one time.                                                                                                                                                                   |

### Errors

Every refusal the package raises is a `WorkflowError` instance, recognized across copies by the `isWorkflowError` guard:

| Name              | Kind     | Signature                                                               | Summary                                                                      |
| ----------------- | -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `WorkflowError`   | class    | `new (message: string, options: WorkflowErrorOptions) => WorkflowError` | Represents an error the workflow runtime raises for an operation it refuses. |
| `isWorkflowError` | function | `(value: unknown) => value is WorkflowError`                            | Narrows an unknown caught value to a `WorkflowError`.                        |

### Guards

Each guard is total and returns `false` for any value off its shape:

| Name                    | Kind     | Signature                                                                | Summary                                                                                                                                                                                                                                                                                                        |
| ----------------------- | -------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isReasonHolder`        | const    | `Guard<ReasonInterface>`                                                 | Checks whether a value carries a function-valued `reason` member, the one member the lifecycle calls on a borrowed engine.                                                                                                                                                                                     |
| `isLifecycleStatus`     | const    | `Guard<LifecycleStatus>`                                                 | Checks whether a value is a `LifecycleStatus` of the `LIFECYCLE_STATUSES` catalog.                                                                                                                                                                                                                             |
| `isLifecycleEvent`      | const    | `Guard<LifecycleEvent>`                                                  | Checks whether a value is a `LifecycleEvent` of the `LIFECYCLE_EVENTS` catalog.                                                                                                                                                                                                                                |
| `isWorkflowContext`     | function | `(value: unknown) => value is WorkflowContext`                           | Checks whether a value is a `WorkflowContext`: a non-empty `id` and `name` fields, an optional string `description` field, and no other key.                                                                                                                                                                   |
| `isPhaseContext`        | function | `(value: unknown) => value is PhaseContext`                              | Checks whether a value is a `PhaseContext`: a workflow context identity plus the `workflow` lineage.                                                                                                                                                                                                           |
| `isTaskContext`         | function | `(value: unknown) => value is TaskContext`                               | Checks whether a value is a `TaskContext`: a workflow context identity plus the `phase` lineage.                                                                                                                                                                                                               |
| `isTaskFailure`         | function | `(value: unknown) => value is TaskFailure`                               | Checks whether a value is a persisted `TaskFailure`: an `origin` field of the `TASK_FAILURE_ORIGINS` catalog, a non-empty `message` field, and no other key.                                                                                                                                                   |
| `isTaskResult`          | function | `(value: unknown) => value is TaskResult`                                | Checks whether a value is a `TaskResult` whose lineage agrees with itself and whose boxed outcome fits its status.                                                                                                                                                                                             |
| `isTaskSpanList`        | function | `(value: unknown) => value is readonly TaskSpan[]`                       | Checks whether a value is a list of `TaskSpan` entries with unique ids.                                                                                                                                                                                                                                        |
| `isTaskProgress`        | function | `(value: unknown) => value is TaskProgress`                              | Checks whether a value is a `TaskProgress`: a finite non-negative `progress` field, an optional `total` field of at least that `progress` field, and an optional non-empty `message` field.                                                                                                                    |
| `isTaskActivityInput`   | function | `(value: unknown) => value is TaskActivityInput`                         | Checks whether a value is a `TaskActivityInput`: an optional non-empty `note` field, an optional `TaskProgress`, optional span lists whose ids are unique across both lists, and no other key.                                                                                                                 |
| `isTaskActivity`        | function | `(value: unknown) => value is TaskActivity`                              | Checks whether a value is a committed `TaskActivity`: an activity frame with both span lists present and a finite non-negative `updated` stamp.                                                                                                                                                                |
| `isTaskSnapshot`        | function | `(value: unknown) => value is TaskSnapshot`                              | Checks whether a value is a coherent `TaskSnapshot`.                                                                                                                                                                                                                                                           |
| `isPhaseSnapshot`       | function | `(value: unknown) => value is PhaseSnapshot`                             | Checks whether a value is a coherent `PhaseSnapshot`.                                                                                                                                                                                                                                                          |
| `isWorkflowSnapshot`    | function | `(value: unknown) => value is WorkflowSnapshot`                          | Checks whether a value is a coherent `WorkflowSnapshot`.                                                                                                                                                                                                                                                       |
| `isLifecycle`           | const    | `Guard<LifecycleInterface>`                                              | Checks whether a value carries the members a tree reads on its shared evaluator: the `definitions` list and the four decision `transition`, `derive`, `admit`, and `settle` methods.                                                                                                                           |
| `isClock`               | function | `(value: unknown) => value is () => number`                              | Checks whether a value is a function a tree can read its clock through.                                                                                                                                                                                                                                        |
| `isPhase`               | const    | `Guard<PhaseInterface>`                                                  | Checks whether a value carries the members a task reads on its parent phase: a `context` member that is a phase context and an object-valued `workflow` member.                                                                                                                                                |
| `isTask`                | const    | `Guard<TaskInterface>`                                                   | Checks whether a value carries the members a task controller reads on its live task: a function-valued `snapshot` member, a `context` member that is a task context, a `status` member from the lifecycle vocabulary, object-valued `phase`, `workflow`, and `emitter` members, and a boolean `paused` member. |
| `isWorkflow`            | const    | `Guard<WorkflowInterface>`                                               | Checks whether a value carries the members a phase reads on its parent workflow: a `context` member that is a workflow context, a `status` member from the lifecycle vocabulary, and a `phases` member whose `phases` method lists the phases.                                                                 |
| `isSnapshotStore`       | const    | `Guard<WorkflowSnapshotStoreInterface>`                                  | Checks whether a value carries the three function-valued members of a snapshot store: the `get`, `set`, and `delete` methods.                                                                                                                                                                                  |
| `isAbortHandle`         | const    | `Guard<AbortInterface>`                                                  | Checks whether a value carries the two members a `FlowController` class reads from a unit's abort handle: a boolean `aborted` member and a function-valued `abort` member.                                                                                                                                     |
| `isAttempt`             | function | `(value: unknown) => value is number`                                    | Checks whether a value is a one-based attempt number: a safe integer of at least 1.                                                                                                                                                                                                                            |
| `isFlowPacer`           | const    | `Guard<FlowPacerInterface>`                                              | Checks whether a value carries the two pacing methods of a `FlowPacerInterface`: a function-valued `yield` member and a function-valued `delay` member.                                                                                                                                                        |
| `isSequence`            | function | `(value: unknown) => value is number`                                    | Checks whether a value is a journal sequence: a non-negative safe integer.                                                                                                                                                                                                                                     |
| `isTaskDefinition`      | function | `(value: unknown) => value is TaskDefinition`                            | Checks whether a value is a `TaskDefinition` the `taskDefinitionContract` contract admits, with no undeclared member.                                                                                                                                                                                          |
| `isPhaseDefinition`     | function | `(value: unknown) => value is PhaseDefinition`                           | Checks whether a value is a `PhaseDefinition` the `phaseDefinitionContract` contract admits, with no undeclared member at any level.                                                                                                                                                                           |
| `isTaskUpdate`          | function | `(value: unknown) => value is TaskUpdate`                                | Checks whether a value is a `TaskUpdate` the `taskUpdateContract` contract admits, with no undeclared member.                                                                                                                                                                                                  |
| `isPhaseUpdate`         | function | `(value: unknown) => value is PhaseUpdate`                               | Checks whether a value is a `PhaseUpdate` the `phaseUpdateContract` contract admits, with no undeclared member.                                                                                                                                                                                                |
| `isWorkflowEntry`       | function | `(value: unknown) => value is WorkflowEntry`                             | Checks whether a value is a well-formed `WorkflowEntry` with no undeclared member.                                                                                                                                                                                                                             |
| `isWorkflowDatabase`    | const    | `Guard<DatabaseInterface<WorkflowTableMap>>`                             | Checks whether a value carries the one member the `createWorkflowStorage` function reads on a database: a function-valued `table` member.                                                                                                                                                                      |
| `isWorkflowRegistry`    | function | `(value: unknown) => value is WorkflowRegistry`                          | Checks whether a value is a `WorkflowRegistry`: a plain record whose every own enumerable string-keyed value is a function.                                                                                                                                                                                    |
| `isBulkStore`           | const    | `Guard<WorkflowJournalStoreInterface \| QueueStoreInterface<string>>`    | Checks whether a value carries the four function-valued members of a bulk-restore store: the `save`, `load`, `remove`, and `clear` methods, the members a journal store and a run queue job store share.                                                                                                       |
| `isWorkflowStorage`     | const    | `Guard<WorkflowStorage>`                                                 | Checks whether a value carries the three stores of a `WorkflowStorage`: a `journal` member and a `jobs` member the `isBulkStore` guard admits, and a `snapshots` member the `isSnapshotStore` guard admits.                                                                                                    |
| `isEmitterHooks`        | function | `<TMap extends EventMap>(value: unknown) => value is EmitterHooks<TMap>` | Checks whether a value can be the initial `on` hooks bag of an emitter over the `TMap` event map.                                                                                                                                                                                                              |
| `isEmitterErrorHandler` | function | `(value: unknown) => value is EmitterErrorHandler`                       | Checks whether a value can be the listener-error handler of an emitter.                                                                                                                                                                                                                                        |

### Shapes and contracts

The definition and patch shapes compile to the contracts every admission door reads:

| Name                         | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Summary                                                                                                                                                    |
| ---------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `taskDefinitionShape`        | const | `import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; name: import("@orkestrel/contract").StringShape; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; behavior: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; retries: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; timeout: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Describes a `TaskDefinition`: its identity, an optional `behavior` registry key, and the optional `retries` and `timeout` settings.                        |
| `phaseDefinitionShape`       | const | `import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; name: import("@orkestrel/contract").StringShape; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; tasks: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; name: import("@orkestrel/contract").StringShape; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; behavior: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; retries: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; timeout: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; }, false>>; concurrency: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; bail: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                              | Describes a `PhaseDefinition`: its identity, its ordered tasks, an optional `concurrency` throttle, and an optional `bail` policy.                         |
| `workflowDefinitionShape`    | const | `import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; name: import("@orkestrel/contract").StringShape; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; phases: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; name: import("@orkestrel/contract").StringShape; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; tasks: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; name: import("@orkestrel/contract").StringShape; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; behavior: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; retries: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; timeout: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; }, false>>; concurrency: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; bail: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>>; bail: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>` | Describes a `WorkflowDefinition`: its identity, its ordered phases, and an optional `bail` policy.                                                         |
| `taskUpdateShape`            | const | `import("@orkestrel/contract").ObjectShape<{ name: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Describes a `TaskUpdate`: an optional `name` and `description` fields for a pending task.                                                                  |
| `phaseUpdateShape`           | const | `import("@orkestrel/contract").ObjectShape<{ name: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; description: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; concurrency: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; bail: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Describes a `PhaseUpdate`: an optional `name`, `description`, `concurrency`, and `bail` fields for a pending phase.                                        |
| `silenceShape`               | const | `import("@orkestrel/contract").NumberShape`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Describes a silence window: an integer count of milliseconds from the `1` value through the `MAX_TIMEOUT_MS` constant of the `@orkestrel/timeout` package. |
| `workflowDefinitionContract` | const | `ContractInterface<WorkflowDefinition>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Holds the compiled `WorkflowDefinition` contract a fresh build admits a definition through.                                                                |
| `phaseDefinitionContract`    | const | `ContractInterface<PhaseDefinition>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Holds the compiled `PhaseDefinition` contract a workflow the `add` method admits a phase through.                                                          |
| `taskDefinitionContract`     | const | `ContractInterface<TaskDefinition>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Holds the compiled `TaskDefinition` contract a phase the `add` method admits a task through.                                                               |
| `taskUpdateContract`         | const | `ContractInterface<TaskUpdate>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds the compiled `TaskUpdate` contract a task the `update` method admits a patch through.                                                                |
| `phaseUpdateContract`        | const | `ContractInterface<PhaseUpdate>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Holds the compiled `PhaseUpdate` contract a phase the `update` method admits a patch through.                                                              |
| `silenceContract`            | const | `ContractInterface<number>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Holds the compiled silence-window contract a task, a phase, and a workflow admit their `silence` option through.                                           |

### Cloners

The cloners own a foreign snapshot or activity value as a frozen JSON copy:

| Name                    | Kind     | Signature                                           | Summary                                                                                                                  |
| ----------------------- | -------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `cloneWorkflowSnapshot` | function | `(input: unknown) => WorkflowSnapshot`              | Returns an owned, deeply frozen copy of a stored workflow snapshot after checking it.                                    |
| `cloneTaskActivity`     | function | `(input: unknown) => TaskActivity`                  | Returns an owned, deeply frozen copy of a stored `TaskActivity` after checking it.                                       |
| `stampTaskActivity`     | function | `(input: unknown, updated: number) => TaskActivity` | Returns an owned, deeply frozen `TaskActivity` that stamps a reported `TaskActivityInput` with the time it was accepted. |

### Logic helpers

The logic helpers key a subject and project a settled rule into its result:

| Name                | Kind     | Signature                                                                                       | Summary                                                                                               |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `computeSubjectKey` | function | `(subject: object) => string`                                                                   | Computes the lookup key of one lifecycle subject from its own enumerable string-keyed fields.         |
| `findSubjectAnswer` | function | `<TResult>(answers: ReadonlyMap<string, TResult>, subject: unknown, method: string) => TResult` | Finds the settled answer of one subject in a lifecycle answer map.                                    |
| `buildRuleError`    | function | `(rule: Rule, conclusions: Readonly<Record<string, unknown>>, answer: string) => WorkflowError` | Builds the `INVARIANT` refusal for a table rule whose conclusion does not fit the answer it projects. |
| `ruleToTransition`  | function | `(rule: Rule) => TransitionResult`                                                              | Projects a `TASK_TRANSITIONS` table rule into the `TransitionResult` it answers.                      |
| `ruleToDerivation`  | function | `(rule: Rule) => DerivationResult`                                                              | Projects a `STATUS_DERIVATIONS` table rule into the `DerivationResult` it answers.                    |
| `ruleToAdmission`   | function | `(rule: Rule) => AdmissionResult`                                                               | Projects a `RUN_ADMISSIONS` table rule into the `AdmissionResult` it answers.                         |
| `ruleToSettlement`  | function | `(rule: Rule) => SettlementResult`                                                              | Projects an `ATTEMPT_SETTLEMENTS` table rule into the `SettlementResult` it answers.                  |

### Tree helpers

The tree helpers build contexts and snapshots and derive presence and status:

| Name                        | Kind     | Signature                                                                                                                           | Summary                                                                                                                                                                                                  |
| --------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `matchesKeys`               | function | `(value: object, keys: readonly string[]) => boolean`                                                                               | Checks whether every own enumerable key of an object appears in a list of declared keys.                                                                                                                 |
| `matchesContext`            | function | `(left: WorkflowContext, right: WorkflowContext) => boolean`                                                                        | Checks whether two contexts carry the same `id`, `name`, and `description` fields.                                                                                                                       |
| `describeWorkflowFaults`    | function | `(subject: string, schema: JSONSchema, faults: readonly AuditFault[], duplicates: ReadonlyArray<readonly string[]>) => string`      | Describes the refusal of a definition or a patch, one line per correction, within the `FAULT_TEXT_LIMIT` constant of the `@orkestrel/contract` package.                                                  |
| `scanDuplicateIds`          | function | `(value: unknown) => ReadonlyArray<readonly string[]>`                                                                              | Returns the path of each `id` field that repeats an earlier one among the phases of a definition, the tasks of one phase, or the tasks of a phase definition.                                            |
| `admitDefinition`           | function | `<T>(contract: ContractInterface<T>, value: unknown, code: WorkflowErrorCode, subject: string) => Result<T, WorkflowError>`         | Admits a definition through its contract and the repeated-id scan, or refuses it with every fault listed.                                                                                                |
| `admitPatch`                | function | `<T>(contract: ContractInterface<T>, value: unknown, id: string) => Result<T, WorkflowError>`                                       | Admits a patch strictly through its contract, or refuses it as a `MUTATION` failure naming the entry.                                                                                                    |
| `buildWorkflowOptionError`  | function | `(code: WorkflowErrorCode, door: string, fault: OptionFault) => WorkflowError`                                                      | Translates one constructor option fault into the `WorkflowError` its door refuses with.                                                                                                                  |
| `buildWorkflowContext`      | function | `(node: WorkflowContext) => WorkflowContext`                                                                                        | Builds the frozen `WorkflowContext` of a node from its `id`, `name`, and `description` fields.                                                                                                           |
| `buildPhaseContext`         | function | `(workflow: WorkflowContext, node: WorkflowContext) => PhaseContext`                                                                | Builds the frozen `PhaseContext` of a phase node under its workflow.                                                                                                                                     |
| `buildTaskContext`          | function | `(phase: PhaseContext, node: WorkflowContext) => TaskContext`                                                                       | Builds the frozen `TaskContext` of a task node under its phase.                                                                                                                                          |
| `definitionToSnapshot`      | function | `(definition: WorkflowDefinition, now: number, bail?: boolean) => WorkflowSnapshot`                                                 | Projects a `WorkflowDefinition` to the all-`pending` `WorkflowSnapshot` a fresh tree builds from, at the `0` sequence.                                                                                   |
| `phaseDefinitionToSnapshot` | function | `(definition: PhaseDefinition, bail: boolean) => PhaseSnapshot`                                                                     | Projects a `PhaseDefinition` to its all-`pending` `PhaseSnapshot`.                                                                                                                                       |
| `taskDefinitionToSnapshot`  | function | `(definition: TaskDefinition) => TaskSnapshot`                                                                                      | Projects a `TaskDefinition` to its fresh `pending` `TaskSnapshot` with empty metadata and no attempt consumed.                                                                                           |
| `scanSnapshotContext`       | function | `(value: unknown) => Readonly<Record<string, string>> \| undefined`                                                                 | Names the first phase, and the first task within it, that fails its snapshot guard.                                                                                                                      |
| `findFailure`               | function | `(results: readonly TaskResult[]) => TaskResult \| undefined`                                                                       | Finds the first result whose boxed outcome is a `Failure` result.                                                                                                                                        |
| `moveEntry`                 | function | `<T>(entries: readonly T[], from: number, to: number) => readonly T[]`                                                              | Returns a copy of a positional list with one entry moved.                                                                                                                                                |
| `replaceEntry`              | function | `<T extends { readonly id: string; }>(entries: readonly T[], entry: T) => readonly T[]`                                             | Returns a copy of a list with the entry whose `id` field matches replaced.                                                                                                                               |
| `matchesTerminal`           | function | `(status: LifecycleStatus) => boolean`                                                                                              | Checks whether a `LifecycleStatus` is terminal: the `completed`, `failed`, `skipped`, or `stopped` status.                                                                                               |
| `computePhasePresence`      | function | `(statuses: readonly LifecycleStatus[]) => PhasePresence`                                                                           | Computes the `PhasePresence` subject the `STATUS_DERIVATIONS` table reads from the statuses of a phase's tasks.                                                                                          |
| `computeWorkflowPresence`   | function | `(phases: readonly PhaseDerivation[]) => WorkflowPresence`                                                                          | Computes the `WorkflowPresence` subject the `STATUS_DERIVATIONS` table reads from the statuses and effective `bail` policies of a workflow's phases.                                                     |
| `computePhaseStatus`        | function | `(statuses: readonly LifecycleStatus[], lifecycle: LifecycleInterface) => LifecycleStatus`                                          | Computes the status a phase derives from its tasks' statuses through the `STATUS_DERIVATIONS` table, the status the phase holds when no override is in force.                                            |
| `computeWorkflowStatus`     | function | `(phases: readonly PhaseDerivation[], lifecycle: LifecycleInterface) => LifecycleStatus`                                            | Computes the status a workflow derives from its phases' statuses and effective `bail` policies through the `STATUS_DERIVATIONS` table, the status the workflow holds when no override is in force.       |
| `computeBoundary`           | function | `(statuses: readonly LifecycleStatus[]) => number`                                                                                  | Computes where the pending suffix of a positional list begins: the contiguous trailing run of entries in the `pending` status that a structural edit can reach.                                          |
| `matchesFrontier`           | function | `(phases: readonly PhaseSnapshot[]) => boolean`                                                                                     | Checks whether the phases of a workflow snapshot stand in an order a run can reach.                                                                                                                      |
| `normalizeTaskFailure`      | function | `(error: TaskFailure) => TaskFailure`                                                                                               | Returns the persisted form of a task failure: an `origin` field from the `TASK_FAILURE_ORIGINS` catalog, else the `handler` origin, and a non-empty `message` field, else the `unknown failure` message. |
| `buildTaskResult`           | function | `(context: TaskContext, status: 'completed' \| 'failed', outcome: Result<JSONValue, TaskFailure>, timestamp: number) => TaskResult` | Builds the `TaskResult` a task records when it settles, frozen at the top level and stamped with its full lineage.                                                                                       |
| `wrapSnapshotError`         | function | `(error: unknown, operation: keyof WorkflowSnapshotStoreInterface, id: string) => WorkflowError`                                    | Wraps one rejection of a snapshot store in a `STORAGE` `WorkflowError`, so no foreign store error crosses the package boundary unwrapped.                                                                |

### Flow helpers

The flow helper wraps a queue error at the package boundary:

| Name             | Kind     | Signature                              | Summary                                                                                    |
| ---------------- | -------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `wrapQueueError` | function | `(error: QueueError) => WorkflowError` | Wraps one `@orkestrel/queue` error that crosses the package boundary in a `WorkflowError`. |

### Store helpers

The store helpers build entry ids and queries and wrap each storage refusal:

| Name                    | Kind     | Signature                                                                                                    | Summary                                                                                                                                                                           |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buildEntryId`          | function | `(run: string, sequence: number) => string`                                                                  | Builds the id of a journal entry: the run id, a colon, and the sequence zero-padded to the `ENTRY_SEQUENCE_WIDTH` constant, so the ids of one run sort as text in sequence order. |
| `buildEntryQuery`       | function | `(run: string, after?: number) => QueryInput`                                                                | Builds the read of one run's journal rows past the `after` bound, in ascending id order.                                                                                          |
| `admitJSONValue`        | function | `<T>(value: unknown, guard: Guard<T>, code: WorkflowErrorCode, subject: string) => Result<T, WorkflowError>` | Admits a value through a guard after reading it one time into an owned, deeply frozen JSON copy, or refuses it with one code.                                                     |
| `requireJSONValue`      | function | `<T>(value: unknown, guard: Guard<T>, code: WorkflowErrorCode, subject: string) => T`                        | Admits a value through a guard as `admitJSONValue` does, returning the owned copy or throwing the refusal.                                                                        |
| `findEntryMismatch`     | function | `(row: WorkflowEntryRow, entry: WorkflowEntry) => Exclude<keyof WorkflowEntryRow, 'entry'> \| undefined`     | Finds the first key column of a journal row that disagrees with the entry its opaque column holds.                                                                                |
| `matchesEntryKey`       | function | `(key: unknown, run: string) => boolean`                                                                     | Checks whether a primary key of the journal table is an entry id of one run, reading the key alone.                                                                               |
| `buildClaimError`       | function | `(id: string, cause?: unknown) => WorkflowError`                                                             | Builds the `CLAIM` `WorkflowError` a journal store rejects with when an entry id is already stored.                                                                               |
| `wrapJournalError`      | function | `(error: unknown, operation: keyof WorkflowJournalStoreInterface, id?: string) => WorkflowError`             | Wraps one rejection of a journal store's storage in a `STORAGE` `WorkflowError`, so no foreign storage error crosses the package boundary unwrapped.                              |
| `requireArgument`       | function | `<T>(value: unknown, guard: Guard<T>, door: string, argument: string, expected: string) => T`                | Returns a store method's argument when a guard accepts it, or throws the `INVARIANT` `WorkflowError` that `buildArgumentError` builds.                                            |
| `buildArgumentError`    | function | `(door: string, argument: string, value: unknown, expected: string) => WorkflowError`                        | Builds the `INVARIANT` `WorkflowError` a store rejects a malformed argument with.                                                                                                 |
| `buildRowFaultError`    | function | `(subject: string, id: string, cause: unknown) => WorkflowError`                                             | Builds the `RESTORE` `WorkflowError` a database store rejects with when the database refuses a stored row against the table contract.                                             |
| `buildRowMismatchError` | function | `(subject: string, key: string, column: string, value: unknown) => WorkflowError`                            | Builds the `RESTORE` `WorkflowError` a database store rejects with when one column of a row disagrees with the key the store read or with the value its opaque column holds.      |

### Runner helpers

The runner helpers decide readiness, fold the journal, and build run results:

| Name                        | Kind     | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Summary                                                                                                                                                                                                                                                             |
| --------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wrapPoolError`             | function | `(error: PoolError) => WorkflowError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Wraps one `@orkestrel/pool` error that crosses the package boundary in a `WorkflowError`.                                                                                                                                                                           |
| `computeRunReadiness`       | function | `(snapshot: WorkflowSnapshot, destroyed: boolean, behaviors: readonly string[], recovered?: boolean) => RunReadiness`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Computes the `tree` axis the `RUN_ADMISSIONS` table reads for one workflow snapshot.                                                                                                                                                                                |
| `matchesRetryableRefusal`   | function | `(error: unknown) => boolean`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Checks whether the journal write that a refusal rejected can be written again: a `STORAGE` `WorkflowError` whose `cause` property carries a `context.retryable` field of the `true` value, the shape a `DRIVER` refusal of the `@orkestrel/database` package takes. |
| `inferCheckpoint`           | function | `(entry: WorkflowEntryInput) => WorkflowCheckpoint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Infers the durability boundary a journal entry names when its write fails.                                                                                                                                                                                          |
| `buildFault`                | function | `(checkpoint: WorkflowCheckpoint, error: unknown, entry?: WorkflowEntryInput) => WorkflowFault`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Builds the frozen `WorkflowFault` a failed durable write settles its run with.                                                                                                                                                                                      |
| `buildWorkflowResult`       | function | `(workflow: WorkflowInterface, durable?: boolean, fault?: WorkflowFault) => WorkflowResult`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Builds the frozen `WorkflowResult` of a settled run from its tree.                                                                                                                                                                                                  |
| `buildReplayError`          | function | `(entry: WorkflowEntry, reason: string) => WorkflowError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Builds the `RESTORE` `WorkflowError` a journal entry that does not replay raises.                                                                                                                                                                                   |
| `buildReplayFailure`        | function | `(entry: WorkflowEntry, reason: string) => Failure<WorkflowError>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Builds the failure that refuses one journal entry the replay cannot fold, carrying the `RESTORE` `WorkflowError` that `buildReplayError` builds.                                                                                                                    |
| `matchesSequence`           | function | `(snapshot: WorkflowSnapshot, entry: WorkflowEntry) => boolean`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Checks whether a journal entry follows a snapshot's `sequence` field by one, the continuity every replayed entry keeps.                                                                                                                                             |
| `buildSequenceFailure`      | function | `(snapshot: WorkflowSnapshot, entry: WorkflowEntry) => Failure<WorkflowError>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Builds the failure that refuses a journal entry that does not follow a snapshot's `sequence` field by one, naming the sequence the entry must carry.                                                                                                                |
| `normalizeSnapshot`         | function | `(snapshot: WorkflowSnapshot, lifecycle: LifecycleInterface) => WorkflowSnapshot`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Normalizes a workflow snapshot so each phase and the workflow hold the status their overrides and children derive, as the live entities recompute it.                                                                                                               |
| `foldEntry`                 | function | `(snapshot: WorkflowSnapshot, entry: WorkflowEntry, lifecycle: LifecycleInterface) => Result<WorkflowSnapshot, WorkflowError>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Folds one non-structural journal entry into the snapshot of the entries before it, through the `TASK_TRANSITIONS` table for a task event.                                                                                                                           |
| `foldTaskEntry`             | function | `(task: TaskSnapshot, entry: WorkflowEntry, lifecycle: LifecycleInterface) => Result<TaskSnapshot, WorkflowError>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Folds one journal entry on a task path into that task's snapshot, through the `TASK_TRANSITIONS` table.                                                                                                                                                             |
| `phaseSnapshotToDefinition` | function | `(snapshot: PhaseSnapshot) => PhaseDefinition`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Projects a `PhaseSnapshot` to the `PhaseDefinition` that rebuilds it through the `phaseDefinitionToSnapshot` function, the `definition` field of a journaled phase `add` entry.                                                                                     |
| `taskSnapshotToDefinition`  | function | `(snapshot: TaskSnapshot) => TaskDefinition`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Projects a `TaskSnapshot` to the `TaskDefinition` that rebuilds it through the `taskDefinitionToSnapshot` function, the `definition` field of a journaled task `add` entry.                                                                                         |
| `matchesRunBounds`          | function | `(snapshot: WorkflowSnapshot, timeout: number \| undefined, limit: number) => boolean`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Checks whether the run `timeout` parameter and every bound of a node that can still run are in range, the `valid` axis the `RUN_ADMISSIONS` table reads.                                                                                                            |
| `matchesRetryable`          | function | `(attempts: number, retries: number \| undefined) => boolean`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Checks whether a task that consumed `attempts` parameter launches can launch again, the `retryable` flag the `ATTEMPT_SETTLEMENTS` table reads.                                                                                                                     |
| `computeSweepEvent`         | function | `(workflowStatus: LifecycleStatus, phaseStatus: LifecycleStatus) => Extract<LifecycleEvent, 'stop' \| 'skip'>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Computes the event that settles a `pending` task no attempt holds when its run or phase ends: the `stop` event under a stopped workflow or phase, else the `skip` event.                                                                                            |
| `computeTaskPath`           | function | `(task: { readonly id: string; readonly phase: { readonly id: string; }; }) => readonly [string, string]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Computes the journal path of one task: its phase id, then its own id.                                                                                                                                                                                               |
| `computeNodePath`           | function | `(node: PhaseInterface \| TaskInterface) => readonly [string] \| readonly [string, string]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Computes the journal path of one phase or task: a phase id alone, or a task's phase id and then its own id.                                                                                                                                                         |
| `collectTasks`              | function | `(phases: readonly PhaseInterface[]) => readonly TaskInterface[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Collects the tasks of a list of phases, in phase order and then task order.                                                                                                                                                                                         |
| `matchesStructural`         | function | `(event: WorkflowEntryEvent) => boolean`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Checks whether a journal event is a structural edit: an `add`, `remove`, `move`, or `update` event, which replays through the entity that owns the edit rather than through the fold.                                                                               |
| `computeReplayBase`         | function | `(cached: WorkflowSnapshot \| undefined, entries: readonly WorkflowEntry[]) => readonly [WorkflowSnapshot, readonly WorkflowEntry[]] \| undefined`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Computes where a recovered run's replay begins: the base snapshot and the journal entries to fold over it.                                                                                                                                                          |
| `admitHandlerValue`         | function | `(value: unknown, task: string, ordinal: number) => Result<JSONValue, WorkflowError>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Admits the value a task handler returned as the task's plain JSON result.                                                                                                                                                                                           |
| `rejectFailure`             | function | `<T>(result: Result<Promise<T>, unknown>) => Promise<T>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Returns the promise a successful synchronous call produced, or a promise rejected with the error a failed call threw, so a synchronous throw and a rejection reach one handler.                                                                                     |
| `buildWorkflowOptionFields` | function | `(silence: Guard<number>) => { on: import("@orkestrel/contract").OptionalOptionField<import("@orkestrel/emitter").EmitterHooks<WorkflowEventMap>, import("@orkestrel/emitter").EmitterHooks<WorkflowEventMap>, import("@orkestrel/emitter").EmitterHooks<WorkflowEventMap>>; bail: import("@orkestrel/contract").OptionalOptionField<boolean, boolean, boolean>; error: import("@orkestrel/contract").OptionalOptionField<import("@orkestrel/emitter").EmitterErrorHandler, import("@orkestrel/emitter").EmitterErrorHandler, import("@orkestrel/emitter").EmitterErrorHandler>; phases: import("@orkestrel/contract").OptionalOptionField<Readonly<Record<string, PhaseOptions>>, Readonly<Record<string, PhaseOptions>>, Readonly<Record<string, PhaseOptions>>>; silence: import("@orkestrel/contract").OptionalOptionField<number, number, number>; }` | Builds the option fields a workflow tree resolves from its construction options: the `on` and `error` emitter fields, the `bail` policy, the per-phase `phases` bags, and the `silence` window.                                                                     |

### Constants

The constants hold the catalogs, the subject domains, the four tables, and the store and runner bounds:

| Name                    | Kind  | Signature                                          | Summary                                                                                                                                                                                 |
| ----------------------- | ----- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LIFECYCLE_STATUSES`    | const | `readonly LifecycleStatus[]`                       | Lists every `LifecycleStatus` literal, the `from` axis of the `TASK_TRANSITIONS` table.                                                                                                 |
| `LIFECYCLE_EVENTS`      | const | `readonly LifecycleEvent[]`                        | Lists every `LifecycleEvent` literal, the `event` axis of the `TASK_TRANSITIONS` table.                                                                                                 |
| `RUN_READINESSES`       | const | `readonly RunReadiness[]`                          | Lists every `RunReadiness` literal, the `tree` axis of the `RUN_ADMISSIONS` table.                                                                                                      |
| `RUN_CLAIMS`            | const | `readonly RunClaim[]`                              | Lists every `RunClaim` literal, the `claim` axis of the `RUN_ADMISSIONS` table.                                                                                                         |
| `TASK_FAILURE_ORIGINS`  | const | `readonly TaskFailureOrigin[]`                     | Lists every `TaskFailureOrigin` literal a task failure records.                                                                                                                         |
| `WORKFLOW_ERROR_CODES`  | const | `readonly WorkflowErrorCode[]`                     | Lists every `WorkflowErrorCode` literal a `WorkflowError` instance carries.                                                                                                             |
| `BOOLEAN_VALUES`        | const | `readonly boolean[]`                               | Lists both boolean values, the axis of every boolean subject field.                                                                                                                     |
| `DEFAULT_BAIL`          | const | `boolean`                                          | Names the failure policy a workflow definition that declares no `bail` field runs under: the `false` value records a failed task and completes the workflow.                            |
| `TRANSITION_SUBJECTS`   | const | `readonly TransitionSubject[]`                     | Lists every `TransitionSubject`, the finite domain the `TASK_TRANSITIONS` table settles over.                                                                                           |
| `PRESENCE_SUBJECTS`     | const | `ReadonlyArray<PhasePresence \| WorkflowPresence>` | Lists every `PhasePresence` and `WorkflowPresence`, the finite domain the `STATUS_DERIVATIONS` table settles over.                                                                      |
| `ADMISSION_SUBJECTS`    | const | `readonly AdmissionSubject[]`                      | Lists every `AdmissionSubject`, the finite domain the `RUN_ADMISSIONS` table settles over.                                                                                              |
| `SETTLEMENT_SUBJECTS`   | const | `readonly SettlementSubject[]`                     | Lists every `SettlementSubject`, the finite domain the `ATTEMPT_SETTLEMENTS` table settles over.                                                                                        |
| `TASK_TRANSITIONS`      | const | `LogicalDefinition`                                | Holds the task lifecycle table: which status a task moves to when it takes an event.                                                                                                    |
| `STATUS_DERIVATIONS`    | const | `LogicalDefinition`                                | Holds the status derivation table: which status a phase or a workflow derives from its presence flags.                                                                                  |
| `RUN_ADMISSIONS`        | const | `LogicalDefinition`                                | Holds the run admission table: whether a run enters, whether it stops before its first dispatch, and the code a refusal carries.                                                        |
| `ATTEMPT_SETTLEMENTS`   | const | `LogicalDefinition`                                | Holds the attempt settlement table: which event a task takes when one attempt ends, and the origin a `fail` event records.                                                              |
| `ENTRY_SEQUENCE_WIDTH`  | const | `number`                                           | Holds the width the sequence of a journal entry id is zero-padded to: the digit count of the greatest safe integer, so ids sort as text in sequence order for every safe sequence.      |
| `WORKFLOW_ENTRY_EVENTS` | const | `readonly WorkflowEntryEvent[]`                    | Lists every `WorkflowEntryEvent` literal a journal entry records.                                                                                                                       |
| `WORKFLOW_TABLES`       | const | `WorkflowTableMap`                                 | Holds the table schema a workflow database is created over: the journal `entries` field, the snapshot cache `snapshots` field, and the run queue's pending-work index `jobs` field.     |
| `UNBOUNDED_CONCURRENCY` | const | `number`                                           | Names the queue concurrency an unbounded phase or run queue takes: the largest safe integer, which `@orkestrel/queue` package admits and which spawns only one loop per accepted entry. |
| `GATE_EVENTS`           | const | `readonly ["resume", "skip", "stop"]`              | Lists the workflow, phase, and task events that can open a paused gate: a `resume` event, a `skip` event, and a `stop` event.                                                           |
| `JOURNAL_RETRIES`       | const | `number`                                           | Holds how many times a journal write that a retryable driver refusal left unstored is written again, each after a read of the run's own claim.                                          |

### Definition types

The definition types are the JSON a user interface or a model authors:

| Name                 | Kind      | Signature                                                   | Summary                                                                                                                                                                       |
| -------------------- | --------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TaskDefinition`     | interface | `{ id, name, description?, behavior?, retries?, timeout? }` | Represents the serializable definition of one task: its identity, an optional reference to the behavior it runs, and its optional per-task `retries` and `timeout` overrides. |
| `PhaseDefinition`    | interface | `{ id, name, description?, tasks, concurrency?, bail? }`    | Represents the serializable definition of one phase: its identity, its ordered tasks, an optional resource throttle, and an optional `bail` override of the workflow policy.  |
| `WorkflowDefinition` | interface | `{ id, name, description?, phases, bail? }`                 | Represents the serializable definition of a whole workflow: its identity, its ordered phases, and the `bail` failure policy.                                                  |
| `TaskUpdate`         | interface | `{ name?, description? }`                                   | Represents a declarative partial update to a pending `TaskInterface`.                                                                                                         |
| `PhaseUpdate`        | interface | `{ name?, description?, concurrency?, bail? }`              | Represents a declarative partial update to a pending `PhaseInterface`.                                                                                                        |

### Context types

The context types carry the lineage each node inherits:

| Name              | Kind      | Signature                    | Summary                                                                                                                                                           |
| ----------------- | --------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WorkflowContext` | interface | `{ id, name, description? }` | Represents the ambient context of a workflow: the identity every level inherits.                                                                                  |
| `PhaseContext`    | interface | `{ workflow }`               | Represents the ambient context of a phase: its own identity plus the context of the workflow it belongs to.                                                       |
| `TaskContext`     | interface | `{ phase }`                  | Represents the ambient context of a task: its own identity plus the context of the phase (and, through it, the workflow) it belongs to.                           |
| `WorkflowInput`   | type      | `Partial<WorkflowContext>`   | Represents the minimal data to create a workflow context, a partial `WorkflowContext`.                                                                            |
| `PhaseInput`      | type      | `Partial<PhaseContext>`      | Represents the minimal data to create a phase context, a partial `PhaseContext`.                                                                                  |
| `TaskInput`       | interface | `{ metadata? }`              | Represents the minimal data to create a task context: a partial `TaskContext` plus the open `metadata` bag the task stores and snapshots without interpreting it. |

### Activity types

The activity types describe what a running task reports:

| Name                    | Kind      | Signature                                                | Summary                                                                                                                                                     |
| ----------------------- | --------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TaskSpan`              | interface | `{ id, name, started }`                                  | Represents one identified span a running task reports active, with the moment the span began: the shape `TaskActivityOperation` and `TaskConstraint` share. |
| `TaskActivityOperation` | interface | `{}`                                                     | Represents one operation reported active when a running task's complete frame was accepted.                                                                 |
| `TaskProgress`          | interface | `{ progress, total?, message? }`                         | Represents the aggregate progress a running task reported most recently.                                                                                    |
| `TaskConstraint`        | interface | `{}`                                                     | Represents one constraint reported active when a running task's complete frame was accepted.                                                                |
| `TaskActivityInput`     | interface | `{ note?, progress?, operations?, constraints? }`        | Represents one complete replacement of a running task's observable activity.                                                                                |
| `TaskActivity`          | interface | `{ note?, progress?, operations, constraints, updated }` | Represents the bounded, JSON-serializable activity a task reporter committed most recently.                                                                 |

### Error types

The error types name the code a refusal carries and the options of the error:

| Name                   | Kind      | Signature                                                                                      | Summary                                                         |
| ---------------------- | --------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `WorkflowErrorCode`    | type      | `'TRANSITION' \| 'RESTORE' \| 'MUTATION' \| 'SCHEDULE' \| 'INVARIANT' \| 'CLAIM' \| 'STORAGE'` | Names the machine-readable code of a `WorkflowError`.           |
| `WorkflowErrorOptions` | interface | `{ code, cause?, context? }`                                                                   | Declares the options a `WorkflowError` takes after its message. |

### Logic types

The logic types are the subjects and answers of the four tables:

| Name                 | Kind      | Signature                                                                      | Summary                                                                                                                                                                                                                       |
| -------------------- | --------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LifecycleStatus`    | type      | `'pending' \| 'running' \| 'completed' \| 'failed' \| 'skipped' \| 'stopped'`  | Names the lifecycle vocabulary every level draws from: the `pending` status before it runs, the `running` status while in flight, then one of the terminal states `completed`, `failed`, `skipped`, or `stopped` status.      |
| `LifecycleEvent`     | type      | `'start' \| 'complete' \| 'fail' \| 'skip' \| 'stop'`                          | Names the events a task takes through the `TASK_TRANSITIONS` constant: the `start` event launches an attempt, the `complete` and `fail` events settle a running task, the `skip` and `stop` events end it without an outcome. |
| `PhaseDerivation`    | interface | `{ status, bail }`                                                             | Represents one phase's contribution to the workflow presence fold: its `LifecycleStatus` paired with the effective `bail` policy it runs under.                                                                               |
| `TransitionSubject`  | interface | `{ from, event, retryable }`                                                   | Represents the subject the `TASK_TRANSITIONS` constant reads: the task's current status, the requested event, and whether an attempt remains.                                                                                 |
| `TransitionResult`   | interface | `{ accepted, to, rule }`                                                       | Represents the answer of the `TASK_TRANSITIONS` constant for one `TransitionSubject`.                                                                                                                                         |
| `PhasePresence`      | interface | `{ level, started, open, failed, stopped, completed }`                         | Represents which statuses a phase's tasks hold, the subject the `STATUS_DERIVATIONS` constant reads for a phase.                                                                                                              |
| `WorkflowPresence`   | interface | `{ level, halted, started, open, stopped, completed }`                         | Represents which statuses a workflow's phases hold, the subject the `STATUS_DERIVATIONS` constant reads for a workflow.                                                                                                       |
| `DerivationResult`   | interface | `{ status, rule }`                                                             | Represents the answer of the `STATUS_DERIVATIONS` constant for one presence subject.                                                                                                                                          |
| `RunReadiness`       | type      | `'ready' \| 'empty' \| 'unresolved' \| 'running' \| 'terminal' \| 'destroyed'` | Names whether a tree can enter a run, the `tree` axis of the `RUN_ADMISSIONS` constant.                                                                                                                                       |
| `RunClaim`           | type      | `'claimed' \| 'lost' \| 'unknown'`                                             | Names the outcome of the opening journal claim: the `claimed` outcome (this writer stored the entry), the `lost` outcome (another writer holds the id), or the `unknown` outcome (the write stayed unknown after a read).     |
| `AdmissionSubject`   | interface | `{ tree, valid, claim, aborted }`                                              | Represents the subject the `RUN_ADMISSIONS` constant reads before a run dispatches its first task.                                                                                                                            |
| `AdmissionResult`    | interface | `{ admitted, stopped, code?, rule }`                                           | Represents the answer of the `RUN_ADMISSIONS` constant for one `AdmissionSubject`.                                                                                                                                            |
| `SettlementSubject`  | interface | `{ aborted, expired, rejected, retryable }`                                    | Represents the subject the `ATTEMPT_SETTLEMENTS` constant reads when one attempt ends.                                                                                                                                        |
| `SettlementResult`   | interface | `{ event, origin?, rule }`                                                     | Represents the answer of the `ATTEMPT_SETTLEMENTS` constant: the event the task takes next, with the failure origin a `fail` event records.                                                                                   |
| `LifecycleInterface` | interface | `{ definitions, transition(), derive(), admit(), settle() }`                   | Declares the stateless evaluator every workflow decision goes through: it settles the four tables at construction and answers each question by lookup.                                                                        |
| `LifecycleOptions`   | interface | `{ reason? }`                                                                  | Declares the options for the `createLifecycle` function.                                                                                                                                                                      |

### Result and snapshot types

The result and snapshot types are the JSON a tree serializes to:

| Name                | Kind      | Signature                                                                                                   | Summary                                                                                                                           |
| ------------------- | --------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `TaskFailureOrigin` | type      | `'handler' \| 'timeout' \| 'recovery'`                                                                      | Names where a task failure arose.                                                                                                 |
| `TaskFailure`       | interface | `{ origin, message }`                                                                                       | Represents a normalized JSON-safe task failure persisted without a stack or cause.                                                |
| `TaskResult`        | interface | `{ task, phase, workflow, status, result?, timestamp }`                                                     | Represents the structured outcome of a task: its full lineage, its terminal status, the moment it settled, and its boxed outcome. |
| `TaskSnapshot`      | interface | `{ id, name, description?, status, result?, metadata, attempts, behavior?, retries?, timeout?, activity? }` | Represents a JSON-serializable snapshot of one task's state.                                                                      |
| `PhaseSnapshot`     | interface | `{ id, name, description?, status, override?, bail, concurrency?, tasks }`                                  | Represents a JSON-serializable snapshot of one phase's state.                                                                     |
| `WorkflowSnapshot`  | interface | `{ id, name, description?, status, override?, bail, paused, phases, sequence, created, updated }`           | Represents a JSON-serializable snapshot of a whole workflow at one journal sequence.                                              |

### Journal and store types

The journal and store types declare the entries, rows, stores, and schema of a durable run:

| Name                             | Kind      | Signature                                                                                                                                                                                                                                                                                                                              | Summary                                                                                                                                                                                       |
| -------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WorkflowEntryEvent`             | type      | `'execute' \| LifecycleEvent \| 'add' \| 'remove' \| 'move' \| 'update' \| 'pause' \| 'resume' \| 'restore'`                                                                                                                                                                                                                           | Names what one journal entry records.                                                                                                                                                         |
| `WorkflowEntry`                  | interface | `{ id, run, sequence, event, rule?, owner, timestamp, path, attempt?, result?, snapshot?, definition?, index?, patch? }`                                                                                                                                                                                                               | Represents one append-only journal entry: the record of truth for a run.                                                                                                                      |
| `WorkflowEntryInput`             | type      | `Omit<WorkflowEntry, 'id' \| 'run' \| 'sequence' \| 'owner' \| 'timestamp'>`                                                                                                                                                                                                                                                           | Represents the part of a `WorkflowEntry` a caller supplies; the persistence coordinator fills `id`, `run`, `sequence`, `owner`, and `timestamp` fields.                                       |
| `WorkflowEntryRow`               | interface | `{ id, run, sequence, entry }`                                                                                                                                                                                                                                                                                                         | Represents one row of the journal table: the key columns beside the whole `WorkflowEntry` held as one opaque JSON column, read back as the `unknown` type and admitted on load.               |
| `WorkflowSnapshotRow`            | interface | `{ id, snapshot }`                                                                                                                                                                                                                                                                                                                     | Represents one row of the snapshot table: a workflow `id` field plus its `WorkflowSnapshot` held as one opaque JSON column, read back as the `unknown` type and admitted on the `get` method. |
| `WorkflowSnapshotStoreInterface` | interface | `{ get(), set(), delete() }`                                                                                                                                                                                                                                                                                                           | Declares the point-access cache of `WorkflowSnapshot` values keyed by workflow id.                                                                                                            |
| `WorkflowJournalStoreInterface`  | interface | `{ save(), load(), remove(), clear() }`                                                                                                                                                                                                                                                                                                | Declares the bulk-restore journal of `WorkflowEntry` values: insert-only writes, ordered reads per run, and removal by run.                                                                   |
| `WorkflowTableMap`               | type      | `{ readonly entries: { readonly id: StringShape; readonly run: StringShape; readonly sequence: NumberShape; readonly entry: RawShape; }; readonly snapshots: { readonly id: StringShape; readonly snapshot: RawShape; }; readonly jobs: { readonly id: StringShape; readonly input: StringShape; readonly attempts: NumberShape; }; }` | Represents the table schema `WORKFLOW_TABLES` constant declares: the journal `entries` field, the snapshot cache `snapshots` field, and the run queue's pending-work index `jobs` field.      |
| `WorkflowStorageOptions`         | interface | `{ database }`                                                                                                                                                                                                                                                                                                                         | Declares the options for the `createWorkflowStorage` function.                                                                                                                                |
| `WorkflowStorage`                | interface | `{ journal, snapshots, jobs }`                                                                                                                                                                                                                                                                                                         | Represents the three stores a durable runner composes, bound to one database by the `createWorkflowStorage` function or assembled from in-memory stores.                                      |

### Event maps

The event maps declare what each entity emits:

| Name               | Kind | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Summary                                                                                                               |
| ------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `WorkflowEventMap` | type | `{ readonly start: readonly [id: string]; readonly complete: readonly []; readonly fail: readonly [result: TaskResult]; readonly pause: readonly []; readonly resume: readonly []; readonly skip: readonly []; readonly stop: readonly []; readonly add: readonly [phase: PhaseInterface, index: number]; readonly remove: readonly [phase: PhaseInterface]; readonly move: readonly [phase: PhaseInterface, index: number]; readonly update: readonly [phase: PhaseInterface]; readonly destroy: readonly []; }` | Declares the push observation surface of a `WorkflowInterface`.                                                       |
| `PhaseEventMap`    | type | `{ readonly start: readonly [id: string]; readonly complete: readonly []; readonly fail: readonly [result: TaskResult]; readonly pause: readonly []; readonly resume: readonly []; readonly skip: readonly []; readonly stop: readonly []; readonly add: readonly [task: TaskInterface, index: number]; readonly remove: readonly [task: TaskInterface]; readonly move: readonly [task: TaskInterface, index: number]; readonly update: readonly [task: TaskInterface]; }`                                        | Declares the push observation surface of a `PhaseInterface`, analogous to `WorkflowEventMap` and scoped to one phase. |
| `TaskEventMap`     | type | `{ readonly start: readonly [id: string]; readonly complete: readonly [result: TaskResult]; readonly fail: readonly [result: TaskResult]; readonly pause: readonly []; readonly resume: readonly []; readonly skip: readonly []; readonly stop: readonly []; readonly report: readonly [activity: TaskActivity]; readonly pulse: readonly [activity: TaskActivity]; readonly silence: readonly []; }`                                                                                                             | Declares the push observation surface of a `TaskInterface`.                                                           |

### Option types

The option types declare the runtime options and the construction wiring of each node:

| Name                   | Kind      | Signature                                                           | Summary                                                                                                                                                            |
| ---------------------- | --------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TaskOptions`          | interface | `{ on?, error?, metadata?, silence? }`                              | Declares the runtime options for one `TaskInterface`.                                                                                                              |
| `PhaseOptions`         | interface | `{ on?, error?, tasks? }`                                           | Declares the runtime options for one `PhaseInterface`.                                                                                                             |
| `WorkflowOptions`      | interface | `{ on?, bail?, error?, phases?, silence?, lifecycle?, now? }`       | Declares the runtime options for a `WorkflowInterface`, the root `createWorkflow` function accepts.                                                                |
| `WorkflowMountOptions` | interface | `{ lifecycle, now }`                                                | Declares the resolved options the `Workflow` constructor takes after its snapshot, the consumer's `WorkflowOptions` with the shared evaluator and the clock fixed. |
| `PhaseMountOptions`    | interface | `{ workflow, escalate, options?, bail?, silence?, lifecycle, now }` | Declares the mount options a live `PhaseInterface` takes after its `PhaseSnapshot`, binding the phase to the tree it joins.                                        |
| `TaskMountOptions`     | interface | `{ phase, escalate, options?, silence?, lifecycle, now }`           | Declares the mount options a live `TaskInterface` takes after its `TaskSnapshot`, binding the task to the phase it joins.                                          |

### Entity types

The entity types declare the live tree and its positional managers:

| Name                       | Kind      | Signature                                                                                                                                                                                                                                                                | Summary                                                                                                                                                                                                                                |
| -------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TaskInterface`            | interface | `{ emitter, id, name, description, context, phase, workflow, status, attempts, result, behavior, retries, timeout, activity, silence, silent, paused, start(), complete(), fail(), skip(), stop(), report(), pulse(), lapse(), pause(), resume(), patch(), snapshot() }` | Declares the live leaf state machine for one `TaskDefinition`: an observable task whose `LifecycleStatus` advances only through the `TASK_TRANSITIONS` constant.                                                                       |
| `PhaseInterface`           | interface | `{ emitter, id, name, description, context, workflow, status, bail, concurrency, paused, tasks, task(), results(), skip(), stop(), pause(), resume(), add(), remove(), move(), update(), patch(), snapshot() }`                                                          | Declares the live derived state machine for one `PhaseDefinition`: an observable phase whose status the `STATUS_DERIVATIONS` constant derives from its tasks' presence, unless an override is in force.                                |
| `WorkflowInterface`        | interface | `{ emitter, id, name, description, context, bail, status, phases, paused, destroyed, phase(), results(), skip(), stop(), complete(), pause(), resume(), destroy(), add(), remove(), move(), update(), snapshot() }`                                                      | Declares the live derived state machine for a whole `WorkflowDefinition`: the observable root whose status the `STATUS_DERIVATIONS` constant derives from its phases' presence under the `bail` field, unless an override is in force. |
| `CollectionEntryInterface` | interface | `{ id, status, patch() }`                                                                                                                                                                                                                                                | Declares what the `CollectionInterface` store requires of the entities it holds: a stable `id` field, a gating `LifecycleStatus`, and a `patch` call the store applies after validation.                                               |
| `CollectionInterface`      | interface | `{ count, append(), add(), remove(), move(), update(), entry(), entries() }`                                                                                                                                                                                             | Declares an insertion-ordered store of `CollectionEntryInterface` entities keyed by the `id` field, with the gated mutation quartet a manager delegates to.                                                                            |
| `TaskManagerInterface`     | interface | `{ count, append(), add(), remove(), move(), update(), task(), tasks() }`                                                                                                                                                                                                | Declares the lean child manager of a `PhaseInterface`'s live tasks: positional accessors plus the `count` field, and the gated mutations the phase delegates to after its own gating.                                                  |
| `PhaseManagerInterface`    | interface | `{ count, append(), add(), remove(), move(), update(), phase(), phases() }`                                                                                                                                                                                              | Declares the lean child manager of a `WorkflowInterface`'s live phases, the phase analogue of `TaskManagerInterface`.                                                                                                                  |

### Runner types

The runner types declare the workflow runner, its handlers, and its durability:

| Name                           | Kind      | Signature                                                                                                                                                    | Summary                                                                                                                                                                                                                                                |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WorkflowFunction`             | type      | `(controller: TaskControllerInterface<TResource>) => Promise<JSONValue> \| JSONValue`                                                                        | Declares the registered behavior a task runs, resolved by name through the `WorkflowRegistry`.                                                                                                                                                         |
| `WorkflowRegistry`             | type      | `Readonly<Record<string, WorkflowFunction<TResource>>>`                                                                                                      | Declares the behavior registry: workflow function names mapped to their `WorkflowFunction` handlers.                                                                                                                                                   |
| `TaskControllerInterface`      | interface | `{ signal, aborted, input, task, attempt, paused, resource, report(), pulse(), wait(), results() }`                                                          | Declares the per-attempt handle a `WorkflowFunction` receives: the attempt's abort signal, the task's input and lineage, the leased resource, and read access to settled results.                                                                      |
| `TaskControllerOptions`        | interface | `{ signal, task, attempt, resource, results, report, pulse }`                                                                                                | Declares the construction options of a `TaskControllerInterface`, built by the runner for each attempt.                                                                                                                                                |
| `WorkflowResult`               | interface | `{ workflow, status, results, durable?, fault? }`                                                                                                            | Represents the outcome of one run: the settled live workflow, its final status, the flattened results, and the durability outcome when the runner holds storage.                                                                                       |
| `WorkflowCheckpoint`           | type      | `'initial' \| 'attempt' \| 'settlement' \| 'change' \| 'final'`                                                                                              | Names a runner-owned durability boundary: the opening entry, an attempt's `start` event, an attempt's settlement, a change (a `pause` or `resume` event of the workflow dispatch gate, a forced status, or a structural edit), and the final snapshot. |
| `WorkflowFault`                | interface | `{ checkpoint, message, task?, attempt? }`                                                                                                                   | Represents a normalized durability failure surfaced as run result data.                                                                                                                                                                                |
| `WorkflowPersistenceInterface` | interface | `{ sequence, fault, record(), finalize(), detach() }`                                                                                                        | Declares the per-run journal writer a durable run composes: it appends each entry before the effect it permits and caches the fold as a snapshot.                                                                                                      |
| `WorkflowPersistenceOptions`   | interface | `{ workflow, storage, owner, now, sequence? }`                                                                                                               | Declares the construction options of a `WorkflowPersistenceInterface`.                                                                                                                                                                                 |
| `WorkflowRunOptions`           | type      | `Omit<WorkflowOptions, 'lifecycle' \| 'now'> & { readonly signal?: AbortSignal; readonly timeout?: number; readonly budget?: BudgetInterface<TokenUsage>; }` | Declares the options for one `WorkflowRunnerInterface.execute` call: the tree's construction options beside the run bounds.                                                                                                                            |
| `WorkflowRunnerEventMap`       | type      | `{ readonly start: readonly [workflow: WorkflowInterface]; readonly finish: readonly [result: WorkflowResult]; }`                                            | Declares the push observation surface of a `WorkflowRunnerInterface`.                                                                                                                                                                                  |
| `WorkflowRunnerOptions`        | interface | `{ on?, error?, pacer?, functions?, storage?, lifecycle?, concurrency?, owner?, now?, pool? }`                                                               | Declares the options for the `createWorkflowRunner` function without a pool, so every handler reads the `controller.resource` field as the `undefined` value.                                                                                          |
| `PooledWorkflowRunnerOptions`  | interface | `{ functions?, pool }`                                                                                                                                       | Declares the options for the `createWorkflowRunner` function with a pool: the no-pool fields beside a required `pool` option and a registry whose handlers read the leased resource.                                                                   |
| `WorkflowRunnerMountOptions`   | interface | `{ pacer, functions, lifecycle, now, owner }`                                                                                                                | Declares the parameter of the `WorkflowRunner` constructor: the options `createWorkflowRunner` function resolves from either options form, with every default applied.                                                                                 |
| `WorkflowRunnerInterface`      | interface | `{ emitter, execute(), restore(), destroy() }`                                                                                                               | Declares the shell that runs a live `WorkflowInterface` tree: phases in order, tasks concurrent through one queue per phase, every decision taken from `LifecycleInterface`.                                                                           |

### Registry types

The registry types declare the workflow manager:

| Name                          | Kind      | Signature                                                                      | Summary                                                                                                                                                       |
| ----------------------------- | --------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WorkflowManagerOptions`      | interface | `{ store?, lifecycle?, now? }`                                                 | Declares the options for the `createWorkflowManager` function.                                                                                                |
| `WorkflowManagerMountOptions` | interface | `{ lifecycle, now }`                                                           | Declares the resolved options the `WorkflowManager` constructor takes, the consumer's `WorkflowManagerOptions` with the shared evaluator and the clock fixed. |
| `WorkflowManagerInterface`    | interface | `{ count, workflow(), workflows(), add(), open(), save(), remove(), clear() }` | Declares a store-backed registry of `WorkflowInterface` values keyed by the `id` field, in insertion order.                                                   |

### Flow types

The flow types declare the generic runner, its controller, its pacer, and the host operation:

| Name                      | Kind      | Signature                                                                                                                                                                                                                                                                                                                                           | Summary                                                                                                                                                                                                            |
| ------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FlowPacerPriority`       | type      | `'user' \| 'normal' \| 'background'`                                                                                                                                                                                                                                                                                                                | Names the relative urgency hint for cooperative pacing.                                                                                                                                                            |
| `FlowPacerOptions`        | interface | `{ priority?, signal? }`                                                                                                                                                                                                                                                                                                                            | Declares the options for a single cooperative yield or delay.                                                                                                                                                      |
| `FlowPacerInterface`      | interface | `{ yield(), delay() }`                                                                                                                                                                                                                                                                                                                              | Declares a cooperative pacing seam whose each method returns a promise that resolves when the host gives the caller its next turn, or after a delay; it takes no task and orders no work.                          |
| `FlowRunnerEventMap`      | type      | `{ readonly start: readonly []; readonly launch: readonly [id: string]; readonly spawn: readonly [id: string, parent: string \| undefined]; readonly complete: readonly [id: string]; readonly fail: readonly [id: string, error: unknown]; readonly finish: readonly [results: readonly TResult[]]; readonly abort: readonly [reason: unknown]; }` | Declares the push observation surface of a `FlowRunnerInterface`, the run lifecycle a fire-and-forget observer subscribes to beside the eventual `execute` result.                                                 |
| `FlowControllerInterface` | interface | `{ id, input, signal, aborted, attempt, spawn(), abort() }`                                                                                                                                                                                                                                                                                         | Declares the per-unit handle a `FlowHandler` receives.                                                                                                                                                             |
| `FlowControllerOptions`   | interface | `{ id, abort, signal, spawn, attempt }`                                                                                                                                                                                                                                                                                                             | Declares the construction options for a `FlowControllerInterface`, the bag its constructor takes after the unit's positional `input` field.                                                                        |
| `FlowHandler`             | type      | `(controller: FlowControllerInterface<TInput, TResult>) => Promise<TResult> \| TResult`                                                                                                                                                                                                                                                             | Runs one unit's work, given its `FlowControllerInterface`.                                                                                                                                                         |
| `FlowEntryOptions`        | interface | `{ retries?, timeout? }`                                                                                                                                                                                                                                                                                                                            | Declares the per-entry reliability overrides for one unit, resolved from the unit's input through `FlowRunnerOptions.entries`.                                                                                     |
| `FlowRunnerOptions`       | interface | `{ on?, error?, handler, concurrency?, retries?, timeout?, entries? }`                                                                                                                                                                                                                                                                              | Declares the options for the `createFlowRunner` function.                                                                                                                                                          |
| `FlowRunnerInterface`     | interface | `{ emitter, count, stopped, paused, execute(), spawn(), abort(), pause(), resume(), stop(), destroy() }`                                                                                                                                                                                                                                            | Declares a runner over one flow: a flat, dynamic set of units, the declared inputs plus the siblings they spawn, run through one bounded queue, with results ordered declared units first and spawned units after. |
| `HostOperationFunction`   | type      | `(complete: () => void, fail: (error: unknown) => void) => () => void`                                                                                                                                                                                                                                                                              | Arms one host operation and returns its abort closure.                                                                                                                                                             |
| `HostOperationInterface`  | interface | `{ promise }`                                                                                                                                                                                                                                                                                                                                       | Exposes the settlement of one owned host operation.                                                                                                                                                                |
| `HostOperationOptions`    | interface | `{ signal? }`                                                                                                                                                                                                                                                                                                                                       | Declares the options for one owned host operation.                                                                                                                                                                 |

### Browser face

The browser face, published as `@orkestrel/workflow/browser`, holds the host pacers of a page:

| Name                 | Kind      | Signature                                                                    | Summary                                                                                                                                                                                                                                                   |
| -------------------- | --------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HostPairInterface`  | interface | `{ request(), clear() }`                                                     | Declares one host scheduling pair: a request function that arms a callback and returns a numeric handle, and a clear function that withdraws the request that handle names.                                                                               |
| `POST_TASK_PRIORITY` | const     | `Readonly<Record<FlowPacerPriority, string>>`                                | Maps each portable `FlowPacerPriority` to the priority of the host `postTask` method: the `user` priority to the `'user-blocking'` value, the `normal` priority to the `'user-visible'` value, and the `background` priority to the `'background'` value. |
| `readHostPair`       | function  | `(requestName: string, clearName: string) => HostPairInterface \| undefined` | Reads two named `globalThis` members as one host scheduling pair.                                                                                                                                                                                         |
| `createBrowserPacer` | function  | `() => FlowPacerInterface`                                                   | Creates the browser `FlowPacerInterface` whose `yield` method resumes the caller in a host task at the requested priority, or on a zero-delay timer where the host posts no task.                                                                         |
| `createFramePacer`   | function  | `() => FlowPacerInterface`                                                   | Creates the frame `FlowPacerInterface` whose `yield` method resumes the caller before the next paint, or on a zero-delay timer where the host requests no frame.                                                                                          |
| `createIdlePacer`    | function  | `() => FlowPacerInterface`                                                   | Creates the idle `FlowPacerInterface` whose `yield` method resumes the caller when the host is idle, or on a zero-delay timer where the host requests no idle callback.                                                                                   |
| `BrowserPacer`       | class     | `new () => FlowPacerInterface`                                               | Represents the browser pacer: the `yield` method resumes the caller in a host task at the priority the `priority` option names, and the `delay` method resumes it after a real timer.                                                                     |
| `IdlePacer`          | class     | `new () => FlowPacerInterface`                                               | Represents the idle pacer: the `yield` method resumes the caller when the host is idle, and the `delay` method resumes it after a real timer.                                                                                                             |
| `FramePacer`         | class     | `new () => FlowPacerInterface`                                               | Represents the frame pacer: the `yield` method resumes the caller before the next paint, and the `delay` method resumes it after a real timer.                                                                                                            |

### Server face

The server face, published as `@orkestrel/workflow/server`, holds the Node pacer:

| Name              | Kind     | Signature                      | Summary                                                                                                                                                    |
| ----------------- | -------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createNodePacer` | function | `() => FlowPacerInterface`     | Creates the Node `FlowPacerInterface` whose `yield` method resumes the caller on a later host turn and whose `delay` method resumes it after a real timer. |
| `NodePacer`       | class    | `new () => FlowPacerInterface` | Represents the Node pacer: the `yield` method resumes the caller on a later host turn, and the `delay` method resumes it after a real timer.               |

## Methods

Each class implements its `{Class}Interface` interface exactly, so an interface table is also
the method surface of its class. A class that implements an interface of another name, such as
the four stores and the four host pacers, carries its own table.

#### `LifecycleInterface`

The `LifecycleInterface` interface declares these methods:

| Method       | Returns            | Summary                                                                                        |
| ------------ | ------------------ | ---------------------------------------------------------------------------------------------- |
| `transition` | `TransitionResult` | Answers whether a task takes an event, and the status it moves to.                             |
| `derive`     | `DerivationResult` | Derives a phase or workflow status from which statuses its children hold.                      |
| `admit`      | `AdmissionResult`  | Decides whether a run enters, and whether it stops before dispatch.                            |
| `settle`     | `SettlementResult` | Decides which event an ended attempt applies among abort, expiry, a thrown error, and a retry. |

#### `WorkflowSnapshotStoreInterface`

The `WorkflowSnapshotStoreInterface` interface declares these methods:

| Method   | Returns                                  | Summary                                                                                            |
| -------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `get`    | `Promise<WorkflowSnapshot \| undefined>` | Resolves the stored snapshot for the `id` parameter, or the `undefined` value when none is stored. |
| `set`    | `Promise<void>`                          | Inserts or replaces a snapshot under its own `id` field.                                           |
| `delete` | `Promise<void>`                          | Drops a snapshot by id; an absent id is a no-op.                                                   |

#### `WorkflowJournalStoreInterface`

The `WorkflowJournalStoreInterface` interface declares these methods:

| Method   | Returns                             | Summary                                                                                                             |
| -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `save`   | `Promise<void>`                     | Inserts one entry under its own `id` field, never replacing a stored entry.                                         |
| `load`   | `Promise<readonly WorkflowEntry[]>` | Lists the entries of one run in ascending the `sequence` field, from the first sequence past the `after` parameter. |
| `remove` | `Promise<void>`                     | Drops every entry of one run; an absent run is a no-op.                                                             |
| `clear`  | `Promise<void>`                     | Drops every entry of every run.                                                                                     |

#### `TaskInterface`

The `TaskInterface` interface declares these methods:

| Method     | Returns                               | Summary                                                                                                                           |
| ---------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `start`    | `void`                                | Launches the next attempt, from the `pending` status or from a retrying `running` status, and emits the `start` event.            |
| `complete` | `void`                                | Settles this running task with the `completed` status, boxing its value as a `Success` result.                                    |
| `fail`     | `void`                                | Settles this running task with the `failed` status, boxing a normalized failure as a `Failure` result.                            |
| `skip`     | `void`                                | Moves this task to the `skipped` status and emits the `skip` event.                                                               |
| `stop`     | `void`                                | Moves this task to the `stopped` status and emits the `stop` event, so a driving runner aborts its attempt.                       |
| `report`   | `Result<TaskActivity, WorkflowError>` | Replaces the complete observable activity of this running task and clears the `silent` field.                                     |
| `pulse`    | `boolean`                             | Confirms liveness without replacing the activity, and clears the `silent` field.                                                  |
| `lapse`    | `boolean`                             | Records that the runner's silence window elapsed with no report or pulse, sets the `silent` field, and emits the `silence` event. |
| `pause`    | `void`                                | Closes this task's cooperative gate while pending or running; idempotent.                                                         |
| `resume`   | `void`                                | Opens this task's cooperative gate; idempotent.                                                                                   |
| `patch`    | `void`                                | Applies a validated declarative patch to this pending task.                                                                       |
| `snapshot` | `TaskSnapshot`                        | Serializes this task's identity, status, result, metadata, attempts, settings, and activity.                                      |

#### `PhaseInterface`

The `PhaseInterface` interface declares these methods:

| Method     | Returns                                | Summary                                                                                                                             |
| ---------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `task`     | `TaskInterface \| undefined`           | Looks up one live task by its `id` parameter.                                                                                       |
| `results`  | `readonly TaskResult[]`                | Lists the settled tasks' results in positional order.                                                                               |
| `skip`     | `void`                                 | Forces this phase to the `skipped` status; a no-op after the status is terminal.                                                    |
| `stop`     | `void`                                 | Forces this phase to the `stopped` status; a no-op after the status is terminal.                                                    |
| `pause`    | `void`                                 | Closes the phase gate; a no-op when paused or terminal.                                                                             |
| `resume`   | `void`                                 | Opens the phase gate; a no-op unless paused.                                                                                        |
| `add`      | `Result<TaskInterface, WorkflowError>` | Mints a live task from the `definition` parameter and inserts it into this phase.                                                   |
| `remove`   | `Result<TaskInterface, WorkflowError>` | Removes the pending task that `id` parameter names; accepted only while this phase is in the `pending` status.                      |
| `move`     | `Result<TaskInterface, WorkflowError>` | Repositions the pending task that `id` parameter names; accepted only while this phase is in the `pending` status.                  |
| `update`   | `Result<TaskInterface, WorkflowError>` | Applies a validated patch to the pending task that `id` parameter names; accepted only while this phase is in the `pending` status. |
| `patch`    | `void`                                 | Applies a validated declarative patch to this pending phase.                                                                        |
| `snapshot` | `PhaseSnapshot`                        | Serializes this phase and its tasks.                                                                                                |

#### `WorkflowInterface`

The `WorkflowInterface` interface declares these methods:

| Method     | Returns                                 | Summary                                                                                                                                                                                                          |
| ---------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phase`    | `PhaseInterface \| undefined`           | Looks up one live phase by its `id` parameter.                                                                                                                                                                   |
| `results`  | `readonly TaskResult[]`                 | Lists every settled task's result across all phases, in positional order.                                                                                                                                        |
| `skip`     | `void`                                  | Forces this workflow to the `skipped` status; a no-op after the status is terminal.                                                                                                                              |
| `stop`     | `void`                                  | Forces this workflow to the `stopped` status; a no-op after the status is terminal.                                                                                                                              |
| `complete` | `void`                                  | Forces a pending, task-free workflow to the `completed` status; a no-op otherwise.                                                                                                                               |
| `pause`    | `void`                                  | Closes the workflow dispatch gate; a no-op when paused, terminal, or destroyed.                                                                                                                                  |
| `resume`   | `void`                                  | Opens the workflow dispatch gate; a no-op unless paused.                                                                                                                                                         |
| `destroy`  | `void`                                  | Tears this workflow down: marks it destroyed, forces non-terminal nodes to the `stopped` status, emits the `destroy` event, then destroys the task, phase, and workflow emitters in ownership order; idempotent. |
| `add`      | `Result<PhaseInterface, WorkflowError>` | Mints a live phase and its tasks from the `definition` parameter and inserts it into this workflow.                                                                                                              |
| `remove`   | `Result<PhaseInterface, WorkflowError>` | Removes the pending phase that `id` parameter names from the pending suffix.                                                                                                                                     |
| `move`     | `Result<PhaseInterface, WorkflowError>` | Repositions the pending phase that `id` parameter names within the pending suffix.                                                                                                                               |
| `update`   | `Result<PhaseInterface, WorkflowError>` | Applies a validated patch to the pending phase that `id` parameter names within the pending suffix.                                                                                                              |
| `snapshot` | `WorkflowSnapshot`                      | Serializes the whole live tree at the journal sequence the tree last folded.                                                                                                                                     |

#### `CollectionEntryInterface`

The `CollectionEntryInterface` interface declares these methods:

| Method  | Returns | Summary                                          |
| ------- | ------- | ------------------------------------------------ |
| `patch` | `void`  | Applies an already validated patch to the entry. |

#### `CollectionInterface`

The `CollectionInterface` interface declares these methods:

| Method    | Returns                         | Summary                                                                                       |
| --------- | ------------------------------- | --------------------------------------------------------------------------------------------- |
| `append`  | `void`                          | Adds the `entry` parameter at the end, throwing a `MUTATION` error on a duplicate `id` field. |
| `add`     | `Result<TEntry, WorkflowError>` | Inserts the `entry` parameter at the `index` parameter.                                       |
| `remove`  | `Result<TEntry, WorkflowError>` | Removes the pending entity that `id` parameter names.                                         |
| `move`    | `Result<TEntry, WorkflowError>` | Repositions the pending entity that `id` parameter names to the `index` parameter.            |
| `update`  | `Result<TEntry, WorkflowError>` | Applies a validated patch to the pending entity that `id` parameter names.                    |
| `entry`   | `TEntry \| undefined`           | Looks up one stored entity by its `id` parameter.                                             |
| `entries` | `readonly TEntry[]`             | Lists every stored entity in positional order.                                                |

#### `TaskManagerInterface`

The `TaskManagerInterface` interface declares these methods:

| Method   | Returns                                | Summary                                                                                      |
| -------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `append` | `void`                                 | Adds the `task` parameter at the end, throwing a `MUTATION` error on a duplicate `id` field. |
| `add`    | `Result<TaskInterface, WorkflowError>` | Inserts the `task` parameter at the `index` parameter.                                       |
| `remove` | `Result<TaskInterface, WorkflowError>` | Removes the pending task that `id` parameter names.                                          |
| `move`   | `Result<TaskInterface, WorkflowError>` | Repositions the pending task that `id` parameter names to the `index` parameter.             |
| `update` | `Result<TaskInterface, WorkflowError>` | Applies a validated `TaskUpdate` to the pending task that `id` parameter names.              |
| `task`   | `TaskInterface \| undefined`           | Looks up one held task by its `id` parameter.                                                |
| `tasks`  | `readonly TaskInterface[]`             | Lists the held tasks in positional order.                                                    |

#### `PhaseManagerInterface`

The `PhaseManagerInterface` interface declares these methods:

| Method   | Returns                                 | Summary                                                                                       |
| -------- | --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `append` | `void`                                  | Adds the `phase` parameter at the end, throwing a `MUTATION` error on a duplicate `id` field. |
| `add`    | `Result<PhaseInterface, WorkflowError>` | Inserts the `phase` parameter at the `index` parameter.                                       |
| `remove` | `Result<PhaseInterface, WorkflowError>` | Removes the pending phase that `id` parameter names.                                          |
| `move`   | `Result<PhaseInterface, WorkflowError>` | Repositions the pending phase that `id` parameter names to the `index` parameter.             |
| `update` | `Result<PhaseInterface, WorkflowError>` | Applies a validated `PhaseUpdate` to the pending phase that `id` parameter names.             |
| `phase`  | `PhaseInterface \| undefined`           | Looks up one held phase by its `id` parameter.                                                |
| `phases` | `readonly PhaseInterface[]`             | Lists the held phases in positional order.                                                    |

#### `TaskControllerInterface`

The `TaskControllerInterface` interface declares these methods:

| Method    | Returns                               | Summary                                                                                                                        |
| --------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `report`  | `Result<TaskActivity, WorkflowError>` | Replaces this running task's complete observable activity.                                                                     |
| `pulse`   | `boolean`                             | Confirms liveness without replacing activity.                                                                                  |
| `wait`    | `Promise<void>`                       | Parks while any workflow, phase, or task gate is paused, or until the signal aborts; a gate whose node is terminal reads open. |
| `results` | `readonly TaskResult[]`               | Lists every settled task's result across finished phases.                                                                      |

#### `WorkflowPersistenceInterface`

The `WorkflowPersistenceInterface` interface declares these methods:

| Method     | Returns            | Summary                                                                             |
| ---------- | ------------------ | ----------------------------------------------------------------------------------- |
| `record`   | `Promise<boolean>` | Appends one entry at the next sequence.                                             |
| `finalize` | `Promise<boolean>` | Stops observing the tree and writes the snapshot cache at the last stored sequence. |
| `detach`   | `void`             | Stops observing the live tree; idempotent.                                          |

#### `WorkflowRunnerInterface`

The `WorkflowRunnerInterface` interface declares these methods:

| Method    | Returns                              | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `execute` | `Promise<WorkflowResult>`            | Builds the live tree from a definition and runs it to a terminal `WorkflowResult`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `restore` | `Promise<readonly WorkflowResult[]>` | Restores every outstanding run from storage, one read and no polling.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `destroy` | `Promise<void>`                      | Aborts every run in flight, awaits each run's settlement and its final writes, awaits each queue's cleanup and the run queue's, destroys the runner's one pool when it has one, then destroys the emitter last; idempotent. Destroying the run queue empties its job store. A failed teardown still destroys the emitter and rejects with a `WorkflowError` instance: the `STORAGE` code for a failed job-store removal in the run queue, and the `SCHEDULE` code for a failed pool cleanup or a failure in both. |

#### `WorkflowManagerInterface`

The `WorkflowManagerInterface` interface declares these methods:

| Method      | Returns                                   | Summary                                                                                                 |
| ----------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `workflow`  | `WorkflowInterface \| undefined`          | Looks up one registered workflow by its `id` parameter.                                                 |
| `workflows` | `readonly WorkflowInterface[]`            | Lists the registered workflows in insertion order.                                                      |
| `add`       | `WorkflowInterface`                       | Mints a live workflow from the `definition` parameter and registers it under the `definition.id` field. |
| `open`      | `Promise<WorkflowInterface \| undefined>` | Resolves a workflow by id from the registry, or hydrates it from the `store` option.                    |
| `save`      | `Promise<boolean>`                        | Persists a registered workflow's snapshot to the `store` option.                                        |
| `remove`    | `void`                                    | Drops every registered workflow, one at a time.                                                         |
| `clear`     | `void`                                    | Empties the registry, dropping every registered workflow.                                               |

#### `FlowPacerInterface`

The `FlowPacerInterface` interface declares these methods:

| Method  | Returns         | Summary                                                                         |
| ------- | --------------- | ------------------------------------------------------------------------------- |
| `yield` | `Promise<void>` | Yields control back to the host so other work (I/O, timers, rendering) can run. |
| `delay` | `Promise<void>` | Waits at least `ms` milliseconds.                                               |

#### `FlowControllerInterface`

The `FlowControllerInterface` interface declares these methods:

| Method  | Returns            | Summary                                                                 |
| ------- | ------------------ | ----------------------------------------------------------------------- |
| `spawn` | `Promise<TResult>` | Adds a sibling unit to the run; returns its result promise.             |
| `abort` | `void`             | Aborts this unit by firing its `signal` field with the optional reason. |

#### `FlowRunnerInterface`

The `FlowRunnerInterface` interface declares these methods:

| Method    | Returns                         | Summary                                                                                                  |
| --------- | ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `execute` | `Promise<readonly TResult[]>`   | Runs all `inputs` parameter, and anything they spawn, to completion and resolves their results in order. |
| `spawn`   | `Promise<TResult> \| undefined` | Injects one more unit into a run already in flight, from outside any unit's handler.                     |
| `abort`   | `Promise<void>`                 | Aborts every in-flight and pending unit and the backing queue, so a running `execute` call rejects.      |
| `pause`   | `void`                          | Suspends dispatch, resumable; idempotent.                                                                |
| `resume`  | `void`                          | Continues a paused runner; idempotent.                                                                   |
| `stop`    | `Promise<void>`                 | Ends the runner permanently without dispatching a further unit; idempotent.                              |
| `destroy` | `Promise<void>`                 | Tears the runner down, awaiting backing-queue cleanup before destroying the emitter last.                |

#### `HostPairInterface`

The `HostPairInterface` interface declares these methods:

| Method    | Returns  | Summary                                                                |
| --------- | -------- | ---------------------------------------------------------------------- |
| `request` | `number` | Arms the callback with the host and returns the handle of the request. |
| `clear`   | `void`   | Withdraws the request that the handle names.                           |

#### `InMemoryWorkflowJournalStore`

The `InMemoryWorkflowJournalStore` class implements these methods:

| Method   | Returns                             | Summary                                                                                             |
| -------- | ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| `save`   | `Promise<void>`                     | Inserts one entry under its own id, never replacing a stored entry.                                 |
| `load`   | `Promise<readonly WorkflowEntry[]>` | Lists the entries of one run in ascending sequence, from the first sequence past the `after` bound. |
| `remove` | `Promise<void>`                     | Drops every entry of one run; an absent run is a no-op.                                             |
| `clear`  | `Promise<void>`                     | Drops every entry of every run.                                                                     |

#### `DatabaseWorkflowJournalStore`

The `DatabaseWorkflowJournalStore` class implements these methods:

| Method   | Returns                             | Summary                                                                                              |
| -------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `save`   | `Promise<void>`                     | Inserts one entry under its own id through the table's `add` method, never replacing a stored entry. |
| `load`   | `Promise<readonly WorkflowEntry[]>` | Lists the entries of one run in ascending sequence, from the first sequence past the `after` bound.  |
| `remove` | `Promise<void>`                     | Drops every entry of one run; an absent run is a no-op.                                              |
| `clear`  | `Promise<void>`                     | Drops every entry of every run.                                                                      |

#### `InMemoryWorkflowSnapshotStore`

The `InMemoryWorkflowSnapshotStore` class implements these methods:

| Method   | Returns                                  | Summary                                                                                                     |
| -------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `get`    | `Promise<WorkflowSnapshot \| undefined>` | Resolves an admitted copy of the snapshot stored under an id, or the `undefined` value when none is stored. |
| `set`    | `Promise<void>`                          | Inserts or replaces a snapshot under its own id.                                                            |
| `delete` | `Promise<void>`                          | Drops a snapshot by id; an absent id is a no-op.                                                            |

#### `DatabaseWorkflowSnapshotStore`

The `DatabaseWorkflowSnapshotStore` class implements these methods:

| Method   | Returns                                  | Summary                                                                                          |
| -------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `get`    | `Promise<WorkflowSnapshot \| undefined>` | Resolves the admitted snapshot stored under an id, or the `undefined` value when none is stored. |
| `set`    | `Promise<void>`                          | Inserts or replaces a snapshot under its own id.                                                 |
| `delete` | `Promise<void>`                          | Drops a snapshot by id; an absent id is a no-op.                                                 |

#### `BrowserPacer`

The `BrowserPacer` class implements these methods:

| Method  | Returns         | Summary                                                                                    |
| ------- | --------------- | ------------------------------------------------------------------------------------------ |
| `yield` | `Promise<void>` | Resumes the caller in a host task through the `postTask` method, or on a zero-delay timer. |
| `delay` | `Promise<void>` | Resumes the caller after the `ms` interval, through the `setTimeout` function.             |

#### `IdlePacer`

The `IdlePacer` class implements these methods:

| Method  | Returns         | Summary                                                                                             |
| ------- | --------------- | --------------------------------------------------------------------------------------------------- |
| `yield` | `Promise<void>` | Resumes the caller when the host is idle, or on a zero-delay timer where idle callbacks are absent. |
| `delay` | `Promise<void>` | Resumes the caller after the `ms` interval, through the `setTimeout` function.                      |

#### `FramePacer`

The `FramePacer` class implements these methods:

| Method  | Returns         | Summary                                                                                             |
| ------- | --------------- | --------------------------------------------------------------------------------------------------- |
| `yield` | `Promise<void>` | Resumes the caller before the next paint, or on a zero-delay timer where frame requests are absent. |
| `delay` | `Promise<void>` | Resumes the caller after the `ms` interval, through the `setTimeout` function.                      |

#### `NodePacer`

The `NodePacer` class implements these methods:

| Method  | Returns         | Summary                                                                        |
| ------- | --------------- | ------------------------------------------------------------------------------ |
| `yield` | `Promise<void>` | Resumes the caller on a later host turn, through the `setImmediate` function.  |
| `delay` | `Promise<void>` | Resumes the caller after the `ms` interval, through the `setTimeout` function. |

## Decisions

### The four tables

Each table is deep-frozen `LogicalDefinition` data whose `reasoning` field is `'logical'` and
whose `strategy` field is `'forward'`, and each rule carries an `id` field such as
`runAdmission-8`. The `Lifecycle` class evaluates each table over its finite subject domain (the
`TRANSITION_SUBJECTS`, `PRESENCE_SUBJECTS`, `ADMISSION_SUBJECTS`, and `SETTLEMENT_SUBJECTS`
constants) and fails closed: a table that does not settle to exactly one met rule per subject
throws an `INVARIANT` error from the constructor. A subject outside the domain (a missing,
extra, or mistyped field) has no answer, and the lookup throws an `INVARIANT` error.

The following fence asks each table one question:

```ts
import { createLifecycle } from '@orkestrel/workflow'

const lifecycle = createLifecycle()
lifecycle.transition({ from: 'pending', event: 'start', retryable: true }).to // 'running'
lifecycle.transition({ from: 'completed', event: 'start', retryable: true }).accepted // false
lifecycle.derive({
	level: 'phase',
	started: true,
	open: false,
	failed: false,
	stopped: false,
	completed: true,
}).status // 'completed'
lifecycle.admit({ tree: 'ready', valid: true, claim: 'claimed', aborted: false }).admitted // true
lifecycle.settle({ aborted: false, expired: true, rejected: false, retryable: false }).origin
// 'timeout'
```

The reason engine refuses a conclusion that asserts a `false` value, so a table concludes a
boolean answer through complementary flags. The `TASK_TRANSITIONS` table asserts the `accepted`
flag or the `refused` flag. The `RUN_ADMISSIONS` table asserts the `refused` flag with a `code`
field, or the `admitted` flag with one of the complementary `stopped` and `dispatched` flags. The
`ruleToTransition` and `ruleToAdmission` helpers project those flags into the boolean
`accepted`, `admitted`, and `stopped` fields of the `TransitionResult` and `AdmissionResult`
types.

### Share one evaluator

A `Lifecycle` instance settles all four tables each time it is constructed. The
`createWorkflow`, `createWorkflowManager`, and `createWorkflowRunner` factories each build one
when the `lifecycle` option is absent, and every node of one tree, every tree of one manager, and
every run of one runner share it. A caller of repeated `createWorkflow` calls passes one
`createLifecycle` result, as the following fence shows:

```ts
import { createLifecycle, createWorkflow } from '@orkestrel/workflow'

const lifecycle = createLifecycle()
const first = createWorkflow({ id: 'first', name: 'First', phases: [] }, { lifecycle })
const second = createWorkflow({ id: 'second', name: 'Second', phases: [] }, { lifecycle })
first.status // 'pending'
second.status // 'pending'
```

### Status derivation and edits

A task's status moves only through the `TASK_TRANSITIONS` table, and a refused event throws a
`TRANSITION` error with the status unchanged. A phase folds its tasks into a `PhasePresence`
subject and a workflow folds its phases into a `WorkflowPresence` subject; each flag says whether
at least one child holds that state, never how many do. A `skip` or `stop` call forces a phase or
a workflow status, and the forced status survives a snapshot. Under the `bail` policy `false`, a
failed task is recorded and the workflow still completes; under `true`, the first failure fails
the whole workflow.

A workflow accepts phase edits only within its pending suffix, the contiguous trailing run of
`pending` phases. A phase accepts the `add`, `remove`, `move`, and `update` edits of its tasks
while it is `pending`, sits within that suffix, and its workflow is not terminal; a `running`
phase accepts only a pure append. A pending phase refuses every task edit after a
`workflow.stop()` call, and so does a pending phase before the pending suffix. Each edit returns
a `Result` value whose failure is a `MUTATION` error. A definition that its contract refuses or
that repeats an id within itself lists every contract fault under the `context.faults` field and
the path of every repeated id under the `context.duplicates` field: a phase definition whose two
tasks share an id fails with an empty `faults` list beside the `[['tasks', '1', 'id']]`
duplicates list. A patch that its contract refuses lists every fault under the `context.faults`
field, an empty list for a patch that changes nothing. Every other refusal carries no `faults`
field: a `phase.remove('absent')` call that names no task fails with the
`context: { id: 'absent' }` value. The following example edits a pending tree:

```ts
import { createWorkflow } from '@orkestrel/workflow'

const workflow = createWorkflow({
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
})
const build = workflow.phase('build')
build?.add({ id: 'lint', name: 'Lint' }).success // true
build?.move('lint', 0).success // true
build?.update('lint', { name: 'Lint sources' }).success // true
build?.patch({ description: 'Compiles and lints' })
build?.task('lint')?.name // 'Lint sources'
build?.snapshot().tasks.map((task) => task.id) // ['lint', 'compile']
workflow.add({ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload' }] }).success // true
workflow.move('ship', 0).success // true
workflow.update('ship', { name: 'Publish' }).success // true
workflow.snapshot().phases.map((phase) => phase.name) // ['Publish', 'Build']
```

The `Collection` class is the store both managers delegate to: the `append` method throws on a
repeated id, and the `entries` and `entry` methods read the stored entities:

```ts
import { Collection, createWorkflow, taskUpdateContract } from '@orkestrel/workflow'
import type { TaskInterface, TaskUpdate } from '@orkestrel/workflow'

const workflow = createWorkflow({
	id: 'docs',
	name: 'Docs',
	phases: [{ id: 'write', name: 'Write', tasks: [{ id: 'draft', name: 'Draft' }] }],
})
const tasks = new Collection<TaskInterface, TaskUpdate>(taskUpdateContract)
for (const task of workflow.phase('write')?.tasks.tasks() ?? []) tasks.append(task)
tasks.entries().map((task) => task.id) // ['draft']
tasks.entry('draft')?.name // 'Draft'
```

A task moves through its lifecycle by the `start`, `complete`, `fail`, `skip`, and `stop`
methods; the runner calls them, and a caller outside a runner can too:

```ts
import { createWorkflow } from '@orkestrel/workflow'

const workflow = createWorkflow({
	id: 'audit',
	name: 'Audit',
	phases: [
		{
			id: 'scan',
			name: 'Scan',
			tasks: [
				{ id: 'read', name: 'Read' },
				{ id: 'parse', name: 'Parse' },
			],
		},
	],
})
const scan = workflow.phase('scan')
const read = scan?.task('read')
read?.patch({ description: 'Reads the inputs' }) // a pending task only
read?.start()
read?.report({ note: 'Reading', progress: { progress: 1, total: 2 } }).success // true
read?.pulse() // true
read?.lapse() // true
read?.pause()
read?.resume()
read?.complete({ files: 12 })
read?.snapshot().status // 'completed'
const parse = scan?.task('parse')
parse?.start()
parse?.fail({ origin: 'handler', message: 'parser exited 2' })
scan?.status // 'failed'
scan?.pause()
scan?.resume()
workflow.status // 'completed'
const empty = createWorkflow({ id: 'empty', name: 'Empty', phases: [] })
empty.complete()
empty.status // 'completed'
const halted = createWorkflow({ id: 'halted', name: 'Halted', phases: [] })
halted.skip()
halted.stop()
halted.status // 'skipped'
```

### Guards

Each guard of an entity, a store, or a seam is a module-scope `const` value built one time when
the module loads, in the form `whereOf(objectOf({...}), ...)` from `@orkestrel/contract`: the
`isReasonHolder`, `isLifecycle`, `isPhase`, `isTask`, `isWorkflow`, `isSnapshotStore`,
`isAbortHandle`, `isFlowPacer`, `isWorkflowDatabase`, `isBulkStore`, and `isWorkflowStorage`
guards. The `isLifecycleStatus` and `isLifecycleEvent` guards are `literalOf` guards built the
same way. The `isLifecycle` guard admits each of the four shipped tables in the `definitions`
field by identity and checks any other entry with the `isLogicalDefinition` guard.

## Construction options

Every factory and constructor resolves its options bag through `@orkestrel/contract` option
fields. Each one except the `Lifecycle` class refuses a missing, malformed, or unknown key with a
`SCHEDULE` error whose `context.door` field names the door. The `Lifecycle` constructor, and so
the `createLifecycle` factory, refuses a malformed or unknown key with an `INVARIANT` error whose
`context.fault` field holds the option fault. A refused required option ends its message with an
`; expected LIMIT` suffix, where `LIMIT` names what the option takes:

```ts
import { createWorkflowStorage } from '@orkestrel/workflow'

createWorkflowStorage({ database: undefined })
// throws: createWorkflowStorage: missing required option database; expected a workflow database
```

The `createWorkflow` factory admits the definition whole through the
`workflowDefinitionContract` contract and refuses it with a `SCHEDULE` error that lists every
fault under the `context.faults` field and every repeated id under the `context.duplicates`
field. The `Workflow`, `Phase`, `Task`, and `WorkflowManager` constructors take mount options a
factory resolves (the `WorkflowMountOptions` type and its siblings), so a class reads no host
global and builds no evaluator of its own.

## Running workflows

### Attempts, retries, and deadlines

The workflow owns every attempt. Each phase queue runs with the queue options `retries: 0` and
`timeout: 0`, the runner arms each attempt's deadline itself through `@orkestrel/timeout`, and
the `ATTEMPT_SETTLEMENTS` table decides among an abort, an expired deadline, a thrown error, and
a retry. A task's `retries` field sets the extra attempts after the first, and its `timeout`
field sets the per-attempt deadline in milliseconds. The `attempt` field of a `TaskController`
handle is one-based: the first launch reads `1`. An attempt whose deadline expires aborts its
signal with a `TimeoutError` reason from `@orkestrel/timeout` and, with no attempt left, fails
the task with the failure origin `timeout`:

```ts
import { isTimeoutError } from '@orkestrel/timeout'
import { createWorkflowRunner } from '@orkestrel/workflow'

const runner = createWorkflowRunner({
	functions: {
		flaky: (controller) => {
			if (controller.attempt === 1) throw new Error('first attempt fails')
			return controller.attempt
		},
		hang: (controller) =>
			new Promise<null>((resolve) => {
				controller.signal.addEventListener('abort', () => {
					isTimeoutError(controller.signal.reason) // true
					resolve(null)
				})
			}),
	},
})
const result = await runner.execute({
	id: 'attempts',
	name: 'Attempts',
	phases: [
		{
			id: 'work',
			name: 'Work',
			tasks: [
				{ id: 'retry', name: 'Retry', behavior: 'flaky', retries: 1 },
				{ id: 'deadline', name: 'Deadline', behavior: 'hang', timeout: 5 },
			],
		},
	],
})
result.results[0]?.result // { success: true, value: 2 }
result.results[1]?.result // { success: false, error: { origin: 'timeout', ... } }
```

The failure origin `handler` marks a handler that threw or rejected, or a `behavior` field with
no registered handler. The origin `recovery` marks a task that the `restore` method found
`running` with no attempt left. Delivery is at-least-once, so a handler must key its side
effects on the run id and the task id: a redelivered attempt reads a higher `attempt` number.

A handler reports activity through its controller: the `report` method replaces the task's
activity, the `pulse` method marks the task alive, and the `wait` method parks until every gate
above the task opens:

```ts
import { createWorkflowRunner } from '@orkestrel/workflow'

const runner = createWorkflowRunner({
	functions: {
		build: async (controller) => {
			controller.report({ note: 'Compiling', progress: { progress: 1, total: 2 } })
			controller.pulse()
			await controller.wait()
			return controller.attempt
		},
	},
})
const result = await runner.execute({
	id: 'ci',
	name: 'CI',
	phases: [
		{ id: 'main', name: 'Main', tasks: [{ id: 'compile', name: 'Compile', behavior: 'build' }] },
	],
})
result.status // 'completed'
result.results[0]?.result // { success: true, value: 1 }
```

### Gates, bounds, and pools

The `pause` method of a workflow closes its gate: the runner pauses dispatch at the next task and
the next phase boundary, and a task in flight is never suspended. A handler parks on the
workflow, phase, and task gates through the `wait` method of its controller. A run's `signal`,
`timeout`, and `budget` bounds fold into one signal through `AbortSignal.any`; a bound that fires
aborts every attempt in flight, skips the remaining work, and settles the run `stopped`, so the
`execute` method resolves and never rejects on an abort.

A runner built with the `pool` option owns one pool for its lifetime. Each attempt acquires a
lease inside its queue attempt over the attempt signal and releases it when its handler settles,
so the pool's `max` option bounds the leased resources across every phase of every run in flight.
A handler reads its lease through the `resource` field of its controller. A started pool floor
(the `min` option) that spends its `restarts` stays spent for the runner's life: every later
`execute` call on that runner whose run reaches a lease rejects with a `SCHEDULE` error. A run
admitted under a bound that already fired, such as an aborted `signal` option, settles `stopped`
without a lease, so its `execute` call resolves.

### The generic flow runner

The `FlowRunner` class runs a flat, dynamic set of units through one bounded queue: the declared
inputs plus the siblings their handlers `spawn`, with results ordered declared units first and
spawned units after. The queue is its only retry owner, and the first unit failure after its
retries aborts every other unit (fail-fast). Each attempt gets a `FlowController` handle whose
`attempt` field is the queue's one-based `context.attempt` value:

```ts
import { createFlowRunner } from '@orkestrel/workflow'

const runner = createFlowRunner<number, number>({
	handler: (controller) => controller.input * 10 + controller.attempt,
})
await runner.execute([1, 2]) // [11, 21]
```

The package entry loads the `@orkestrel/reason` evaluator, so a process that imports the
`FlowRunner` class alone still loads it.

A handler fans out through the `spawn` method of its controller without awaiting the sibling,
because an awaited sibling can wait on a slot its own handler holds. Outside a run, the runner's
`spawn` method returns `undefined`:

```ts
import { createFlowRunner } from '@orkestrel/workflow'

const runner = createFlowRunner<number, number>({
	handler: (controller) => {
		if (controller.input === 1) void controller.spawn(3)
		return controller.input
	},
})
await runner.execute([1, 2]) // [1, 2, 3]
runner.spawn(4) // undefined
await runner.destroy()
```

The `FlowPacer` class paces a loop on the host's timer turns through its `yield` and `delay`
methods; it takes no task and orders no work. The `pacer` option of the `createWorkflowRunner`
factory yields at each phase boundary. The host faces read the host's own turn: the
`createNodePacer` factory on the server face, and the `createBrowserPacer`, `createIdlePacer`,
and `createFramePacer` factories on the browser face. A wait whose `signal` option aborts rejects
with the signal's `reason` value:

```ts
import { createFlowPacer } from '@orkestrel/workflow'

const pacer = createFlowPacer()
await pacer.yield() // resolves on a later timer turn
await pacer.delay(5) // resolves after 5 ms
const controller = new AbortController()
controller.abort(new Error('cancelled'))
await pacer.delay(5, { signal: controller.signal }).catch((error: unknown) => error) // the reason
```

The browser pacers arm the host callback through a `HostPairInterface` pair that the
`readHostPair` function reads from two named `globalThis` members; outside a host that declares
both members, the function returns `undefined`:

```ts
import { readHostPair } from '@orkestrel/workflow/browser'

const pair = readHostPair('requestIdleCallback', 'cancelIdleCallback') // undefined under Node.js
const handle = pair?.request(() => {})
if (handle !== undefined) pair?.clear(handle)
```

## Durable runs

### Journal, snapshot cache, and job store

A `WorkflowStorage` value holds three stores. The journal (a `WorkflowJournalStoreInterface`
store) is the record of truth: an append-only table whose one-column key `${run}:${sequence}`
makes each insert the ownership claim. The snapshot cache (a `WorkflowSnapshotStoreInterface`
store) holds the fold of the journal at a named `sequence` field, so a stale snapshot costs
replay time, never correctness. The job store (a `QueueStoreInterface` store of
`@orkestrel/queue`) is the run queue's index of outstanding runs. The `createWorkflowStorage`
factory binds all three to one database created on the `WORKFLOW_TABLES` constant, and the
`createInMemoryWorkflowStorage` factory holds them in memory.

The `durable` field reads the `true` value only when the final entry and the final snapshot
reached storage and the run queue removed the run's stored job. A failed removal settles the run
with the `durable` field at the `false` value and a `fault` field whose `checkpoint` member reads
the `final` value, although the entry and the snapshot are stored.

The run id is the workflow id. A settled run's journal and snapshot rows stay as history, so a
second `execute` call of a stored workflow id rejects with a `CLAIM` error; a caller reuses an id
only after the `journal.remove(id)` and `snapshots.delete(id)` calls:

```ts
import { createInMemoryWorkflowStorage, createWorkflowRunner } from '@orkestrel/workflow'

const storage = createInMemoryWorkflowStorage()
const runner = createWorkflowRunner({ storage })
const definition = {
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
}
const first = await runner.execute(definition)
first.durable // true
const second = await runner.execute(definition).catch((error) => error.code) // 'CLAIM'
await storage.journal.remove('release')
await storage.snapshots.delete('release')
const third = await runner.execute(definition)
third.status // 'completed'
```

### Restore

The `restore` method reads the job store one time and never polls. It reads every run's snapshot
cache and journal before any run starts, and builds every tree before it adopts any run. Each
recovered run replays the journal past its snapshot's `sequence` field through the
`TASK_TRANSITIONS` table, appends a `restore` entry as its claim, settles each `running` task
under a forced phase or workflow as `stopped` and each other `running` task with no attempt left
as `failed` with the origin `recovery`, and continues at the first phase that is not terminal.
Attempts never replenish. The method rejects with a `STORAGE` error when the job store, a
snapshot cache, or a journal cannot be read, and with a `RESTORE` error for a job with no
snapshot and no opening entry or a tree the `Workflow` constructor refuses; both rejections come
before any run starts. A queue or pool error rejects after every run settles. A recovered run
carries none of the `signal`, `timeout`, and `budget` bounds, because none is persisted.

The following example reads the stores a finished run leaves, restores with no outstanding job,
and keeps a registry-side snapshot through the `WorkflowManager` class, whose store is never a
runner's journaled snapshot cache:

```ts
import {
	createInMemoryWorkflowStorage,
	createWorkflowManager,
	createWorkflowRunner,
} from '@orkestrel/workflow'

const storage = createInMemoryWorkflowStorage()
const runner = createWorkflowRunner({ storage })
await runner.execute({
	id: 'nightly',
	name: 'Nightly',
	phases: [{ id: 'sync', name: 'Sync', tasks: [{ id: 'pull', name: 'Pull' }] }],
})
const entries = await storage.journal.load('nightly')
entries[0]?.event // 'execute'
const snapshot = await storage.snapshots.get('nightly')
snapshot?.status // 'completed'
if (snapshot !== undefined) await storage.snapshots.set(snapshot)
await storage.journal.clear()
await storage.journal.load('nightly') // []
await runner.restore() // []
await runner.destroy()

const manager = createWorkflowManager({ store: createInMemoryWorkflowStorage().snapshots })
manager.add({ id: 'draft', name: 'Draft', phases: [] })
await manager.save('draft') // true
manager.workflows().map((workflow) => workflow.id) // ['draft']
manager.clear()
manager.workflows() // []
```

### Claims and storage faults

The `DatabaseWorkflowJournalStore` class inserts each entry through the table's `add` method.
On a `save` call, only a `CONFLICT` refusal whose `context.duplicate` field is `true` (a duplicate
key) rejects with a `CLAIM` error; every other storage refusal rejects with a `STORAGE` error that
keeps the refusal, and its `context.retryable` field, as the `cause` property. A `load` call
rejects with a `RESTORE` error when a stored row fails the table contract or admission, or when a
row's key column disagrees with its entry. It rejects a malformed run id or `after` bound with an
`INVARIANT` error before it reads any row, and any other refusal of the database with a `STORAGE`
error. The store never retries or waits. Run the
journal store outside a `database.transaction` call: a root save inside an active scope rejects
with a `STORAGE` error, not a `CLAIM` error. The `IndexedDBDriver` class of
`@orkestrel/database` declares no `transaction` hook (see [the database guide](database.md),
§ Contract).

The `WorkflowPersistence` writer settles a write the journal rejects with any code other than
`CLAIM` by reading the run back: an entry at the written sequence under its `owner` token and its
own `timestamp` field reads as stored, and any other entry there rejects with a `CLAIM` error. A
fixed `owner` token must name one live writer at a time, because two writers on one token and
one clock stamp can confuse a refused write with a stored one. A restart under one fixed token
and one fixed `now` clock stamp keeps that confusion: after a refusal other than `CLAIM`, its
opening entry reads an earlier settled run's row as stored, so the run settles `stopped` with a
fault instead of rejecting with a `CLAIM` error. A refusal the driver marks
retryable is written again, each time after that read, up to the `JOURNAL_RETRIES` constant; the
constant is a same-process backstop, not a cross-process wait. The `record` method resolves
whether the entry stored, the `finalize` method writes the final snapshot, and the `detach`
method stops the writer observing the tree's edits while a write in flight still settles:

```ts
import {
	createInMemoryWorkflowStorage,
	createWorkflow,
	createWorkflowPersistence,
} from '@orkestrel/workflow'

const storage = createInMemoryWorkflowStorage()
const workflow = createWorkflow({
	id: 'audit',
	name: 'Audit',
	phases: [{ id: 'scan', name: 'Scan', tasks: [{ id: 'read', name: 'Read' }] }],
})
const persistence = createWorkflowPersistence({
	workflow,
	storage,
	owner: 'writer-1',
	now: Date.now,
})
await persistence.record({ event: 'execute', path: [], snapshot: workflow.snapshot() }) // true
await persistence.finalize() // true
persistence.detach()
await storage.journal.load('audit') // one entry, sequence 0, owner 'writer-1'
```

### Drivers

The stores own no driver; the caller injects the database. Choose the driver by process shape:

- **SQLite.** A second process on one SQLite file needs the `timeout` option of
  `createSQLiteDriver({ path, timeout })`, set by the consumer. The driver's busy timeout stays
  0 unless the application sets it, and the wait blocks the event loop for up to its length (see
  [the database guide](database.md), § Persistence with the SQLite driver).
- **JSON file.** Give one JSON file to one driver instance in one process. The JSON driver is a
  decorator over the in-memory driver, and each mutation runs as one job on the driver's own
  queue, which a second process does not share (see [the database guide](database.md),
  § Persistence with the JSON driver).
- **IndexedDB.** The `Table.add` method refuses a duplicate key with a `CONFLICT` refusal, and
  the IndexedDB driver maps every backend fault to a `DatabaseError` value (see
  [the database guide](database.md), § IndexedDB error mapping).
- **In memory.** The `createInMemoryWorkflowStorage` factory and the in-memory driver hold their
  rows for the life of the process.

## Error codes

Every error the package raises is a `WorkflowError` instance with one `code` value, and every
foreign database, queue, or pool error crosses the boundary wrapped with the original as its
`cause` property. A handler's own error and an abort reason pass through unchanged:

| Code         | Raised when                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRANSITION` | the `TASK_TRANSITIONS` table refuses an event, or the `RUN_ADMISSIONS` table refuses a running or terminal tree                                               |
| `RESTORE`    | a stored snapshot or journal entry fails admission, or replay meets an entry the transition table refuses                                                     |
| `MUTATION`   | a gated structural or patch edit is refused                                                                                                                   |
| `SCHEDULE`   | a definition, or an option of any door but the `Lifecycle` constructor, is refused, a tree holds no task, or a queue or pool refuses an option or a pool hook |
| `INVARIANT`  | a table fails to settle, a subject has no answer, a `Lifecycle` option is refused, or a store method receives an argument outside its declared type           |
| `CLAIM`      | a journal entry's id is already stored, so another writer holds the run or a settled run kept its rows                                                        |
| `STORAGE`    | a store read or write fails for a reason other than a lost claim or a stored row that fails admission                                                         |

## Migration: the flow and pacer names

The generic runner, controller, and pacing seam carry the `Flow` prefix, and the pacer family
replaces the scheduler family of 0.0.37. Ship no alias: rename each import as the following table
shows. The `@orkestrel/agent` package documents its own names in its own guide.

| Before                            | After                         |
| --------------------------------- | ----------------------------- |
| `Runner`                          | `FlowRunner`                  |
| `RunnerInterface`                 | `FlowRunnerInterface`         |
| `RunnerOptions`                   | `FlowRunnerOptions`           |
| `RunnerEventMap`                  | `FlowRunnerEventMap`          |
| `RunnerHandler`                   | `FlowHandler`                 |
| `RunnerEntryOptions`              | `FlowEntryOptions`            |
| `createRunner`                    | `createFlowRunner`            |
| `Controller`                      | `FlowController`              |
| `ControllerInterface`             | `FlowControllerInterface`     |
| `ControllerOptions`               | `FlowControllerOptions`       |
| `Scheduler`                       | `FlowPacer`                   |
| `SchedulerInterface`              | `FlowPacerInterface`          |
| `SchedulerOptions`                | `FlowPacerOptions`            |
| `SchedulerPriority`               | `FlowPacerPriority`           |
| `createScheduler`                 | `createFlowPacer`             |
| `NodeScheduler`                   | `NodePacer`                   |
| `createNodeScheduler`             | `createNodePacer`             |
| `BrowserScheduler`                | `BrowserPacer`                |
| `createBrowserScheduler`          | `createBrowserPacer`          |
| `IdleScheduler`                   | `IdlePacer`                   |
| `createIdleScheduler`             | `createIdlePacer`             |
| `FrameScheduler`                  | `FramePacer`                  |
| `createFrameScheduler`            | `createFramePacer`            |
| `HostSchedule`                    | `HostOperation`               |
| `HostScheduleInterface`           | `HostOperationInterface`      |
| `HostScheduleFunction`            | `HostOperationFunction`       |
| `createHostSchedule`              | `createHostOperation`         |
| `WorkflowRunnerOptions.scheduler` | `WorkflowRunnerOptions.pacer` |

The `RunnerUnit` type is deleted; the queue entry id carries the unit identity. The `IdleInterface`
type has no counterpart; the browser face reads each host pair through the `readHostPair` helper. The
`FlowControllerInterface` interface gains the `attempt` field and has no `wait` method. The
`HostOperation` class, the `createHostOperation` factory, and the `createHostDelay` factory take a
`HostOperationOptions` bag with a `signal` field in place of a positional signal.

## Tests

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` and `## Methods` parity with the three barrels, the equality of every `Summary` cell with its doc block, the titled `Run a workflow` fence against its `@example` block, the README pitch against this tagline, and the executed value-claiming fences.
- [`tests/src/core/Lifecycle.test.ts`](../tests/src/core/Lifecycle.test.ts) — the four tables settle, freeze, and answer each subject by lookup, and an off-domain subject throws `INVARIANT`.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — the pure helpers, among them the option refusals and their `; expected` suffix.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — every guard over its accepted and refused values.
- [`tests/src/core/Workflow.test.ts`](../tests/src/core/Workflow.test.ts), [`tests/src/core/Phase.test.ts`](../tests/src/core/Phase.test.ts), and [`tests/src/core/Task.test.ts`](../tests/src/core/Task.test.ts) — the entity tree, its derived statuses, its edits, and its events.
- [`tests/src/core/WorkflowRunner.test.ts`](../tests/src/core/WorkflowRunner.test.ts) — runs, attempts, deadlines, pools, gates, durability, and recovery.
- [`tests/src/core/FlowRunner.test.ts`](../tests/src/core/FlowRunner.test.ts) and [`tests/src/core/FlowController.test.ts`](../tests/src/core/FlowController.test.ts) — the generic runner and its per-attempt handle.
- [`tests/src/core/stores/DatabaseWorkflowJournalStore.test.ts`](../tests/src/core/stores/DatabaseWorkflowJournalStore.test.ts) — the claim on each driver, the `STORAGE` refusal of a root save inside a `database.transaction` call, and the `CLAIM` refusal of a duplicate save.
- [`tests/src/server/integration.test.ts`](../tests/src/server/integration.test.ts) — the journal claim across processes over one SQLite file.

## See also

- [`reason.md`](reason.md) — the `@orkestrel/reason` engine the tables are written for.
- [`queue.md`](queue.md) — the `@orkestrel/queue` queue every phase and every flow runs through.
- [`pool.md`](pool.md) — the `@orkestrel/pool` pool a pooled runner leases from.
- [`database.md`](database.md) — the `@orkestrel/database` drivers the stores persist over.
- [`timeout.md`](timeout.md) — the `@orkestrel/timeout` deadline each attempt arms.
- [`README.md`](README.md) — the guides index.
