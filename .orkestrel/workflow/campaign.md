# Workflow campaign summary

This file tells a session that has no memory of the campaign what the `@orkestrel/workflow` rebuild on `@orkestrel/reason` set out to do, what shipped, how the release wave ran, what the wave found, and where every remaining record lives. The campaign ran from 2026-12-11 to 2026-12-13. The user accepted the design on 2026-12-12 (R16) and the packages released on the registry on 2026-12-12 and 2026-12-13.

## How to read this file

1. Read § Outcome, then § Open work by owner.
2. Read § Where everything lives to find a file by repository. Every file named there exists on the `main` branch of its repository.
3. Read `handoff.md` in this folder for the rulings (R1 to R16), the decisions (K1 to K42), the omitted release steps, and the upstream ledger rows.
4. Read `plan.md` § Decisions, § Claims, and § State for the evidence behind a decision, and `upstream.md` for each finding (UP1 to UP52).
5. Read `ledger.md` for the unit-by-unit record of who did what, and `reason-boolean-conclusions.md` for the option 1B reading of boolean conclusions.

## Outcome

- `@orkestrel/workflow` 0.0.38 is rebuilt on `@orkestrel/reason`. Every transition, derived status, admission, and attempt settlement is the answer of a reason engine over a shipped `LogicalDefinition`. A runner enacts those answers through `@orkestrel/queue` and `@orkestrel/pool`, and durable stores keep a run recoverable.
- The wave released 58 packages in layer order on the user's registry login, with one one-time code per layer: 57 packages in the catalog plus `@orkestrel/scaffold` 0.0.164 at the end. `@orkestrel/brief` and `@orkestrel/browser` each released twice (0.0.33 then 0.0.34, and 0.0.43 then 0.0.44). `@orkestrel/scaffold` 0.0.163 released before the wave to carry the fleet catalog fixes the wave needed. `@orkestrel/toolbox` stayed out by the user's ruling.
- The branch history is one merge commit on `@orkestrel/workflow` (`c1a0d00`, tree equal to the rebuild) with `main` fast-forwarded to it. Every other repository fast-forwarded `main` from its release branch after the registry served its version.
- Two re-pin rounds after the last layer moved every trailing development range. Every ruling row read `no bump`, so those rounds released nothing. A registry sweep after each round listed no trailing range.
- No pull request exists for any branch.

## The design in brief

`plan.md` holds the full design; `handoff.md` § Decisions holds each rule as a row.

- **Two halves in one package.** The logic half imports only `@orkestrel/contract`, `@orkestrel/emitter`, and `@orkestrel/reason` (K1). Tables are `LogicalDefinition` data with `reasoning: 'logical'` and `strategy: 'forward'`; `Lifecycle` evaluates each table one time at construction and answers by lookup (K2). Derivation reads presence flags, never counts, and every table is exclusive and total over its full flag product (K3). Four tables cover task transitions, derived phase and workflow status, run admission, and attempt settlement. Each table is deep-frozen and each definition and rule carries a `name`, so `@orkestrel/interpret` describes a table with no adapter (K19).
- **The runner enacts, it does not decide.** `@orkestrel/queue` owns concurrency, order, `pause`, `resume`, `stop`, and `drain` (K5). The runner owns one `Pool`, and each attempt leases inside its queue attempt. Workflow owns each attempt: the runner starts attempts with `retries: 0` and `timeout: 0` on the queue, and a settlement table orders abort, expiry, and a thrown error (K4). `@orkestrel/worker` is not a runtime dependency (K34).
- **Generic runner trio.** `FlowRunner`, `FlowController`, and `FlowPacer` are the generic runner, per-attempt controller, and the seam that paces the loop and schedules no work (K21). The tree runner `WorkflowRunner` shares no base with `FlowRunner`. Host faces are `NodePacer` (server), `BrowserPacer`, `IdlePacer`, and `FramePacer` (browser); a caller injects the storage driver and the execution backend (K9). `Task` exports from the barrel beside `TaskInterface` (K20).
- **Durability.** The journal is the record of truth: an append-only table keyed `${run}:${sequence}` written with `Table.add`, where `CONFLICT` means a lost claim and `DRIVER` means unknown (K6). The snapshot is a cache named by `sequence`, and the run queue's job store is the pending-work index (K7). `createWorkflowStorage` binds the three stores to one injected `DatabaseInterface` with the exported `WORKFLOW_TABLES` schema (K11). `pause` and `resume` persist as journal entries (K13). Recovery runs one time at `restore()`, never polls, and delivers at-least-once (K8). Every foreign error crossing the boundary arrives wrapped in `WorkflowError` with code `STORAGE`, `CLAIM`, or `SCHEDULE` (K16).
- **Environment agnostic.** All logic lives in `src/core`. `src/server` and `src/browser` hold pacer host adapters only. The runner reads no host clock or random source except as a stated default (K17).
- **Consumers.** `@orkestrel/agent` 0.0.59 runs on the `Flow` trio with its `scheduler` option renamed to `pacer` (K41). `@orkestrel/brief` 0.0.32 renamed its `Task` to `Directive` so workflow owns `Task`. `@orkestrel/interpret` 0.0.42 carries the workflow entry that describes a definition and narrates the result of one run. `@orkestrel/toolbox` is an end consumer and was deferred; its migration list is `upstream.md` § UP39.

