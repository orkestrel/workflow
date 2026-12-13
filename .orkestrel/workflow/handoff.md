# Workflow campaign handoff

This file carries the rulings, decisions, release readings, and upstream findings of the `@orkestrel/workflow` rebuild on `@orkestrel/reason` to the session that applies them in the owners' packages. The campaign was accepted on 2026-12-12 (R16) and released in one wave on 2026-12-12. Readings date from that day unless a row names another date.

## Read order

1. Read § State at handoff, then § Apply by owner.
2. Read § Upstream ledger for the owner whose package you are in.
3. Read `plan.md` § Decisions (K1 to K42) and `upstream.md` for the evidence behind a row. Both files stay in this folder until the retention step in § Retention.
4. Read `ROADMAP.md` at the repository root for the open items of this package; they survive the folder.

## State at handoff

- Branch `claude/workflow-on-reason` holds the rebuild. One merge commit (`c1a0d00`, parents `357b5a8` and `f2264f5`, tree equal to `357b5a8`) joined it to `main`, and `main` fast-forwarded to it.
- Every other repository released on branch `claude/workflow-upstream` and fast-forwarded `main` after the registry served its version. The agent migration released from branch `claude/agent-on-workflow-reason` and fast-forwarded `main` of `@orkestrel/agent`.
- No pull request exists for any of these branches.
- `@orkestrel/toolbox` is deferred by the user (UP39); it publishes nothing in this wave.
- Release order came from `wave.ts --plan` and is not restated here.

## Rulings

| Id | Date | Ruling |
| --- | --- | --- |
| R1 | 2026-12-11 | Write the logic in reason's vocabulary and evaluate it with reason's engines. A fifth `reasoning` inside `@orkestrel/reason` is refused. |
| R2 | 2026-12-11 | Accept the `@orkestrel/workflow` to `@orkestrel/reason` edge and its reach into `agent`, `infer`, `train`, and `study`. |
| R3 | 2026-12-11 | Ship tables only; open the `@orkestrel/interpret` entry after acceptance (done under R16). |
| R4 | 2026-12-11 | `@orkestrel/workflow` owns `Task` with full authority; `@orkestrel/brief` follows (renamed `Task` to `Directive` in 0.0.32). |
| R5 | 2026-12-11 | Run a second blind design lane; reconciled in `plan.md`. |
| R6 | 2026-12-11 | Build the package fresh on a branch with no shared history; bring over only files a unit names. |
| R7 | 2026-12-11 | Persist `pause` and `resume` as journal entries so a recovered run restores paused. |
| R8 | 2026-12-11 | Never write `main` before the user accepts; publication stays the user's decision and credential. |
| R9 | 2026-12-11 | Audit staffing: a deep audit lane on `types.ts` and `constants.ts`; scoped compliance audits per implementation scope. |
| R10 | 2026-12-11 | The fleet dossier holds precedence over every earlier input; `@orkestrel/toolbox` is an end consumer and bounds no name, shape, or order. |
| R11 | 2026-12-11 | Export `Task`; design the package as if `@orkestrel/brief` does not exist. |
| R12 | 2026-12-11 | `@orkestrel/agent` adjusts to the generic runner with an `Agent*` name only where it adds a member or behavior; no alias. On 2026-12-12 the user made the Orchestrator responsible for both packages. |
| R14 | 2026-12-12 | Adopt the `wf-perf-decide` recommendations (K36 to K41); record every package that needs a change in `upstream.md`. |
| R15 | 2026-12-12 | Full authority to fix upstream and downstream packages on non-`main` branches; a release wave follows after the set settles, on the user's credential. |
| R16 | 2026-12-12 | The user accepted the rebuilt design and told the Orchestrator to start the `@orkestrel/interpret` entry. |

## Decisions

`plan.md` § Decisions holds the full text and evidence. Each row here is the rule a later session must keep.

