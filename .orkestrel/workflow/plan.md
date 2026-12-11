# Workflow on reason: logic as reason data, runner over queue, pool, and worker

## Goal

Rebuild `@orkestrel/workflow` as a member of the reason package family. Hold every state machine as a `LogicalDefinition` that reason's logical engine evaluates, so `@orkestrel/interpret` can describe it. Hold the runner as a thin shell that enacts those decisions through `@orkestrel/queue`, `@orkestrel/pool`, and `@orkestrel/worker`. Keep all code in `src/core`; keep only host adapters in `src/browser` and `src/server`. Keep the philosophy of 0.0.37: positional levels, pure JSON definitions, synchronous derived status, `bail`, fixed determinism, and integrations outside.

**Exit criterion:** every transition, derived status, admission, and attempt settlement in `@orkestrel/workflow` is the answer of a reason engine over a shipped `LogicalDefinition`; each workflow matrix passes bridge parity against those definitions; a run killed mid-phase recovers from its stores and settles; the packed `@orkestrel/workflow` tarball loads in its ESM and CJS entries and an `AgentRunner`-shaped consumer fixture (a subclass of `FlowRunner` with `AgentFanout`-shaped use) passes against it, with the `@orkestrel/agent` migration list recorded for its own campaign (R12); tree-wide gates pass on each host the table in § Supported hosts claims.

## Repository

`@orkestrel/workflow`, branch `claude/workflow-on-reason`, a package scaffolded fresh from `@orkestrel/scaffold` with no shared history with `main`. Bring a file over from `main` only when a unit names it. Never write to `main`.

## Governing skills

- `orkestrel-harden`: capability selection for the rebuild; § Run a real consumer binds `wf-baseline` and `wf-consumer`.
- `orkestrel-matrix`: matrices, bridge parity, and the runtime promotion gate.
- `orkestrel-dispatch`: each unit's brief, launch, receipt, and acceptance.
- `orkestrel-falsify`: independent review of the design and the integrated result.
- `orkestrel-publish`: layer order, bump rulings, and release.

## Rulings

- 2026-12-11, user:
  - **R1 vocabulary:** write the logic in reason's vocabulary and evaluate it with reason's engines. A fifth `reasoning` inside `@orkestrel/reason` is refused.
  - **R2 edge:** accept the `@orkestrel/workflow` to `@orkestrel/reason` edge and its reach into `agent`, `infer`, `train`, and `study`. The runner is what `agent` depends on; the logic side adds the edge.
  - **R3 interpret:** ship tables only. Open the `interpret` family entry after the user accepts the design and implementation.
  - **R4 `Task`:** `@orkestrel/workflow` owns `Task` with full authority. `@orkestrel/brief` is a consumer and might depend on `@orkestrel/workflow` later.
  - **R5 blind pair:** run a second blind objective design lane. It ran on 2026-12-11; this plan reconciles it with the first design.
  - **R6 fresh package:** build the package fresh on a branch of this repository, pushed to `origin`, and bring over only the files a unit needs.
  - **R7 pause:** persist `pause` and `resume` as journal entries so a recovered run restores paused.
  - **R8 main:** never overwrite `main` until the package is stable and production ready; this branch is a trial.
  - **R10 precedence:** the fleet dossier the user attached on 2026-12-11 (`Cross-Machine Architecture & Fleet Dossier: @orkestrel/workflow Logic-vs-Runner Split`) holds precedence over every earlier input where they differ. `@orkestrel/toolbox` is an end consumer that follows the packages; it bounds no name, shape, or release order in this plan.
  - **R11 `Task` and `brief`:** export `Task`. `@orkestrel/brief` is an end consumer of the reason-family packages, like `@orkestrel/toolbox`, and adjusts to them; design `@orkestrel/workflow` as if `@orkestrel/brief` does not exist.
  - **R12 `agent`:** `@orkestrel/agent` adjusts to `@orkestrel/workflow` in its own campaign, with more care than a plain consumer because it builds on the generic runner. Rename the generic `Runner`, `Scheduler`, and `Controller` to whatever the design rules; `@orkestrel/agent` then writes `AgentRunner`, `AgentScheduler`, and `AgentController` on top, extending the workflow class or interface as the design rules. Ship no alias.
  - **R9 audit staffing:** audit strict compliance with `AGENTS.md`, the agents, the skills, and the rules, above all naming, wording, and structure. Opus audits `types.ts` and `constants.ts`. Each implementation unit takes scoped Sonnet compliance audits that read the full law for their scope before judging, with many Sonnet auditors across narrow scopes in place of one broad pass.