## What the campaign did, in order

1. **Absorb and design (2026-12-11).** Seven distillations of the fleet guides fed a design consultation and a second blind design lane; a law check ran the first design against the rules it had not read. The user ruled R1 to R6 (reason vocabulary, the accepted edge to `agent`/`infer`/`train`/`study`, tables first and the `interpret` entry after acceptance, `Task` owned by workflow, a second design lane, a fresh branch with no shared history). R7 persisted `pause` and `resume`; R8 held `main` untouched until acceptance.
2. **Build on a branch (2026-12-11 to 2026-12-12).** Types first: Checkpoint A (types, constants, names) was not ratified at first (15 findings), then ratified with changes. The four matrices came next with a full-product exclusivity and totality proof, then the logic module, the stores, and the runner. Independent audit lanes read each scope (types and constants by a deep lane, each implementation scope by a scoped lane, R9), and fix rounds applied the accepted findings. `ledger.md` lists each unit.
3. **Performance campaign (2026-12-12).** The user asked for a bottleneck campaign for the runner. R14 adopted the recommendations K36 to K41 (module-scope combinator guards, injective lifecycle keys, `resolveOptionFields` kept with the cost routed to `@orkestrel/contract`, skip lists in K40). `handoff.md` § Speed readings holds the two timing windows: the registry builds beat 0.0.37 on the batch and construction cells by 14 to 39 percent, and two cells (construction at 0 units and cold import) stayed `closest`, bound by reason (ROADMAP item 8).
4. **Agent trial and migration.** A branch on `@orkestrel/agent` ran the agent on a packed build of the rebuild with the mechanical rename and no alias (R12, K35). Its gates equalled the 0.0.37 baseline. The Orchestrator owned the migration; the result is agent 0.0.59.
5. **Upstream fixes (R15).** The user gave full authority to fix upstream and downstream packages on non-`main` branches. Source changes landed in `@orkestrel/contract` (UP2, UP35, UP41), `timeout` (UP30), `database` (UP9, UP10, UP28, UP33, UP46), `queue` (UP8, UP29), `worker`, `interpret` (UP6), and `agent`. Findings the owners must rule stay in `upstream.md`.
6. **Acceptance (R16, 2026-12-12).** The user accepted the design and told the Orchestrator to start the `interpret` entry, then authorized the release wave (attach every repository the wave lists, publish in layer order with one code per layer, one merge commit for `@orkestrel/workflow`, fast-forward the rest, scaffold last).
7. **Release wave (2026-12-12).** Layer by layer, each package ran a visit (re-pin, `scaffold overwrite`, self-pin sweep, five gates, ruling row), a bump, a fresh-clone release chain, and a pack inspection before the user's code uploaded it. After the registry served a version, the branch pushed and `main` fast-forwarded.
8. **Closing (2026-12-12 to 2026-12-13).** A registry sweep found brief 0.0.33 pinning a trailing `interpret`, so brief 0.0.34 released. Scaffold 0.0.164 released last with the refreshed catalog and vendored guide mirrors. A re-pin round over the 57 other packages and a second small round for the browser range closed the wave.

## Release wave readings

All versions were served by the registry on the date shown. `handoff.md` § Release readings repeats this table with release commits.