| Id | Rule |
| --- | --- |
| K1 | One package. The logic module imports only `@orkestrel/contract`, `@orkestrel/emitter`, and `@orkestrel/reason`. |
| K2 | Tables are `LogicalDefinition` data (`reasoning: 'logical'`, `strategy: 'forward'`); `Lifecycle` evaluates each one time at construction and answers by lookup. |
| K3 | Derivation reads presence flags, never counts or a `shape` label; rows are exclusive and total over the full flag product. |
| K4 | Workflow owns each attempt; the runner starts attempts with `retries: 0` and `timeout: 0` on `queue`; a settlement table orders abort, expiry, and thrown error. |
| K5 | `queue` owns concurrency, order, `pause`, `resume`, `stop`, `drain`; the runner owns one `Pool` and each attempt leases inside its queue attempt. |
| K6 | The journal is the record of truth: an append-only table keyed `${run}:${sequence}` written with `Table.add`; `CONFLICT` means a lost claim, `DRIVER` means unknown and the writer retries after a read. |
| K7 | The snapshot is a cache named by `sequence`; the run queue's job store is the pending-work index. |
| K8 | Recovery runs one time, at `restore()`, and never polls; delivery is at-least-once; a recovered running task takes `fail` with origin `recovery`. |
| K9 | A caller injects the storage driver and the execution backend; `src/server` and `src/browser` hold pacer host adapters only. |
| K10 | Superseded by K21. |
| K11 | `createWorkflowStorage` binds journal, snapshot, and job stores to one injected `DatabaseInterface` with the exported `WORKFLOW_TABLES` schema. |
| K12 | `WorkflowError` code `CLAIM` joins the closed code union; the database journal store rejects with it on a duplicate-key `CONFLICT`. |
| K13 | `pause` and `resume` are journal entries at `path: []` only; phase and task gates stay runtime-only. |
| K14 | `errors.ts` carries the `WorkflowError` class and `isWorkflowError` guard with `CLAIM` admitted. |
| K15 | The run id is the workflow id; a second `execute` of a stored id rejects `CLAIM` until the caller removes the journal and snapshot rows. |
| K16 | Every foreign error crossing the boundary arrives wrapped in `WorkflowError` with `cause`: `STORAGE`, `CLAIM`, or `SCHEDULE`. A handler error and an abort reason pass through verbatim. |
| K17 | The runner takes `now`, `pacer`, `owner`, and storage by injection and reads no host clock or random source except as a stated default. |
| K18 | Snapshots hold JSON only; journal entries hold events, never trees; clone with `cloneJSONValue` at store ingress and egress. |
| K19 | Each table is deep-frozen and each definition and rule carries a `name`, so `@orkestrel/interpret` describes it with no adapter. |
| K20 | `Task` exports from the barrel beside `TaskInterface`. |
| K21 | The generic trio is `FlowRunner`, `FlowController`, and `FlowPacer` (the seam that paces the loop and schedules no work); host faces are `NodePacer`, `BrowserPacer`, `IdlePacer`, `FramePacer`; `HostSchedule` is `HostOperation`; `WorkflowRunnerOptions.scheduler` is `pacer`. The tree runner shares no base with `FlowRunner`. |
| K22 to K28 | Every default a constructor applies is a required mount field: `WorkflowMountOptions`, `WorkflowManagerMountOptions`, `WorkflowRunnerMountOptions` carry `lifecycle`, `now`, `pacer`, `functions`, `pool`, and `owner`; `WorkflowPersistenceOptions` carries `now`; `WorkflowCheckpoint` gains `change`. The factory applies the defaults. |
| K29 | Status derivation counts a phase as started only when a task holds `attempts > 0`; recovery applies the same forced-phase sweep as the live runner. |
| K30 | The admission table keeps the complementary flags `refused`, `stopped`, and `dispatched`; no three-state literal (reason refuses a `false` conclusion permanently, option 1B). |
| K31 | Every code token in comment prose carries a kind noun. |
| K32 | K22 to K28 ratified as one amendment by a non-author pass. |
| K33 | `JOURNAL_RETRIES` stays 3; a second writer process on one SQLite file needs `createSQLiteDriver({ path, timeout })` set by the consumer. |
| K34 | `@orkestrel/worker` leaves `dependencies` because no `src` file imports it. |
| K35 | An `Agent*` declaration that adds no member or behavior is an alias and is refused. |
| K36 | Build each combinator guard one time at module scope with the `whereOf(objectOf({...}), …)` form. |
| K37 | Lifecycle lookup keys come from fixed fields with an injective key; no sort, no serialization on the accept path. |
| K38 | `resolveOptionFields` stays on every constructor bag; the cost route is `@orkestrel/contract` (UP41, released in contract 0.0.31). |
| K39 | Performance targets: `meet or beat` for B1 and B3 at every concurrency, B2 at 5 and 7 units, and construction at 7 units; `closest` with a priced residual for the rest. |
| K40 | Skip the emit gate, the counter id, the pool lease skip, retry inside the queue, one `AbortSignal.any` per attempt, and a module-level default `Lifecycle`. |
| K41 | The `agent` option `scheduler`, the `schedulers` record, and `scheduler(name)` rename to `pacer` with the serialized job field; a stored job carrying `scheduler` is refused with `AgentError` code `REGISTRY`. |
| K42 | `WorkflowRunner` starts its pool one time before the first lease through one shared promise; a `start()` rejection clears the promise and wraps like an `acquire` rejection. |