## Decisions

| Id | Decision | Basis |
| --- | --- | --- |
| K1 | One package: the logic, runner, and substrate modules share `src/core`. The logic module imports only `@orkestrel/contract`, `@orkestrel/emitter`, and `@orkestrel/reason`. | no second runtime consumer of the logic; extraction is a file move |
| K2 | Tables are authored `LogicalDefinition` data with `reasoning: 'logical'` and `strategy: 'forward'`. `Lifecycle` evaluates each table one time over its finite reachable domain at construction and answers by lookup. | matrix parity on all three shipped matrices; presence-form derivation parity; settled lookup reading |
| K3 | Derivation reads presence flags, never counts or a `shape` label, so each subject domain is finite and settles. Rows are exclusive and total over the full flag product, so the settle domain is that product and no reachable-set generator exists. | a reading of the unguarded rows raised `conflict` on three phase subjects and one workflow subject that no tree reaches; a `started` premise on the settled rows removes them |
| K4 | Workflow owns each attempt: the logic decides retry, and the runner starts attempts with `retries: 0` and `timeout: 0` on `queue`. A settlement table decides precedence among abort, expiry, and a thrown error. | removes the second owner of retry; the outcome stops depending on error identity |
| K5 | `queue` owns concurrency, order, `pause`, `resume`, `stop`, and `drain`. `pool` owns resources: the runner owns one `Pool` built from `PoolOptions`, and each attempt acquires a lease inside its per-phase queue attempt over the attempt signal and releases on settle, so `max` bounds the runner and not one phase. `worker` stays the seam for thread-hosted backends (D8). | `worker` builds its own pool per facade, which would bound one phase of one run |
| K6 | The journal is the record of truth: an append-only table keyed by one string column `${run}:${sequence}`, written with `Table.add`. A `CONFLICT` means the claim is lost; a `DRIVER` refusal means the claim is unknown and the writer retries after a read. Each entry carries an `owner` token. | database semantics reading on each driver |
| K7 | The snapshot is a cache named by `sequence`. The run queue's `QueueStoreInterface` is the pending-work index. Each store keeps one access shape: the journal is bulk restore, the snapshot is point access. | `.claude/rules/architecture.md` § Stores |
| K8 | Recovery runs one time, at `restore()`, and never polls. Delivery is at-least-once. A recovered running task takes the `fail` event with origin `recovery` through the lifecycle table. Attempts never replenish. | no polling law; 0.0.37 semantics as table data |
| K9 | A caller injects the storage driver and the execution backend. `src/server` and `src/browser` hold scheduler host adapters only. A core adapter must use only the host globals that the `src:core` row of `.claude/rules/configuration.md` § Typechecking admits and none of its restricted worker globals. | environment law |
| K10 | Superseded by K21. The generic `Runner`, `Scheduler`, and `Controller` were carried under their 0.0.37 names for `@orkestrel/agent`. | consumer census; R12 |
| K11 | `createWorkflowStorage` binds the journal, snapshot, and run-queue job stores to one injected `DatabaseInterface` with the exported `WORKFLOW_TABLES` schema. | storage through one call without a face-owned driver |
| K12 | A `WorkflowError` code `CLAIM` joins the closed code union with its guard and its distribution proof. The database journal store reads `CONFLICT` through `isDatabaseError` and rejects with `CLAIM`, so every journal store signals a lost claim the same way; the runner reads queue codes through the queue guard. | `.claude/rules/typescript.md` § Errors |
| K13 | `pause` and `resume` are journal entries at `path: []` only; the snapshot carries `paused`; recovery restores the gate closed when the fold ends paused. Phase and task gates stay runtime-only. | R7; ratifier F2 |
| K14 | `errors.ts` carries the 0.0.37 `WorkflowError` class and `isWorkflowError` guard with `CLAIM` admitted, because the contract returns `Result<…, WorkflowError>`; the constructor takes the message first and one options object. | Checkpoint A deviation of `wf-types`; `.claude/rules/patterns.md` |
| K15 | The run id is the workflow id. A settled run's journal and snapshot rows stay as history; a second `execute` of a stored id rejects `CLAIM`; a caller reuses an id after removing the journal and snapshot rows. | ratifier F1 |
| K16 | Every foreign error that crosses the package boundary arrives wrapped in a `WorkflowError` with `cause` set: a store fault is `STORAGE`, a lost claim is `CLAIM`, and a queue or pool option the library refuses is `SCHEDULE`. A handler's error and an `AbortSignal` reason pass through verbatim. `createFlowRunner` stops leaking the queue error that 0.0.37 leaks on a bad `concurrency`, `retries`, or `timeout`, and no queue error of any kind escapes `FlowRunner.execute` unwrapped. `wf-substrate` probes each queue error class `execute` can reject with and reports the code mapping for ruling; the `@orkestrel/agent` assertions that a `QueueError` escapes change in its own campaign. | dossier § 7.4; R10; wf-trio F3 |
| K17 | The runner takes its clock (`now`), `scheduler`, `owner`, and storage by injection and reads no host clock or random source except as the stated default, so a study replays a run from a fixed `now`, the in-memory driver, and a recorded scheduler with an identical journal. | dossier § 6 (`@prism` 2), § 9 host seam; R10 |
| K18 | Snapshots hold JSON only and journal entries hold events, never trees. The runner clones with `cloneJSONValue` at a store's ingress and egress and never clones a whole snapshot per transition; binary handles stay out of snapshots behind opaque references. | dossier § 7.1; R10 |
| K19 | Each table is deep-frozen so `matchesFrozenTree` caches it, and each definition and rule carries a `name`, so `@orkestrel/interpret` describes it with no adapter. `wf-logic` proves `Narrator` `describe`, `narrate`, `audit`, `explain`, and `verify` over the tables with `@orkestrel/interpret` as a development dependency and finds no gap. The `interpret` family entry stays D9. | dossier § 4.3; R3 |
| K20 | The `Task` class exports from the barrel beside `TaskInterface`. The `scaffold surface` collision with `@orkestrel/brief` is accepted and recorded; `@orkestrel/brief` renames. | R4; R11 |
| K21 | The generic runner and controller take the `Flow` prefix, after the user proposed it and asked for creative names unbound by any dependent: `FlowRunner`, `FlowRunnerInterface`, `FlowRunnerOptions`, `FlowRunnerEventMap`, `FlowHandler`, `FlowEntryOptions`, `createFlowRunner`, `FlowController`, `FlowControllerInterface`, and `FlowControllerOptions`; `RunnerUnit` is deleted (the queue entry `id` carries it). A flow is a flat, dynamic set of units: declared inputs plus the siblings they spawn, run through one bounded queue with ordered results. A workflow is the structured tree of phases and tasks. The contract keeps `unit` for one work item of a flow and declares no `Unit*` name. `Scheduler`, `SchedulerInterface`, `SchedulerOptions`, `SchedulerPriority`, and `createScheduler` keep their names, because the scheduler yields the host for the tree runner, the flow runner, and every consumer, so a `Flow` or `Host` prefix would misdescribe it, and `scheduler` is the web platform's own name for `yield` with a priority hint. `HostSchedule` is `HostOperation` (it arms one host operation and owns its settlement, which a reader confuses with a `Scheduler` call): `HostOperationStart`, `HostOperationInterface`, `HostOperationOptions`, `createHostOperation`; `createHostDelay` keeps its name. `WorkflowRunner*` and `TaskController*` keep their tree meaning. The tree runner builds on `queue` and one `Pool` directly (K4, K5) and shares no base with `FlowRunner`, which is a sibling consumer of `queue` whose queue is its only retry owner. The generic and tree controllers share no declared base; `FlowControllerInterface` gains `attempt` with the `TaskControllerInterface` meaning and loses `wait`. `HostOperation`, `createHostOperation`, and `createHostDelay` take a `HostOperationOptions` object with `signal` in place of a positional `signal`. `@orkestrel/agent` writes `class AgentRunner extends FlowRunner<…>` with `AgentRunnerInterface extends FlowRunnerInterface<…>`, and `AgentControllerInterface extends FlowControllerInterface<…>` with no class; `FlowRunner` reads no `this.constructor`, calls no public method from its constructor, and exposes no extra public method. `@orkestrel/agent` writes no `AgentScheduler`, because it would add no behavior. | R12; wf-trio design (`names.md` § Names; `AGENTS.md` wrapper and first-consumer tests); no dependent (`@orkestrel/agent`, `supervisor`, `taverna`, `toolbox`, `brief`) bounds a name here; the user retains the right to overrule the `Flow` prefix and the absent `AgentScheduler` |