| Layer | Packages and versions |
| --- | --- |
| 0 | `contract` 0.0.31 |
| 1 | `timeout` 0.0.24, `abort` 0.0.24, `budget` 0.0.25, `codec` 0.0.19, `emitter` 0.0.23, `html` 0.0.27, `indexeddb` 0.0.25, `intake` 0.0.3, `jsonrpc` 0.0.10, `ndjson` 0.0.25, `sqlite` 0.0.25, `wgsl` 0.0.10 |
| 2 | `database` 0.0.36, `reason` 0.0.30, `pool` 0.0.28, `tool` 0.0.31, `console` 0.0.28, `csv` 0.0.22, `form` 0.0.26, `image` 0.0.4, `markdown` 0.0.30, `msg` 0.0.29, `process` 0.0.27, `router` 0.0.30, `sse` 0.0.22, `table` 0.0.24, `websocket` 0.0.26 |
| 3 | `queue` 0.0.32, `test` 0.0.59, `qualifier` 0.0.34, `rater` 0.0.34, `relation` 0.0.35, `guide` 0.0.40, `lsp` 0.0.22, `sea` 0.0.31, `server` 0.0.36, `template` 0.0.24, `terminal` 0.0.36, `workspace` 0.0.28 |
| 4 | `worker` 0.0.34, `memory` 0.0.5, `mcp` 0.0.51, `program` 0.0.33, `capture` 0.0.23, `middleware` 0.0.44, `workflow` 0.0.38, `interpret` 0.0.42 |
| 5 | `brief` 0.0.33 and 0.0.34, `pdf` 0.0.8, `agent` 0.0.59, `ollama` 0.0.54, `probe` 0.0.38, `browser` 0.0.43 and 0.0.44 |
| 6 and 7 | `study` 0.0.40, `infer` 0.0.13, `train` 0.0.10 (the real dependency order is `ollama`, `study`, `infer`, `train`) |
| End | `scaffold` 0.0.164 (0.0.163 released before the wave) |

- **Source-change set** (ruling `dist moved, ranges moved`): `contract`, `timeout`, `database`, `queue`, `worker`, `workflow`, `agent`, `interpret`. Every other package released as a re-pin-only release (`dist same, ranges moved`).
- **Stop rule.** A red gate or a `regressed` speed cell at workflow's layer held workflow and its path. No cell regressed.
- **Omitted release steps.** A step that failed on the release host and failed identically at the previous release with its original lockfile was omitted, with its reason quoted in the release commit body: `wgsl` (`test-service-dawn`), `server` (`test`), `ollama` (`test-service-ollama`), `probe` (`test`), `browser` (`test`, `test-service-chromium`), `infer` (`test`, `test-service-llamacpp`, `test-service-ollama`), `train` (`test`, `test-service-ollama`). `handoff.md` § Omitted release steps gives the reason and the owner action for each. Causes: the release host has no GPU adapter, no Ollama daemon or executable, and runs as root.
- **Re-pin rounds.** Round one visited the 57 packages other than scaffold; round two re-pinned the `@orkestrel/browser` development range in 14 packages and scaffold's own range after browser 0.0.44. Each round pushed its commits to the branch and fast-forwarded `main` with no registry release. Scaffold's own re-pin after browser 0.0.44 is held under the close-the-wave rule: a catalog row for browser would move vendored bytes, so scaffold's next release carries it.

## What the wave found

- **Browser self-pin defect (UP52).** `@orkestrel/browser` 0.0.43 shipped `BROWSER_HAR_CREATOR.version` at `0.0.42`, because that release commit was made by hand after an omitted gate and skipped the self-pin ruling the standard visit makes. Browser 0.0.44 fixes it. Scaffold `ROADMAP.md` item 233 asks that the release recipe require the self-pin sweep before a hand-made release commit. The six other hand-made releases carry no repeat.
- **Surface name collision.** Scaffold 0.0.164 vendors the workflow guide, which owns the bare name `LIFECYCLE_EVENTS`. `@orkestrel/interpret` renamed its test-setup constant to `INTERPRET_LIFECYCLE_EVENTS` (tests only, commit `f3a3c73`).
- **Stale range in brief 0.0.33.** It pinned `@orkestrel/interpret` `^0.0.41` because it prepared before interpret 0.0.42 was served; brief 0.0.34 fixes it.
- **Layer table tail.** The plan's layer table listed the tail in the wrong order; the real edges give `ollama`, `study`, `infer`, `train`.
- **Test fixtures on a Linux root host.** Scaffold 0.0.163 repaired fixtures that read red on a host that runs as root (UP49, with leftovers in scaffold `ROADMAP.md` items 225 and 226).
- **Environment variables break reporter tests.** The variables `AI_AGENT` and `CLAUDECODE` break `@orkestrel/test` reporter-default tests under Vitest 5; every gate and chain ran with both unset.
- **Train integration case (UP50).** The case "trains, calibrates, writes, loads, binds, and judges …" reads red on the registry build, the pinned build, and the parent commit, and a `src:server` thread-parity case reads different head digests beside it. Train 0.0.10 shipped with both red.
- **Flaky tests fixed in passing.** `@orkestrel/middleware` (`isTimeoutError` and a CSRF case, commit `6710359`) and `@orkestrel/capture` (a grace-window wait with a 5-second budget, commit `5828be1`).