## Release readings

All versions were confirmed served by the registry on 2026-12-12 after the upload. The bump ruling for every package named a bump: `dist moved, ranges moved` for the source-change set (`contract`, `timeout`, `database`, `queue`, `worker`, `workflow`, `agent`, `interpret`) and `dist same, ranges moved` for the re-pin-only releases.

| Layer | Package and version |
| --- | --- |
| 0 | `contract` 0.0.31 |
| 1 | `timeout` 0.0.24, `abort` 0.0.24, `budget` 0.0.25, `codec` 0.0.19, `emitter` 0.0.23, `html` 0.0.27, `indexeddb` 0.0.25, `intake` 0.0.3, `jsonrpc` 0.0.10, `ndjson` 0.0.25, `sqlite` 0.0.25, `wgsl` 0.0.10 |
| 2 | `database` 0.0.36, `reason` 0.0.30, `pool` 0.0.28, `tool` 0.0.31, `console` 0.0.28, `csv` 0.0.22, `form` 0.0.26, `image` 0.0.4, `markdown` 0.0.30, `msg` 0.0.29, `process` 0.0.27, `router` 0.0.30, `sse` 0.0.22, `table` 0.0.24, `websocket` 0.0.26 |
| 3 | `queue` 0.0.32, `test` 0.0.59, `qualifier` 0.0.34, `rater` 0.0.34, `relation` 0.0.35, `guide` 0.0.40, `lsp` 0.0.22, `sea` 0.0.31, `server` 0.0.36, `template` 0.0.24, `terminal` 0.0.36, `workspace` 0.0.28 |
| 4 | `worker` 0.0.34, `memory` 0.0.5, `mcp` 0.0.51, `program` 0.0.33, `capture` 0.0.23, `middleware` 0.0.44, `workflow` 0.0.38, `interpret` 0.0.42 |
| 5 | `brief` 0.0.33 (re-released as 0.0.34), `pdf` 0.0.8, `agent` 0.0.59, `ollama` 0.0.54, `probe` 0.0.38, `browser` 0.0.43 (re-released as 0.0.44 at `e5d90e2`, UP52) |
| 6 | `study` 0.0.40 |
| 7 | `infer` 0.0.13, `train` 0.0.10 |

The plan's layer table differs from the real edges at the tail: the dependency order is `ollama`, `study`, `infer`, `train`. `@orkestrel/scaffold` 0.0.164 released last, at `bd2a4d4`, after the user asked for it at the end of acceptance; its chain ran all 9 steps with no omission, and the registry served it on 2026-12-12.

The release commit of each package names its served version in its subject. `@orkestrel/workflow` 0.0.38 released at `357b5a8`; `@orkestrel/interpret` 0.0.42 at `cc2248b`; `@orkestrel/agent` 0.0.59 at `b2153be`; `@orkestrel/study` 0.0.40 at `5167464`; `@orkestrel/infer` 0.0.13 at `91ec3e7`; `@orkestrel/train` 0.0.10 at `ff37339`; `@orkestrel/brief` 0.0.34 at `b9a6fef`.

`@orkestrel/brief` 0.0.33 declared `@orkestrel/interpret` `^0.0.41` because it was prepared before the registry served interpret 0.0.42. Brief 0.0.34 declares `^0.0.42` and omits no release step.