## Supported hosts

| Host | Reading | Date |
| --- | --- | --- |
| Linux x64, Node 22.23.5 | core and server gates, database drivers: in-memory, JSON file, SQLite | 2026-12-11 |
| Chromium from the Playwright install | browser face gates | owed at `wf-verify` |
| Browser IndexedDB driver | claim exclusion across tabs | owed at `wf-verify`; the database guide documents no native transaction on it |

Every other host is unclaimed. Record a reading that could not run as a limit naming the host it needs.

## Exclusions

- A JSON file store shared by two processes: the reading shows both writers win every key; one process per file.
- Lease expiry and takeover: application policy, not mechanism (D6).
- Thread-hosted task behaviors (D8) and the `interpret` family entry (D9).

## Claims

1. Each of the three shipped matrices builds a valid `LogicalDefinition` and matches the engine on every premise and conclusion (31, 11, and 12 rules; 207, 59, and 2328 subjects; 0 findings; planted controls fire).
2. The presence-form phase and workflow derivations match the 0.0.37 helpers on 3462 and 4820 lists with 0 mismatches; a count-sensitive mutant, a dropped subject, and a wrong conclusion each produce mismatches.
3. `Table.add` is exclusive within one handle on the in-memory, JSON, and SQLite drivers, and across two processes on SQLite (0 double wins in 300 keys). It is not exclusive across processes on the JSON driver (300 double wins in 300 keys).
4. A process killed between `add` and its return can leave the row stored and unacknowledged (SQLite, 1 of 80); the `owner` token lets the restarted writer recognize its own entry.