## Open work by owner

| Owner | Open item |
| --- | --- |
| `@orkestrel/scaffold` | `ROADMAP.md` items 219 to 233; item 131 names `FlowPacer.yield`; a `window.md` line on `--wait 1800`; the `orchestration.md` line 103 wording; scaffold's own browser-range re-pin and catalog row wait for its next release. |
| `@orkestrel/contract` | `ROADMAP.md` items 4 (UP43) and 5 (UP44); UP1 and UP3 stay open. |
| `@orkestrel/database` | UP48 (two `JSONDriver` instances over one file) and the UP45 readings. |
| `@orkestrel/budget` | Scaffold `ROADMAP.md` item 231 (`BudgetError` shape). |
| `@orkestrel/guide` | Scaffold `ROADMAP.md` item 229 (UP47). |
| `@orkestrel/train` | UP50 and the thread-parity case. |
| `@orkestrel/test` | Decide whether to harden reporter-default tests against `AI_AGENT` and `CLAUDECODE`. |
| `@orkestrel/toolbox` | UP39: five of its 12 imported names are absent (`createWorkflowContract`, `MAX_TIMER_MS`, `WorkflowStoreInterface`, `createInMemoryWorkflowStore`, the per-run `store` option). |
| `@orkestrel/workflow` | `ROADMAP.md` items 1 to 13 (each states its own trigger). |
| The user | UP11 (database-family records unreachable); V1 and V2 (scaffold item 232); nine stray root files `/pin-*-status-final.*` left by earlier pin runs on the first machine; real-GPU runs for the `wgsl` and `infer` omissions and the host-bound `server`, `probe`, and `browser` cases; live Ollama runs for `ollama`, `infer`, and `train`; whether to delete `.orkestrel/workflow` (see § Retention). |

## Where everything lives

Every path below exists on `main` of its repository on 2026-12-13.

- **`orkestrel/workflow`**
  - `.orkestrel/workflow/campaign.md` (this file), `handoff.md`, `plan.md`, `upstream.md`, `ledger.md`, `reason-boolean-conclusions.md`.
  - `ROADMAP.md` (13 open items), `guides/workflow.md` (the documented surface), `README.md`, `AGENTS.md`.
  - `src/core` (tables, `Lifecycle`, `FlowRunner`, `FlowController`, `FlowPacer`, `WorkflowRunner`, `WorkflowPersistence`, `stores/`), `src/server` (`NodePacer`), `src/browser` (`BrowserPacer`, `IdlePacer`, `FramePacer`), `tests/`.
- **`orkestrel/scaffold`**: `ROADMAP.md` (items 219 to 233), `.agents/skills/orkestrel-publish/` (the release skill and its `references/wave.md`, `release.md`, `recovery.md`), `host.json`, `.claude/agents/orkestrel.md` (the catalog table).
- **`orkestrel/contract`**: `ROADMAP.md` items 4 and 5; `guides/contract.md`.
- **`orkestrel/database`**: `guides/database.md` (journal and claim semantics the stores rely on).
- **`orkestrel/queue`, `pool`, `timeout`, `worker`**: `guides/<name>.md`; the upstream fixes are in their release commits.
- **`orkestrel/interpret`**: `src/core` (`Narrator`, `FamilyNarrator`, and the workflow entry), `guides/interpret.md`, `guides/workflow.md` (mirror of the workflow guide).
- **`orkestrel/agent`**: `guides/agent.md` and `src/core/agents` (migrated onto the `Flow` trio, option `pacer`); the migration branch `claude/agent-on-workflow-reason` is merged into `main`.
- **`orkestrel/brief`**: `guides/brief.md` (`Directive` in place of `Task`).
- **Every other released repository**: the release commit `Release X`, the re-pin commit, and the `Overwrite with scaffold 0.0.164` commit sit on `main`; the omitted steps are quoted in each release commit body.

Files that live only on the machine that ran the wave, never on `main`:

- `tmp/` under each repository (git-ignored): lane journals (`tmp/runs/`), chain journals (`tmp/chains/<name>/`), probes and drivers (`tmp/probes/wave/`: `prepare.ts`, `round.ts`, `push.ts`, `sweep.ts`, `suites.ts`), pack inspections, and result rows (`tmp/wave/results/`). The wave recipe they implement is scaffold's `.agents/skills/orkestrel-publish/references/wave.md`; rebuild any of them from that recipe.

## Repository heads

The following table lists each package's registry version and its remote `main` head on 2026-12-13, read from the registry and `git ls-remote` after the second re-pin round. A `main` head is the last re-pin, overwrite, rename, or release commit of that repository; the `Release X` commit sits earlier in each history unless the head is the release. The `workflow` and `scaffold` heads move when this file and `handoff.md` land, so read `git log -1` on their `main`.