### Omitted release steps

A release step that fails on the release host and fails identically at the previous release with its original lockfile is omitted with its reason quoted in the release commit body and in `omitted.txt` of the chain journal. Every other suite of the aggregate ran as its own step.

| Package | Step | Reason class | Owner action |
| --- | --- | --- | --- |
| `wgsl` 0.0.10 | `test-service-dawn` | host has no GPU adapter; software WebGPU fails 6 of 95 Dawn cases | run one time on a host with a GPU adapter |
| `server` 0.0.36 | `test` | the `src:server` case "reports a queued pipelined body failure sharing the active ECONNRESET" fails at Release 0.0.35 | owner reads the case |
| `ollama` 0.0.54 | `test-service-ollama` | needs a live Ollama daemon and the model `qwen3.5:4b-q4_K_M` at 127.0.0.1:11434; dist unchanged | run on a host with the daemon |
| `probe` 0.0.38 | `test` | seven cases (TypeStage, ProbeServer, Probe, bin) fail identically at Release 0.0.37 on a host that runs as root | owner reads the seven cases |
| `browser` 0.0.43 | `test`, `test-service-chromium` | one `src:server` case and four `browser.test.ts` service cases fail or time out identically at Release 0.0.42 | owner reads both classes |
| `browser` 0.0.44 | `test`, `test-service-chromium` | the same `src:server` case and the same four service cases fail or time out identically at Release 0.0.43 (258 of 263 service cases passed there) | owner reads both classes |
| `infer` 0.0.13 | `test` | 161 `src:browser` cases, 1 `setup` case, and 10 `setup:browser` cases fail identically at Release 0.0.12 because the host has no WebGPU adapter | run one time on a host with a GPU adapter |
| `infer` 0.0.13 | `test-service-llamacpp`, `test-service-ollama` | the host has no executable at `STUDY_OLLAMA` and no Ollama daemon; 2 and 24 test files fail identically at Release 0.0.12 | run on a host with the llama.cpp binary and the daemon |
| `train` 0.0.10 | `test` | 8 cases fail identically at the parent commit `2eef5c5`: six WebGPU browser cases, the `src:core` case of UP50, and the `src:server` thread-parity case, which reads different head digests; the ruling reads `dist moved` | run on a host with a GPU adapter; owner reads UP50 and the thread-parity case |
| `train` 0.0.10 | `test-service-ollama` | 2 test files need an Ollama executable at `STUDY_OLLAMA`; identical at the parent commit | run on a host with the daemon |

### Closing registry sweep and re-pin round

The sweep over the 58 released packages on 2026-12-12, after `brief` 0.0.34 and before `scaffold` 0.0.164 was served, found 147 trailing `@orkestrel` development ranges and no trailing runtime, peer, or optional range. The development ranges trailed the versions this wave served for `probe` (`^0.0.37`), `test` (`^0.0.58`), `guide` (`^0.0.39`), `browser` (`^0.0.42`), `interpret` (`^0.0.41`), and single ranges for `markdown`, `template`, `study`, `process`, `ollama`, `html`, `emitter`, `contract`, and `console`. The user ruled to run the re-pin round after `scaffold` 0.0.164 was served.

The round visited the 57 packages other than `scaffold` in layer order, with `workflow` last. Each visit re-pinned the development ranges and the `@orkestrel/scaffold` range, installed, ran `scaffold overwrite`, swept the self-pins, ran the five gates, and read the ruling row.