## Database campaign tenets

The user named the database-family campaign as the source of quality and performance practice. Its tenets (database 0.0.23 to 0.0.26; the readings here come from 0.0.35) bind these units:

- **DW3 and A-N1, `wf-stores`:** the engine's constraint answers the claim. The claim holds on the in-memory, SQLite, and IndexedDB drivers; the JSON driver is one process per file (§ Exclusions).
- **DT2 and DT3, `wf-stores` and `wf-runner`:** a refused write scope is a retryable `DRIVER`, never a `CONFLICT`. No store retries on a timer and none sets a busy timeout; the runner owns the retry, bounded by one named constant, after a read of its own claim. A probe row on 0.0.35 reads `context.retryable` on the SQLite refusal.
- **DW1 and DT4, `wf-stores`:** write several entries of one transition as one batch, all or none. The journal has rollback on rejection and no crash atomicity, so the `owner` token identifies a retried claim after a kill (claim 4).
- **DR1 and DR2, `wf-stores`:** a read raises on a row that fails its contract and skips none. Each store states its rows-read bound (`N` entries of a run, `P` pending jobs) and a `StorageRecorder` test asserts it.
- **DW4, `wf-stores`:** the JSON driver rewrites its whole document per write, so a journal on it is a stated limit. A journal bench reads growth at double the entries and reopens the stop when growth passes 2.5.
- **DP1 and DP3, `wf-logic`:** the evaluator returns each decision as data, and the runner and the conformance tests call the one `Lifecycle`.
- **A-V1 to A-V7, every unit:** red first on the untouched tree; mutate the deciding line of each table with the `orkestrel-falsify` mutation script and act on a survivor; one skeptical round per package, one fix round, one closure check, then stop.
- **A-M1 to A-M3, `wf-logic` and `wf-stores`:** a bench no gate collects, with an assertion that can fail, a solo window, interleaved builds, and an identical-sides spread before any bar.
- **DV5, `wf-verify`:** run each browser claim in a browser.
- **DT5, `wf-runner`:** state where each restore ends its transaction; no yield sits inside one.