| Package | Served | `main` head |
| --- | --- | --- |
| `abort` | 0.0.24 | `838635b` |
| `agent` | 0.0.59 | `62a6a66` |
| `brief` | 0.0.34 | `a7777c3` |
| `browser` | 0.0.44 | `e5d90e2` |
| `budget` | 0.0.25 | `0516955` |
| `capture` | 0.0.23 | `d06749c` |
| `codec` | 0.0.19 | `f4c2e80` |
| `console` | 0.0.28 | `e2642f6` |
| `contract` | 0.0.31 | `3bb490e` |
| `csv` | 0.0.22 | `06cdd7e` |
| `database` | 0.0.36 | `93573f4` |
| `emitter` | 0.0.23 | `a3ec1d2` |
| `form` | 0.0.26 | `0b1d3a9` |
| `guide` | 0.0.40 | `fc07ee1` |
| `html` | 0.0.27 | `6591596` |
| `image` | 0.0.4 | `f91d267` |
| `indexeddb` | 0.0.25 | `d62f832` |
| `infer` | 0.0.13 | `36090bc` |
| `intake` | 0.0.3 | `57c1fae` |
| `interpret` | 0.0.42 | `f3a3c73` |
| `jsonrpc` | 0.0.10 | `6ae2c43` |
| `lsp` | 0.0.22 | `428845f` |
| `markdown` | 0.0.30 | `977e1a5` |
| `mcp` | 0.0.51 | `95c652a` |
| `memory` | 0.0.5 | `711dd72` |
| `middleware` | 0.0.44 | `ff74f49` |
| `msg` | 0.0.29 | `7df4729` |
| `ndjson` | 0.0.25 | `16cf1ee` |
| `ollama` | 0.0.54 | `0b78a1a` |
| `pdf` | 0.0.8 | `e1a1b50` |
| `pool` | 0.0.28 | `d9165b2` |
| `probe` | 0.0.38 | `45deefa` |
| `process` | 0.0.27 | `61f59ba` |
| `program` | 0.0.33 | `17cb19a` |
| `qualifier` | 0.0.34 | `11c7b72` |
| `queue` | 0.0.32 | `a065675` |
| `rater` | 0.0.34 | `baeef91` |
| `reason` | 0.0.30 | `93a3c46` |
| `relation` | 0.0.35 | `e7dbf83` |
| `router` | 0.0.30 | `71ddaf4` |
| `scaffold` | 0.0.164 | `3c86820` |
| `sea` | 0.0.31 | `5a8c1b6` |
| `server` | 0.0.36 | `8a60e91` |
| `sqlite` | 0.0.25 | `6ab6a57` |
| `sse` | 0.0.22 | `bce96e5` |
| `study` | 0.0.40 | `db5676c` |
| `table` | 0.0.24 | `7c0479d` |
| `template` | 0.0.24 | `c120206` |
| `terminal` | 0.0.36 | `6dd8019` |
| `test` | 0.0.59 | `088cf1e` |
| `timeout` | 0.0.24 | `2cbab33` |
| `tool` | 0.0.31 | `14c500b` |
| `train` | 0.0.10 | `110452f` |
| `websocket` | 0.0.26 | `f8490a5` |
| `wgsl` | 0.0.10 | `a82c9ee` |
| `worker` | 0.0.34 | `51e852d` |
| `workflow` | 0.0.38 | `cf67a10` |
| `workspace` | 0.0.28 | `5be6a2e` |

## Conventions the next session must keep

- Read scaffold's `AGENTS.md`, `.agents/orchestration.md`, the matching `.claude/rules/` files, and the dispatch-named skill before any change; scaffold wins on any difference.
- Publication is the user's decision and credential. Upload only with a one-time code the user supplies; never substitute a token or another login flow. Publish serially in layer order; rollback is fix-forward, because the registry allows no unpublish.
- Never write to `main` ahead of the registry serving a version. Fast-forward `main` only from a branch that contains `origin/main`. Open no pull request unless the user asks.
- Make a hand-made release commit only after the self-pin sweep against the prior version (`pins.ts --version PRIOR`) and with each omitted step quoted exactly as the chain journal's `omitted.txt` states it.
- Run each gate on a host-bound failure as its own lane, prove each omitted step identical at the previous release with its original lockfile, and never skip a test to turn a gate green.

## Retention

The `.orkestrel/workflow` folder stays until the user rules on deleting it. `ROADMAP.md` of each repository survives the folder.