- Every ruling row read `no bump | dist same, ranges same`. The 56 packages other than `browser` pushed their branch and fast-forwarded `main` with the re-pin commit, the overwrite commit, and no registry release. The `workflow` fast-forward carried the handoff commits to `main`, because the branch held them.
- `interpret` read red on the `surface` rule: scaffold 0.0.164 vendors the `workflow` guide, which assigns the bare name `LIFECYCLE_EVENTS` to `workflow`. The `interpret` test setup declared a different `LIFECYCLE_EVENTS` (the `Interpret` method events), so the owner kept the name and `interpret` renamed its constant to `INTERPRET_LIFECYCLE_EVENTS` in commit `f3a3c73`. The rename touches tests only.
- `server`, `probe`, `infer`, and `train` read red on the host-bound cases already listed under § Omitted release steps (`probe` six of the seven; the other counts match the release readings); each package's remaining suites of the aggregate gate passed as separate lanes.
- `browser` read red on two cases. One is the `src:server` case already omitted at 0.0.43. The other is real and shipped: `BROWSER_HAR_CREATOR.version` in `src/core/constants.ts` reads `0.0.42` in published `@orkestrel/browser` 0.0.43, so HAR archives stamp the previous release. The release commit for 0.0.43 was made by hand after an omitted gate and skipped the self-pin ruling that the standard visit makes (UP52). The sweep of the six other hand-made releases (`wgsl`, `server`, `ollama`, `probe`, `infer`, `train`) found no own hit.

After the round, a registry sweep listed 0 trailing ranges.

Round two followed `browser` 0.0.44 (UP52). A sweep on 2026-12-13 listed 15 development ranges on `@orkestrel/browser` `^0.0.43`. The round re-pinned the 14 packages other than `scaffold` (`console`, `database`, `form`, `image`, `indexeddb`, `infer`, `memory`, `ollama`, `pdf`, `table`, `test`, `train`, `worker`, `workflow`) with the same visit stages. Every ruling row read `no bump | dist same, ranges same`; `infer` and `train` read red on the host-bound cases already listed under § Omitted release steps, with the same counts, and their remaining suites passed as separate lanes. The `scaffold` range on `@orkestrel/browser` (`^0.0.43`) is the one trailing range that remains: `wave.md` § Close the wave item 5 holds a `scaffold` re-pin that rules a bump, so the scaffold owner prices and releases it (0.0.165).

### Speed readings for workflow 0.0.38

- Window r1 (registry builds, bar 7.98 percent): B1 −34 to −39 percent, B3 −25 to −26 percent, construction at 7 units −19.4 percent and at 1 unit −14.1 percent: all `beat`. Construction at 0 units +77.75 percent and cold import +59.82 percent are the two recorded `closest` residuals (reason-bound; ROADMAP item 8).
- Window r2 (bar 3.27 percent): the three durable cells read `unresolved` (spread exceeds the bar); `o1-ctor` +4.33 percent is a `closest` cell. No `meet or beat` cell regressed, so the DR2 stop rule did not hold the release.

## Upstream ledger

`upstream.md` holds the evidence for each row. Statuses read 2026-12-12 after the wave.