## Release bar

- Release order comes from `wave.ts --plan`, never from this plan. `@orkestrel/agent` bumps and republishes with every package that depends on it at runtime.
- A release blocks on: a journal entry stored twice for one run and sequence; a settled run re-executed without `CLAIM`; a recovery that runs a settled task again; a snapshot ahead of its journal; a leaked pool lease after abort, `bail`, a handler error, or `destroy`; a raw database, queue, or pool error escaping the package.
- The `agent` migration needs a real-consumer census: indirect vocabulary, fixtures, exhaustive switches, and defaulted branches, then the built ESM and CJS entries loaded against the packed tarball.
- `deferral.ts --check PATH --final`, the online `scaffold audit`, and a live `scaffold surface` pass before acceptance.

## Seam stops

| Seam | Stop condition | Reopen trigger |
| --- | --- | --- |
| Engine cost | construction of every settled table exceeds the bar `wf-logic` declares before its run | a reading past that bar |
| Journal claim | a driver other than in-memory, JSON, or SQLite fails the claim reading | the IndexedDB reading at `wf-verify` |
| Logic import set | the logic module imports a runner, substrate, or database module | `tests/tree.test.ts` finding |

## Deferrals

| Id | Subject | Opened | Trigger | Reviewed | Disposition | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | Fifth `reasoning` inside `@orkestrel/reason` | 2026-12-11 | a matrix row the logical engine fails to express | 2026-12-11 | HOLD (count=1) | `@orkestrel/reason` `src/core/types.ts` |
| D2 | Separate logic package | 2026-12-11 | a package whose manifest excludes `@orkestrel/queue` imports the logic module at runtime | 2026-12-11 | HOLD (count=1) | `@orkestrel/infer` `.orkestrel/infer/research/neurosymbolic.md` |
| D3 | Transfer the generic `FlowRunner`, `FlowController`, and `Scheduler` to a lower package | 2026-12-11 | a third package imports the trio | 2026-12-11 | HOLD (count=1) | `@orkestrel/scaffold` `.claude/rules/names.md` |
| D4 | Authored guard expressions on tasks and phases | 2026-12-11 | a consumer definition needs a task skipped by a condition over earlier results | 2026-12-11 | HOLD (count=1) | `@orkestrel/scaffold` `AGENTS.md` |
| D6 | Conditional write or lease request to `@orkestrel/database` | 2026-12-11 | a consumer runs a second process on one store whose driver reports `DRIVER` refusals past a retry bound | 2026-12-11 | HOLD (count=1) | `@orkestrel/workflow` `guides/database.md` |
| D7 | Relation-backed read model over the workflow tables | 2026-12-11 | a consumer loads runs with their entries through `@orkestrel/relation` in shipped code | 2026-12-11 | HOLD (count=1) | `@orkestrel/relation` `guides/relation.md` |
| D8 | Thread-hosted task behaviors | 2026-12-11 | a measured run shows a behavior blocking the event loop past a declared bar | 2026-12-11 | HOLD (count=1) | `@orkestrel/worker` `guides/worker.md` |
| D9 | `@orkestrel/interpret` family entry for the workflow definition and result | 2026-12-11 | the user accepts the rebuilt package in a message | 2026-12-11 | HOLD (count=1) | `@orkestrel/interpret` `.orkestrel/interpret/designs/family.md` |
| D10 | Mirror of run history into `@orkestrel/memory` episodes | 2026-12-11 | a second application duplicates an emitter-to-episodes bridge | 2026-12-11 | HOLD (count=1) | `@orkestrel/memory` `src/core/types.ts` |

## State

- 2026-12-11: package scaffolded fresh, dependency guide mirrors and lockfile committed, probes of matrix parity, presence-form derivation, and database claim semantics recorded, three design reports reconciled into this plan. User ruled R7 and R8.
- 2026-12-11: `wf-types` returned the contract (94 candidate names, 0 `scaffold surface` collisions); `errors.ts` carried over; `npm run check` exits 0.
- 2026-12-11: the first Checkpoint A ratification returned NOT RATIFIED (15 findings, 8 blocking); the Orchestrator ruled on each and the writer applied them.
- 2026-12-11: Checkpoint A passed. The non-author re-ratified the contract at `5ac6a67` (RATIFIED WITH CHANGES; the one open finding, N1 on `WorkflowManagerOptions.store`, is a documentation sentence applied after the ratification). `createWorkflowRunner` overloads on the no-pool and pooled option forms belong to the runner unit, in `factories.ts`.
- 2026-12-11: `wf-matrix` wrote the four matrices (31, 12, 10, and 6 rows) under `tests/fixtures/matrices/`. A proof script found exactly one `met` rule for each of the 60, 64, 72, and 16 subjects, and each planted control fired. The matrix scanner admits `owed` only on a row that concludes one outcome, so the three multi-outcome matrices carry state `holds` before `wf-logic` ships the tables. Until `wf-logic`, no test reads the `today` view of these rows.
- 2026-12-11: a read-only reading of the user-named database-family campaign session found only `msg` and `html` work in its reachable transcript window, and no database-family design, bar, or measurement. The `.orkestrel` records of `database`, `relation`, `sqlite`, and `indexeddb` are not on any reachable branch of `relation`. The probes in § Claims remain the only durability readings this plan rests on; the quality and performance bars for `wf-stores` stay open until the user supplies those records.
- 2026-12-11: two scoped Sonnet audits of the four matrices returned NOT CLEAN with 26 findings; the Orchestrator ruled on each and one builder applied them. The files are `taskLifecycle.md`, `statusDerivation.md`, `runAdmission.md`, and `attemptSettlement.md` (camelCase stems and ids under `names.md` § Fixture), with sentence-case headings, a row-state legend in each `Reading`, `abort` in place of `cancel`, and state `owed wf-logic` on the single-outcome `statusDerivation` rows. The proof script exits 0 with the same 60, 64, 72, and 16 subjects answered once. An explicit task `skip` or `stop` aborts a running attempt, which settles with `aborted` yes; what the lifecycle then does with the `stop` event is decided in `wf-logic` and `wf-runner`. Two doc fixes in `types.ts` (`cancellation` in the `SettlementSubject` remarks and the workflow-only `bail: false` clause of `PhasePresence.completed`) wait for the Opus audit of `types.ts`.
- 2026-12-11: the Opus compliance audit of `types.ts` returned NOT CLEAN (A1 to A20, C1 to C6, L1 to L3); the Orchestrator ruled and one builder applied the accepted rulings. Names: `RunAdmission` is `AdmissionResult` with member `stopped`, `TaskTransition` is `TransitionResult`, `StatusDerivation` is `DerivationResult`, `AttemptSettlement` is `SettlementResult`, `CollectionEntry` is `CollectionEntryInterface`, the entry events `open` and `recover` are `execute` and `restore`, `RunClaim` carries `unknown` in place of `failed`, and `WorkflowRunnerEventMap` carries `finish` in place of `settle`. `WorkflowManagerInterface.remove` gains the no-argument overload. Kept: the carried `TaskControllerInterface.input`, `RunnerEventMap.settle`, `SchedulerInterface.delay` parameter `ms`, and `HostScheduleInterface` (the K10 carry), and `WorkflowPersistenceInterface.detach` until `wf-runner` settles whether `record` stays callable after `detach`. `npm run check`, format, lint, `scaffold surface` (0 recorded collisions), and the matrix proof (60, 64, 72, and 16 subjects answered once) pass.
- 2026-12-11: the user attached the fleet dossier and ruled it above every earlier input (R10), and ruled that `@orkestrel/toolbox` follows the packages. A reading of the contract against the dossier found three gaps and fixed them in `types.ts` and `errors.ts`: a `now` clock option on `WorkflowRunnerOptions`, a `cause` on `WorkflowErrorOptions`, and a `STORAGE` code on `WorkflowErrorCode`. `npm run check`, format, lint, and `scaffold surface` (0 recorded collisions) pass. Decisions K16 to K20 record the dossier rules the contract did not yet state. Every other dossier constraint already holds: the logic imports only `contract`, `emitter`, and `reason` (K1), the pool stays unmodified and the runner owns one (K5), the generic trio keeps its names for `agent` (K10), and entities hold no signal, timer, or handler.
- Open for the user: the dossier's Option A (a lower logic package beneath `@orkestrel/workflow`) is D2. This plan recommends staying one package, because no package outside `@orkestrel/workflow` imports the logic without the runner, and extraction is a file move; `tests/tree.test.ts` proves the logic import set.
- 2026-12-11: the user ruled R11 and R12 (`Task` exports; `@orkestrel/brief` follows the packages; the generic trio may take the `Workflow` prefix with `agent` building `AgentRunner`, `AgentScheduler`, and `AgentController` on top). The `wf-trio` design consult (Fable 5.2, read-only) and the `wf-logic` Opus writer run in parallel: `wf-trio` writes no file, and `wf-logic` leaves the trio region of `types.ts` alone.
- 2026-12-11: the `wf-trio` design (Fable 5.2, read-only) returned and the Orchestrator ruled it as K21: the `Unit` prefix for the generic runner and controller, `Scheduler` kept, the tree runner on `queue` and one `Pool` with no shared base, `attempt` added to and `wait` removed from the generic controller, `HostScheduleOptions` in place of a positional `signal`, and `AgentRunner` as the one subclass `@orkestrel/agent` writes. Open readings the user might overrule: the `Unit` prefix, and the absent `AgentScheduler` and `AgentController` class. The design found that the `@orkestrel/agent` tests asserting a leaked `QueueError` change under K16, and that the exit criterion could not hold until `@orkestrel/agent` migrates; the exit criterion now names an `AgentRunner`-shaped consumer fixture.
- 2026-12-11: the user repeated that dependents (`supervisor`, `taverna`, and by R10 to R12 every consumer) never bound a lower-level name, and proposed `Flow*` or `Host*`. The Orchestrator re-ruled K21 with `Flow` for the runner and controller, rejected `Host*` for them (neither touches the host), kept `Scheduler`, and renamed `HostSchedule` to `HostOperation`. A search of the installed fleet declarations and the fleet sources finds no `Flow*` or `HostOperation*` name; the live `scaffold surface` run covers the uninstalled packages at Checkpoint A.
- Next action: after `wf-logic` returns, apply K21 to the contract under `wf-trio-types`, re-ratify (Checkpoint A), audit `wf-logic`, then dispatch `wf-substrate` and `wf-entities`.