| Id | Owner | Status | Carrier |
| --- | --- | --- | --- |
| UP1 | `contract` | open; not applied | none; the owner reads `upstream.md` § UP1 |
| UP2 | `contract` | released | contract 0.0.31 (`d7c3840`, `f6ae755`) |
| UP3 | `contract` | open; deferred | workflow `ROADMAP.md` item 12 |
| UP4 | `reason` | open; owner to confirm | none |
| UP5 | `reason` | closed (option 1B) | `reason-boolean-conclusions.md` |
| UP6 | `interpret` | released | interpret 0.0.42 (workflow entry) |
| UP7 | `emitter` | open | none |
| UP8 | `queue` | released | queue 0.0.32 (`57c6cbe`) |
| UP9, UP10 | `database` | released | database 0.0.36 (`85013cb`) |
| UP11 | user | open | database-family `.orkestrel` records on no reachable branch |
| UP12 | `database` | closed | one transition is one entry |
| UP13 | `scaffold` | closed | scaffold 0.0.163 vendors the `brief` 0.0.32 guide; workflow's policy suite reads green |
| UP14 | `scaffold` | open | scaffold `ROADMAP.md` item 219 |
| UP15, UP17, UP21 | `scaffold` | info | none |
| UP16 | `scaffold` | open | scaffold `ROADMAP.md` item 220 |
| UP18 | `scaffold` | open | scaffold `ROADMAP.md` item 221 |
| UP19 | `scaffold` | open | scaffold `ROADMAP.md` item 222 |
| UP20 | `scaffold` | open | scaffold `ROADMAP.md` item 223 |
| UP22 | `scaffold` | open | scaffold `ROADMAP.md` item 224 |
| UP23, UP36, UP37 | `agent` | released | agent 0.0.59 (`b2153be`) |
| UP24 | `brief` | closed | brief 0.0.32 |
| UP25 | consumers | info | `supervisor` and `taverna` follow the packages |
| UP26 | `pool`, `queue`, `timeout` | closed | K42 and `wf-fix-pool` |
| UP27, UP31, UP32, UP34, UP40 | `database`, `budget`, `pool`, `queue` | info | K33 for UP40 |
| UP28, UP33, UP46 | `database` | released | database 0.0.36 (`bd83857`, `3e88427`) |
| UP29 | `queue` | released | queue 0.0.32 (`99ad3ff`) |
| UP30 | `timeout` | released | timeout 0.0.24 (`9cda523`) |
| UP35, UP41 | `contract` | released | contract 0.0.31 (`f6ae755`, `68d0199`) |
| UP38 | dependents | released | `ollama` 0.0.54, `study` 0.0.40, `infer` 0.0.13, `train` 0.0.10 |
| UP39 | `toolbox` | deferred by the user | the migration table in `upstream.md` § UP39 |
| UP42 | `agent` | info | none |
| UP43 | `contract` | deferred | contract `ROADMAP.md` item 4 |
| UP44 | `contract` | deferred | contract `ROADMAP.md` item 5 |
| UP45 | `database` | info | scaffold `ROADMAP.md` item 228 |
| UP47 | `guide` | info | scaffold `ROADMAP.md` item 229 |
| UP48 | `database` | ruled out (no branch fix) | scaffold `ROADMAP.md` item 230 |
| UP49 | `scaffold` | fixed in 0.0.163 (`6dc39ad`); leftovers open | scaffold `ROADMAP.md` items 225 and 226 |
| UP50 | `train` | open; shipped in train 0.0.10 with the case red | none; the owner reads `upstream.md` § UP50 and the `src:server` thread-parity case |
| UP51 | `scaffold` | open | scaffold `ROADMAP.md` item 227 |
| UP52 | `browser` | defect in 0.0.43 (HAR creator version reads `0.0.42`); fixed in 0.0.44 (`e5d90e2`), served 2026-12-13 | `ed7608b` moves the constant and its guide row; a hand-made release commit must run the self-pin sweep against the prior version before the bump |

## Apply by owner

| Owner | Apply |
| --- | --- |
| `@orkestrel/scaffold` | `ROADMAP.md` items 219 to 233 (branch `claude/workflow-upstream`, head `3c86820`, which is also `main`; `bd2a4d4` is the 0.0.164 release commit); item 131 names `FlowPacer.yield`; a `window.md` line on `--wait 1800`; the `orchestration.md` line 103 wording. |
| `@orkestrel/contract` | `ROADMAP.md` items 4 (UP43) and 5 (UP44); UP1 and UP3 stay open. |
| `@orkestrel/database` | UP48 (two `JSONDriver` instances over one file) and UP45 readings. |
| `@orkestrel/toolbox` | UP39: five of its 12 imported names are absent (`createWorkflowContract`, `MAX_TIMER_MS`, `WorkflowStoreInterface`, `createInMemoryWorkflowStore`, the per-run `store` option). |
| `@orkestrel/train` | UP50: the integration case "trains, calibrates, writes, loads, binds, and judges …" reads red on the release host on the registry build, the pinned build, and the parent commit. |
| `@orkestrel/test` | Decide whether to harden the reporter-default tests against the `AI_AGENT` and `CLAUDECODE` environment variables, which break them. |
| The user | UP11 (database-family records); V1 and V2 (scaffold `ROADMAP.md` item 232); nine stray root files `/pin-*-status-final.*` left by earlier pin runs; a real-GPU run for the `wgsl` and `infer` omissions; the host-bound `server`, `probe`, and `browser` cases. |

## Retention

`.orkestrel/workflow` holds `ledger.md`, `plan.md`, `reason-boolean-conclusions.md`, `upstream.md`, and this file. The `orkestrel-debrief` retention reference deletes the folder at acceptance after surviving files move to root homes. The folder stays until the user rules; this file and `ROADMAP.md` are the surviving record.