## Sequence

1. **wf-baseline:** run `@orkestrel/agent` on its real inputs against the 0.0.37 build and record the observed outputs, as the `orkestrel-harden` real-consumer step requires.
2. **wf-types:** `src/core/types.ts` first; Checkpoint A with a non-author ratifier.
3. **wf-matrix:** move the three matrices to `tests/fixtures/matrices/`, rewrite derivation in presence form, add the `attemptSettlement` and `runAdmission` matrices, and feed the scans from `src/core` constants. Flip each `owed wf-logic` row to `holds` in the unit that ships its table, so the `today` view has rules.
4. **wf-logic:** the tables, `Lifecycle`, and bridge parity in `tests/tree.test.ts`; the settle-cost bench stays in `tests/` while the choice stands. The tables are deep-frozen and named (K19), `Narrator` readback finds no gap, and no logic module imports `@orkestrel/queue`, `@orkestrel/database`, `@orkestrel/timeout`, or a host global.
4a. **wf-trio-types:** apply K21 to the generic substrate region of `types.ts` (the `Flow*` family, `FlowControllerInterface.attempt`, the `HostOperation*` family, the deleted `RunnerUnit`, and remarks that presume the superseded layering), a `builder` unit after `wf-logic` returns; Checkpoint A again with a non-author Opus ratifier, then the R9 Opus audit of `types.ts`. Acceptance: `npm run check` exits 0, `scaffold surface` reports 0 added collisions, and a search of `src` for the old trio names finds none.
4b. **wf-substrate:** `FlowRunner`, `FlowController`, `Scheduler`, `HostOperation`, and the `createFlowRunner`, `createScheduler`, `createHostOperation`, and `createHostDelay` factories, with the 0.0.37 claims ported (declared-then-spawn order, the spawn closure, fail-fast, `stop` not failing never-dispatched units, `pause` and `resume`, the `destroy` emitter-last order), the K16 wrapping proof with a probe of each queue error class `execute` can reject with, and the `attempt` proof (`retries: 2`, a handler failing twice, attempts 1, 2, and 3). The port reads `typescript.md` § Call slots and § Bound values before keeping per-run state in long-lived `#` fields.
5. **wf-entities:** `Workflow`, `Phase`, `Task`, and their managers hold no signal, timer, or handler; the `Task` class exports (K20).
6. **wf-stores:** journal, snapshot, and pending-index stores; the claim proofs run as `T4` in their own project.
7. **wf-runner:** the tree runner on `queue` and one `Pool` with no `FlowRunner` (K21), queue per phase, bounds, verbs, recovery at `restore()`; lifecycle-pressure claims for `restore()` twice, `restore()` during `execute`, `destroy` during `restore()`, and `pause` on a recovered run. Add the K16 wrapping proof (no raw database, queue, or pool error escapes `execute`, `restore`, `createFlowRunner`, or `createWorkflowRunner`), the K17 replay proof (two runs from a fixed `now` write identical journals), and the lease proof (0 leaked leases after abort, `bail`, a handler error, and `destroy`; attempt fencing lets a superseded attempt never settle over a newer one).
8. **wf-faces:** scheduler host adapters; single-file face tests only.
9. **wf-consumer:** the packed tarball in its ESM and CJS entries and an `AgentRunner`-shaped fixture (a `FlowRunner` subclass with `AgentRunnerInterface` and `AgentControllerInterface` extensions and `AgentFanout`-shaped use, including `controller.attempt`), plus a scratch migration of a copy of `@orkestrel/agent` under `tmp/` as the real-consumer census (never pushed to `agent`); the migration list goes to the user for the `agent` campaign; a closed `WorkflowDefinition` contract that `@orkestrel/intake` registers and admits fail-closed.
10. **wf-document, wf-audit, wf-verify:** guides, one `orkestrel-falsify` round, `T3` per host, the IndexedDB reading, and the fresh-clone release chain.
11. **wf-release:** only on the user's word and credentials.

Audit staffing (R9), applied to every unit above:

- After `wf-types`, an Opus reviewer audits `types.ts`, `errors.ts`, and the barrels. After `wf-logic`, an Opus reviewer audits `constants.ts` with the same checklist.
- After each implementation unit, dispatch scoped Sonnet reviewers in parallel, one per narrow scope (for example one per kind file group, one per entity, one per store, one per test file group). Each brief names the full law for its scope (`names.md`, `typescript.md`, `architecture.md`, `patterns.md`, `writing.md`, `documentation.md`, and `tests.md` for test scopes), orders a full read before any finding, and asks for naming, wording, and structure findings with the rule quoted.
- A scoped auditor reports; the writer or the Orchestrator applies each finding. No auditor edits source.
