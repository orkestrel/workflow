# Upstream ledger: findings that belong to other packages

This file lists every finding from the `@orkestrel/workflow` campaign that another package or campaign must answer, so each owner can fix one in a separate session and you can then return here. Each entry names where the finding bites in this package, which lets you trace a later upstream release back to the change owed here.

Every unit that reports a cross-package finding appends an entry. The Orchestrator sets the status only after the owner answers. Readings date from 2026-12-11 on the branch `claude/workflow-on-reason`; the version in an entry is the version the reading ran against.

## Status values

- `open`: the owner has not answered.
- `waiting`: the owner fixed it and a release is owed before this package can follow.
- `closed`: the owner released the fix and this package followed, or the owner ruled the item out.
- `info`: a reading for the owner, with no action owed.
- `deferred`: you set the item aside, so no owner is waiting and nothing blocks a release; the entry keeps the record for a later session.

## Index

| ID | Owner | Finding | Status |
| --- | --- | --- | --- |
| UP1 | `@orkestrel/contract` | `cloneJSONValue` drops the underlying fault, so a store fault never reaches an `open` caller | open |
| UP2 | `@orkestrel/contract` | no guard-taking clone returns `T`, so the four tables stay hand-frozen | landed on `claude/workflow-upstream` at `d7c3840` and `f6ae755` on contract (unpublished) |
| UP3 | `@orkestrel/contract` | no uniqueness fault, so admission scans repeated ids itself | open |
| UP4 | `@orkestrel/reason` | a matrix `yes` cell compiles to the string `'yes'`, which the parity test maps to `true` | open (owner to confirm) |
| UP5 | `@orkestrel/reason` | a conclusion cannot assert boolean `false` | closed (option 1B) |
| UP6 | `@orkestrel/interpret` | `Narrator.audit` reports 16 label gaps without a caller glossary; the workflow entry landed on `claude/workflow-upstream` at `869cbcf`, `41ead79`, `7919d58`, and `c902c70` (unpublished) | info |
| UP7 | `@orkestrel/emitter` | no teardown hook, so the `destroy` order between emitters is unobservable | open |
| UP8 | `@orkestrel/queue` | the queue reports no attempt number, so the runner derives one | landed on `claude/workflow-upstream` at `57c6cbe` on queue (unpublished) |
| UP9 | `@orkestrel/database` | the JSON driver is one process per file and rewrites the whole document on each write | landed on `claude/workflow-upstream` at `85013cb` on database (unpublished): a two-instance server case and one guide sentence |
| UP10 | `@orkestrel/database` | the IndexedDB driver has no measured claim exclusion across tabs | landed on `claude/workflow-upstream` at `85013cb` on database (unpublished): a two-connection browser case and one guide sentence; separate tabs are not exercised |
| UP11 | database-family campaign | its `.orkestrel` records are not on any reachable branch | open (you) |
| UP12 | `@orkestrel/database` | the journal batch gap (DW1): ruled out, one transition is one entry | closed |
| UP27 | `@orkestrel/database` | driver readings: `-0`, busy `open()`, full scans on range reads, JSON growth 2.58 | info |
| UP28 | `@orkestrel/database` | a `CONFLICT` from a root operation during a transaction might read as a lost claim | landed on `claude/workflow-upstream` at `bd83857` on database (unpublished) |
| UP13 | `@orkestrel/scaffold` | the vendored brief guide still lists `Task`, so the offline policy test reads one red | published as scaffold 0.0.163 on 2026-12-12 (its `dist/host/guides/brief.md` lists `Directive` 39 times and no `Task` row); closes after this package bumps the development dependency and `tests/policy.test.ts` reads green; read 2026-12-12 in a detached worktree at scaffold 0.0.163: `test:policy` 207 passed and 1 skipped (208), so the bump closes it at the release visit |
| UP14 | `@orkestrel/scaffold` | `scaffold surface` reports a hard-linked file as "not readable text" | open |
| UP15 | `@orkestrel/scaffold` | `scaffold surface` reads no name from `tests/setup.ts` | info |
| UP16 | `@orkestrel/scaffold` | `policy/no-mocking` bans `vi.stubGlobal`, and no rule names the way to test an absent host global | open |
| UP17 | `@orkestrel/scaffold` | the matrix scanner admits `owed` only on a single-outcome row | info |
| UP18 | `@orkestrel/scaffold` | `typescript.md` says `readonly T[]` and the lint gate refuses it | open |
| UP19 | `@orkestrel/scaffold` | seven rule readings the faces audits could not settle | open |
| UP20 | `@orkestrel/scaffold` | `policy/no-test-helper` passes repeated inline test infrastructure | open |
| UP21 | `@orkestrel/scaffold` | `rejects.toThrow('TEXT')` passes for an `undefined` rejection | info |
| UP22 | `@orkestrel/scaffold` | `lane.js` leaves an untracked `releases/` folder, writes `tmp/runs/`, and caps `--solo` | open |
| UP23 | `@orkestrel/agent` | migration census and the alias question for `AgentRunner` | open (this campaign, R12 revised) |
| UP24 | `@orkestrel/brief` | `Task` renamed to `Directive` in 0.0.32 | closed |
| UP25 | consumers | `toolbox` (deferred), `supervisor`, and `taverna` follow the packages | info |
| UP26 | `@orkestrel/pool`, `@orkestrel/queue`, `@orkestrel/timeout` | the readings `wf-runner-core` owes | open (pending) |
| UP29 | `@orkestrel/queue` | a handler's promise resolves a few microtask hops before the queue releases the live entry id, so a caller that awaits the handler then re-adds the id is refused as a duplicate | landed on `claude/workflow-upstream` at `57c6cbe` and `99ad3ff` on queue (unpublished) |
| UP30 | `@orkestrel/timeout` | a `Timeout` aborts its signal with no reason, so a consumer cannot tell a deadline abort from another abort | landed on `claude/workflow-upstream` at `9cda523` on timeout (unpublished) |
| UP31 | `@orkestrel/budget` | `start()` replaces the signal, so one budget cannot serve two in-flight requests | info |
| UP32 | `@orkestrel/pool` | `destroy` disposes a leased record along with idle ones, so a destroy count cannot show a lease leak | info |
| UP33 | `@orkestrel/database` | a range read compiles its upper bound as `("id" <= ? OR "id" IS NULL)`, so SQLite searches the index from the lower bound to the end of the table | landed on `claude/workflow-upstream` at `bd83857` on database (unpublished) |
| UP35 | `@orkestrel/contract` | a missing required option reads with its key path and no expected shape, so every required mount field shares the gap | landed on `claude/workflow-upstream` at `f6ae755` on contract (unpublished) |
| UP34 | `@orkestrel/queue` | `restore()` swallows the promises of the entries it re-adds, and `stop`, `abort`, `clear`, `destroy`, and a settled entry remove the stored job, so a durable caller must re-enqueue by itself and read the job store once | info |
| UP36 | `@orkestrel/agent` | the trial branch on the agent origin: the distribution gate, the transitive layer law, the duplicate `pool`, and the stale guide and prose lines | open (this campaign, R12 revised) |
| UP37 | `@orkestrel/agent` | the built `agent` declarations carry eight lines of workflow type names, with no export name change | info |
| UP38 | dependents | the published packages with a runtime edge to `workflow` or `agent`, and what each owes after the republish | open |
| UP39 | `@orkestrel/toolbox` | the migration list for the three removed workflow names and the per-run `store` option | deferred (user, 2026-12-12) |
| UP40 | `@orkestrel/database` | the SQLite driver ships a busy timeout of 0, so a second writer process on one file meets unbounded immediate refusals | info |
| UP41 | `@orkestrel/contract` | `resolveOptionFields` costs 15.8 µs per runner construction and 19.9 to 37.9 µs per controller bag | landed on `claude/workflow-upstream` at `68d0199` on contract (unpublished) |
| UP42 | `@orkestrel/agent` | agent-side performance readings: `scanJobTree` per attempt, the `#spawned` copy, and the per-batch construction cost | info |
| UP43 | `@orkestrel/contract` | the `publicDoors` registry in `tests/setup.ts` documents itself as the complete list of public doors but omits `resolveOptions`, `refuseValue`, `optionFaultToError`, `requiredOption`, `pickDefined`, `contain`, and `cloneJSONValueAs`, and no test checks completeness | deferred |
| UP44 | `@orkestrel/contract` | `resolveOptionFields` throws a raw `TypeError` when `Object.prototype.get` or `set` is polluted and a source is supplied | deferred |
| UP45 | `@orkestrel/database` | readings from the `wf-up-d` round: the weak settled-scope leg, the inline SQLite codes, and a `NOT NULL` failure read as `CONFLICT` | info |
| UP46 | `@orkestrel/database` | a `table.add` migration step runs `CREATE TABLE IF NOT EXISTS` and adopts a table that already exists outside the stored schema without `#validateTable`, so a required column can hold `NULL` and the bare bound of UP33 then misses that row | landed on `claude/workflow-upstream` at `3e88427` (unpublished) |
| UP48 | `@orkestrel/database` | two `JSONDriver` instances over one file in one process stage their writes under one temp file name (`${path}.${process.pid}.${flushCount}.tmp`), so concurrent first writes lose one with a `DRIVER` `ENOENT` on `rename` | ruled 2026-12-12 (`wf-decide-open` DR7): no branch fix, because a per-instance temp name turns a reported `DRIVER` failure into a silent lost write, and two driver instances over one file is the configuration the database guide already rules out; this package's guide sentence changes; owner item in scaffold `ROADMAP.md` (`Owner: database`) |
| UP47 | `@orkestrel/guide` | readings from the `wf-document` round: an anchored relative link reads as broken, the example count accepts a name that no fence runs, and `ParityResult.surface` is asserted by no drop-in | info |
| UP50 | `@orkestrel/train` | the integration case "trains, calibrates, writes, loads, binds, and judges …" reads red on this host on the registry build, the pinned build, and the parent commit (`tests/setup.ts` line 350 against `tests/src/core/integration.test.ts` line 254) | open |
| UP51 | `@orkestrel/scaffold` | four `swap.js` behaviors: a tarball as `--source` is refused, the first pin refuses an added transitive dependency, an in-checkout source records that checkout's `HEAD`, and `peerDependencies` stay unpinned so a distribution test reads no pin | open |
| UP49 | `@orkestrel/scaffold` | the 0.0.163 release chain fails on a Linux host that runs as root: `runEntry` resolves npm without the PATH fallback, `readProcessPriority` spawns `powershell.exe` off Windows, `observeSkillsCases` never creates its `sockets` parent, eight `board.test.ts` cases rely on `chmod` denial that root ignores, and three cases exit 127; the `pins` step misses a `Release 0.0.162: ...` subject | open (repair unit `wf-scaffold-release` in progress on `claude/workflow-upstream`) |

**Landed on branch `claude/workflow-upstream` (2026-12-12; unpublished, unpinned in this package until the release visit).** `@orkestrel/contract`: UP2 (`cloneJSONValueAs`), UP35 (the `; expected` suffix), and UP41 (the `resolveOptionFields` speed-up, 70 to 82 percent per call on five loads in one solo window) at `d7c3840`, `f6ae755`, and `68d0199`. `@orkestrel/queue`: UP8 (`QueueContext.attempt`) and UP29 (the id-live contract, documented and pinned) at `57c6cbe` and `99ad3ff`. `@orkestrel/timeout`: UP30 (`TimeoutError` reason) at `9cda523`. `@orkestrel/database`: UP28 (`context.duplicate`) and UP33 (a bare bound on a required column, same rows) at `bd83857`, UP46 (`table.add` validates an existing table) at `3e88427`, and UP9 and UP10 (the JSON one-process rule and the IndexedDB connection claim, each with a case and one guide sentence) at `85013cb`. `@orkestrel/scaffold`: UP13 (the `brief` mirror at 0.0.32) at `806fb19`. Not applied by ruling: UP1, UP4, UP7, UP26, UP40 (by design), UP3, UP14, UP16, UP18, UP19, UP20, UP22 (deferred).

**Carried to the owners' roadmaps (2026-12-12; unpublished branch commits).** `@orkestrel/scaffold` `ROADMAP.md` items 219 to 232 at `c3cf89c` on `claude/workflow-upstream`: UP14 (219), UP16 (220), UP18 (221), UP19 (222), UP20 (223), UP22 (224), the UP49 leftovers (225 the `pins` subject match, 226 the agent-session reporter), UP51 (227), UP45 (228), UP47 (229), UP48 (230), the `BudgetError` shape (231, owner budget), and V1 with V2 (232, owner the user); item 131 names `FlowPacer.yield` and no longer claims a `MessageChannel` backend in the workflow documentation. `@orkestrel/contract` `ROADMAP.md` items 4 (UP43, with an eighth omitted name, `resolveOptionFields`) and 5 (UP44) at `3993e50`. UP49's classes (a) to (e) are fixed on the scaffold branch in `6dc39ad`. UP50 (`train`) has no roadmap item; its owner reads the ledger entry.

## Action list by owner

This list orders every open item by what an owner can do with it, so you can take one block into one session. The fix location names the file or member in the owner package as the entry reads it (a dist line is a reading of the version the entry names, not a source line); the change-here column names the files in this package that follow the fix. Each entry later in this file holds the evidence.

### Blocks the release

| ID | Owner and fix location | Issue | Change here after the fix | Other downstream |
| --- | --- | --- | --- | --- |
| UP13 | `@orkestrel/scaffold`: the vendored `dist/host/guides/brief.md` (release a scaffold that vendors the `@orkestrel/brief` 0.0.32 guide) | `scaffold surface --offline` reads `Task` and `isTask` as collisions with `brief`, so `test:policy` fails and `prepublishOnly` refuses | bump the `@orkestrel/scaffold` development dependency; rerun `tests/policy.test.ts` (the `surface` assertion on `src/core/Task.ts`); `src/core/validators.ts` holds `isTask` | none |

### A fix deletes a workaround in this package

| ID | Owner and fix location | Issue | Change here after the fix | Other downstream |
| --- | --- | --- | --- | --- |
| UP1 | `@orkestrel/contract`: `cloneJSONValue` | a throwing traversal rejects with `ContractError` code `clone` and no `cause`, so a store fault never reaches the caller of `WorkflowManager.open` | assert the exact fault in `tests/src/core/WorkflowManager.test.ts:275`; the wrap sites `src/core/cloners.ts:30,67,103` and `src/core/helpers.ts:1101` keep the clone failure as `cause` | none read |
| UP2 | `@orkestrel/contract`: a guard-taking clone that returns `T` | the four tables stay hand-frozen because `cloneJSONValue` returns `JSONValue` (`TS2322` on a typed table) | rebuild the tables on the reason builders: `src/core/constants.ts` lines 166, 1061, 1410, 1713; compare by deep equality; deferral D11 | none read |
| UP3 | `@orkestrel/contract`: the fault vocabulary | no uniqueness fault for a repeated id | delete the local scan in `src/core/helpers.ts:341-364,421-444` and read the fault at `src/core/factories.ts:97` | none read |
| UP35 | `@orkestrel/contract`: `resolveOptions` and `resolveOptionFields`, the `missing` fault | a missing required option names its key path and no expected shape (`documentation.md` line 59 asks for both) | pass the shape through `buildWorkflowOptionError` in `src/core/helpers.ts` for the constructors of `Workflow`, `Phase`, `Task`, `WorkflowManager`, `WorkflowPersistence`, and `WorkflowRunner` | each package that builds constructor refusals on the same helpers reads the same gap (not read here) |
| UP41 | `@orkestrel/contract`: `resolveOptionFields` (frames `iterateIndices`, `buildChildPath`, `readValue.subject`) | 15.8 µs per `FlowRunner` construction and 19.9 to 37.9 µs per controller bag | none: rerun the construction and B1 and B3 cells against the release | `agent` builds one `FlowRunner` per delegate batch, so every `agent` batch pays it; every contract-resolved constructor in the fleet shares the cost |
| UP4 | `@orkestrel/reason` compiler or the scaffold `orkestrel-matrix` skill (owner unconfirmed) | a matrix `yes` cell compiles to the string `'yes'` | delete the `'yes'` to `true` mapping at `tests/tree.test.ts:783` and the inverse at `tests/tree.test.ts:70-73` | `tests/fixtures/matrices/*.md` |
| UP7 | `@orkestrel/emitter` | no teardown hook, so the `destroy` order between emitters is unobservable | extend the case at `tests/src/core/Workflow.test.ts:415`; `src/core/Workflow.ts` `destroy` | none read |
| UP8 | `@orkestrel/queue` | a queue attempt carries no number, so the runner derives it | delete `generateAttempts` in `src/core/helpers.ts` and `#attempts` in `src/core/FlowRunner.ts` | none read |
| UP29 | `@orkestrel/queue` 0.0.31: `dist/src/core/index.js` lines 794-797, 873-884, 953-958 (the release of the live id) and 447-450 (the duplicate refusal) | a handler's promise resolves about three microtask hops before the queue releases the live entry id, so a caller that adds the same id again is refused | none if the runner keeps settling from the entry promise (`src/core/WorkflowRunner.ts`, the run-queue entry id is the workflow id); until then an `execute` of a held id rejects `CLAIM` with `runAdmission-7`, and the `execute` TSDoc states it | `agent` and any caller that re-adds an id after awaiting its handler |
| UP30 | `@orkestrel/timeout`: `dist/src/core/index.js` line 186 | a deadline aborts the signal with no `reason` | read the reason in place of the origin projection in `src/core/WorkflowRunner.ts` (the `TaskFailure` message for an expired attempt) | every consumer that must tell a deadline from another abort |
| UP28 | `@orkestrel/database`: the `CONFLICT` raised by a root-table `add` | a transaction-scope `CONFLICT` and a duplicate-key `CONFLICT` carry no distinguishing `code` or `context` field on the JSON and SQLite drivers (confirmed 2026-12-12) | map only the duplicate-key `CONFLICT` to `CLAIM` in `src/core/stores/DatabaseWorkflowJournalStore.ts` (`save`) and `src/core/helpers.ts` `buildClaimError` | any caller that maps `CONFLICT` to a lost claim |
| UP33 | `@orkestrel/database` 0.0.35: the SQLite range statement | the upper bound compiles to `("id" <= ? OR "id" IS NULL)`, so the engine can search from the lower bound to the end of the table | `src/core/helpers.ts` `buildEntryQuery`; the rows-read case in `tests/src/core/stores/DatabaseWorkflowJournalStore.test.ts` | every ranged read on SQLite |

### An owner can answer or document, with no change here

| ID | Owner | Issue | Where it bites here |
| --- | --- | --- | --- |
| UP40 | `@orkestrel/database` | the SQLite driver ships a busy timeout of 0, so a second writer process on one file meets unbounded immediate refusals (a `timeout` of 1000 ms read 0 refusals) | `JOURNAL_RETRIES` (K33), the guide caveat, deferral D6 |
| UP27 | `@orkestrel/database` | `-0` reads back as `0`; `open()` refuses overlapping calls as busy; the memory and JSON drivers scan every row on a range read; JSON growth 2.58 on doubling | `tests/src/core/stores/DatabaseWorkflowJournalStore.test.ts`, `.bench.ts`, `tests/src/server/integration.test.ts` |
| UP9 | `@orkestrel/database` | state in the guide that the JSON driver is one process per file and rewrites its document on each write | plan Claims 3 and Exclusions |
| UP10 | `@orkestrel/database` | no measured claim exclusion across IndexedDB tabs | plan § Supported hosts; `wf-indexeddb-instrument` and `wf-verify` read it |
| UP11 | you | the database family `.orkestrel` records are on no reachable branch | plan § Database campaign tenets |
| UP34 | `@orkestrel/queue` | `restore()` swallows entry promises, and `stop`, `abort`, `clear`, `destroy`, and a settled entry remove the stored job | `src/core/WorkflowRunner.ts` (`restore`, `destroy`), `src/core/WorkflowPersistence.ts` |
| UP31 | `@orkestrel/budget` | one budget serves one in-flight request (`start()` re-arms the signal) | the budget registry in `src/core/WorkflowRunner.ts` |
| UP32 | `@orkestrel/pool`: `dist/src/core/index.js` line 339 | `destroy` disposes leased records, so a destroy count cannot show a lease leak | the lease cases in `tests/src/core/WorkflowRunner.test.ts` |
| UP26 | `@orkestrel/pool`, `@orkestrel/queue`, `@orkestrel/timeout` | readings the runner unit owes, and the pool `min` hang that `wf-perf-probe` reads (`guides/pool.md` lines 113 and 114) | `src/core/WorkflowRunner.ts` |
| UP6 | `@orkestrel/interpret` | `Narrator.audit` reports 16 label gaps without a glossary; the workflow entry landed after your acceptance (ruling R16) | `tests/tree.test.ts:1154-1170` |

### scaffold rule and tool items

| ID | Fix location in `@orkestrel/scaffold` | Issue | Where it bites here |
| --- | --- | --- | --- |
| UP14 | `dist/src/server/index.js:1157` (`readFileHex`) | a hard-linked manifest reads as "not readable text" and breaks every `scaffold surface` run | probe trees that hard-link `node_modules` |
| UP16 | the template `vite.config.ts` (a browser setup project) and a rule that names the way to test an absent host global | `policy/no-mocking` bans `vi.stubGlobal` and no rule names the sanctioned form | `tests/setupBrowser.ts`, `tests/src/browser/*Pacer.test.ts`, `tests/src/server/NodePacer.test.ts` |
| UP18 | `.claude/rules/typescript.md` against the `array-simple` lint rule | the rule text says `readonly T[]` and the lint gate refuses it | `src/core/constants.ts:100` |
| UP19 | `architecture.md`, `names.md`, `typescript.md`, `documentation.md`, `writing.md` | seven rule readings the audits could not settle, each with an interim ruling | the faces and every `@example` and doc block |
| UP20 | `policy/no-test-helper` | repeated inline test infrastructure passes the rule | `tests/src/server/NodePacer.test.ts:173-188`, `tests/src/browser/BrowserPacer.test.ts:253-268`, `IdlePacer.test.ts:218-233`, `FramePacer.test.ts:218-233`, `tests/src/core/HostOperation.test.ts:160-180` |
| UP22 | `lane.js` and the package template | an untracked `releases/` folder, progress files under `tmp/runs/`, and one `--solo` window per 1800 s | the Stop hook, every timing unit |
| UP15, UP17, UP21 | `scaffold surface` (names in `tests/setup.ts`), the `orkestrel-matrix` scanner (`owed` on single-outcome rows), `tests.md` (`rejects.toThrow('TEXT')` passes for `undefined`) | readings with no action owed | `tests/setup.ts`, `tests/fixtures/matrices/`, rejection assertions |

### `agent`, the packages that depend on it, and the republish

| ID | Package | Issue | Locations |
| --- | --- | --- | --- |
| UP23, UP36, UP37 | `@orkestrel/agent` (trial branch `claude/agent-on-workflow-reason`) | the migration to the `Flow*` trio, the `scheduler` to `pacer` rename (plan K41, the job field included), the distribution gate on a relative `file:` spec, the three `StudyAgentJudge` call sites for `ollama` ^0.0.53 and `study` ^0.0.39 (`studies/chat/sessions/StudyChatSession.ts`, `studies/memory/sessions/StudyMemorySession.ts`, `tests/studies/chat/integration.test.ts`), the guide mirror `guides/workflow.md`, and the stale workflow versions in the scaffold-owned `.claude/agents/orkestrel.md` lines 105 and 111 | `src/core/agents/types.ts` line 1306, `shapers.ts` line 42, `constants.ts` lines 191 and 259, `AgentFanout.ts` line 107, `helpers.ts` lines 771-773, `tests/setup.ts` lines 1177, 3508-3571, 15586, and `tests/src/core/agents/factories.test.ts` line 932 |
| UP42 | `@orkestrel/agent` | `scanJobTree` per attempt, the `#spawned` copy per parent, and the per-batch runner construction cost (readings, no change owed) | `AgentFanout.ts` line 116 |
| UP38 | `ollama` 0.0.53, `infer` 0.0.11, `study` 0.0.39, `train` 0.0.9 | each re-pins `agent`, re-runs its gates, bumps, and republishes in the order `wave.js --plan` derives at the visit; none needs a source edit, and none imports an eight-line changed `agent` declaration or any `@orkestrel/workflow` name; `ollama` is outside this session's GitHub scope, and `train`'s `infer` range trails the `infer` tip | `package.json` pins of each; the release order comes from `wave.js --plan` only |
| UP39 | `@orkestrel/toolbox` 0.0.44 | deferred by you: five of its 12 imported names are absent (`createWorkflowContract`, `MAX_TIMER_MS`, `WorkflowStoreInterface`, `createInMemoryWorkflowStore`, and the per-run `store` option) | the table in UP39 |

## `@orkestrel/contract`

### UP1: `cloneJSONValue` drops the underlying fault

- **Finding.** When the input traversal throws (a proxy whose `ownKeys` trap throws), `cloneJSONValue` rejects with a `ContractError` of code `clone` and the message "own keys could not be inspected", and the error carries no `cause`. The fault the store or caller raised never reaches the `open` caller of `WorkflowManager`.
- **Evidence.** `wf-fix-entity-tests` item D6b, `@orkestrel/contract` 0.0.30. The 0.0.37 reference asserted `rejects.toBe(fault)`; this package asserts the observable error instead.
- **Trace back here.** `tests/src/core/WorkflowManager.test.ts:275` (the `RESTORE` case) asserts `cause` matches `{ name: 'ContractError', code: 'clone', message: 'cloneJSONValue: own keys could not be inspected' }`. The wrap sites are `src/core/cloners.ts:30,67,103` and `src/core/helpers.ts:1101`; each keeps the clone failure as `cause`.
- **Close by.** Carry the traversal fault as the `ContractError` `cause`.
- **Then change here.** Assert the exact fault in the `WorkflowManager` case and drop the observable-error wording.

### UP2: no guard-taking clone returns `T`

- **Finding.** `cloneJSONValue` returns `JSONValue`, so a table built with the `@orkestrel/reason` builders and passed through `cloneJSONValue` fails the typecheck (`TS2322`), and each typed narrowing needs an `as`, a constants-file statement, or an extra public helper. The four tables stay hand-frozen.
- **Evidence.** `wf-fix-w1b`: `matchesFrozenTree(cloneJSONValue(TABLE))` is `true` for all four tables and the rebuilt tables meet the same rule for all 212 subjects, so the rebuild is sound after a typed clone exists. The closure check recorded a later item: `isLogicalDefinition` from `@orkestrel/reason` might narrow a clone result without a cast (not tried).
- **Fix round reading (`wf-fix-stores`).** `cloneJSONValue` returns null-prototype objects, so an admitted journal entry compares equal under `toEqual` and unequal to a plain literal under `toStrictEqual`; the store tests compare key lists with `toStrictEqual` and entries with `toEqual`.
- **Trace back here.** `src/core/constants.ts`: `TASK_TRANSITIONS` (line 166), `STATUS_DERIVATIONS` (1061), `RUN_ADMISSIONS` (1410), `ATTEMPT_SETTLEMENTS` (1713). `plan.md` § State (`wf-fix-w1b`).
- **Close by.** Ship a guard-taking clone that returns `T` (the `contract` campaign's typed guarded clone).
- **Then change here.** Rebuild the four tables on the reason builders and compare tables by deep equality, because a builder-built definition orders `rules` before `strategy` and `description`.

### UP3: no uniqueness fault

- **Finding.** `@orkestrel/contract` 0.0.30 has no fault for a repeated id, so admission of a definition scans repeated ids itself and carries them under `context.duplicates` beside `context.faults`.
- **Trace back here.** `src/core/helpers.ts:341-364,421-444` (`scanDuplicateIds` and the refusal builder), `src/core/factories.ts:97`.
- **Close by.** Add a uniqueness fault to the contract vocabulary.
- **Then change here.** Delete the local scan and read the fault from `context.faults`.

### UP41: `resolveOptionFields` costs 15.8 to 37.9 µs per constructor bag

- **Finding.** Option resolution through `@orkestrel/contract` `resolveOptionFields` is the one placed cause of the construction gap and the largest per-unit line of the generic runner. Profile reading (`wf-perf-profile`, solo window for the generic cells; screens elsewhere): 15.77 µs per `FlowRunner` construction, 67% of the 23.65 µs gap against 0.0.37 at an empty runner; 19.85 µs (B1) and 37.92 µs (B3) per unit inside `FlowController`. 0.0.37 resolves its controller the same way (`Controller.ts` line 73), so the per-unit cost is shared and the difference prices at about 2.7 µs; the runner constructor cost is the part this package adds.
- **Frames.** The profile report (line 83) names `iterateIndices`, `buildChildPath`, and `readValue.subject` as the frames to speed up.
- **Ruled here (plan K38).** This package keeps `resolveOptionFields` on every constructor bag: `AGENTS.md` § Design laws refuses hand-written defaulting loops, and the hoisted option table measured −0.02 µs (`unresolved`).
- **Close by.** Speed up `resolveOptionFields`; this package reruns the construction and B1 and B3 cells against the release with no source edit (plan § Seam stops, Runner speed).
- **Does not block.** If no `@orkestrel/contract` release lands before this package's release visit, this package ships as it is, because every `meet or beat` target (K39) holds without it.
- **Trace back here.** `tmp/units/wf-perf-profile-report.md` § ranked causes, `tmp/units/wf-perf-decide-report.md` ruling (i), `src/core/FlowRunner.ts` lines 101 to 123, `src/core/FlowController.ts` lines 58 to 74.
- **Status.** `open`.

### UP44: `resolveOptionFields` throws a raw `TypeError` when `Object.prototype.get` or `set` is polluted

- **Finding.** In `/home/user/contract/src/core/helpers.ts`, `resolveOptionFields` builds plain descriptor literals, so a polluted `Object.prototype.get` or `set` turns each descriptor into an accessor pair and a call with a supplied source throws a raw `TypeError`, against the TSDoc claim that prototype pollution has no effect. The cloners avoid it with null-prototype descriptors (`DESCRIPTOR_POLLUTION_ROWS`). Source: the `wf-up41` report, 2026-12-12 (probe run with an unpolluted control).
- **Close by.** One contract unit that builds the descriptors with null prototypes and adds the pollution rows; it also unlocks two measured candidates the speed-up round reverted for behavior (a plain store into the raw-value record, about 577 ns per full bag, and a per-key define onto the snapshot, 428 to 622 ns).
- **Does not block.** The speed-up in `d7c3840` keeps the behavior it found.
- **Trace back here.** `/home/user/contract/src/core/helpers.ts` lines 5130 to 5300, `tmp/units/wf-up41-brief.md`.
- **Status.** `deferred` to the contract campaign.

### UP43: the `publicDoors` registry omits public doors and nothing checks it

- **Finding.** `publicDoors()` at `/home/user/contract/tests/setup.ts` (about line 1817 to 2023) says it is "enumerated from `src/core/index.ts`" and lists "every public door", and the intrinsic-redirect sweep in `tests/src/core/integration.test.ts` (about line 471) drives each row. The rows omit `resolveOptions`, `refuseValue`, `optionFaultToError`, `requiredOption`, `pickDefined`, and `contain`, and the new `cloneJSONValueAs` is absent too. `tests/setup.test.ts` (lines 688 to 704) checks only freshness, frozen rows, unique labels, and refusal kinds; `integration.test.ts` (lines 854 to 866) checks only four named labels. Source: the independent review of `wf-up-c-api`, 2026-12-12.
- **Close by.** One contract unit that compares the registry labels against the barrel's exported functions, adds the missing rows, and adds a test that fails when a function export has no row or a recorded exemption.
- **Does not block.** The `cloneJSONValueAs` door reaches only doors the sweep already drives (`cloneJSONValue`, `preview`, `contain`).
- **Trace back here.** `/home/user/contract/tests/setup.ts`, `/home/user/contract/tests/src/core/integration.test.ts`, `tmp/units/wf-up-c-review-brief.md`.
- **Status.** `deferred` to the contract campaign.

## `@orkestrel/reason` family

### UP4: a matrix `yes` cell compiles to the string `'yes'`

- **Finding.** The matrix compiler turns a `yes` cell into the string `'yes'`, and the parity test maps each one to the native `true`. Owner unconfirmed: the compiler might live in the `reason` campaign or in the scaffold `orkestrel-matrix` skill.
- **Trace back here.** `tests/tree.test.ts:783` (the `'yes'` to `true` mapping), `tests/tree.test.ts:70-73` (the inverse rendering of booleans as `'yes'` and `'no'` for the matrix cells), and `tests/fixtures/matrices/*.md`.
- **Close by.** Compile `yes` and a blank cell to `true` and an absent key, or rule the string form permanent.
- **Then change here.** Delete the mapping in the parity test.

### UP5: a conclusion cannot assert boolean `false` (closed)

- **Finding.** `@orkestrel/reason` 0.0.29 refuses a conclusion that asserts `false` (`index.js:3842`), and `equals false` on a closed key is never met. The `reason` family owner ruled option 1B on 2026-12-11 and keeps the refusal permanently, because `@orkestrel/qualifier` projects `false` for the keys of an unmet rule (`qualifier/src/core/helpers.ts:223-237`).
- **Trace back here.** `.orkestrel/workflow/reason-boolean-conclusions.md` (evidence and ruling); the tables conclude complementary positive flags (`accepted` or `refused`; `admitted` with `stopped` or `dispatched`).
- **Status.** Closed. No upstream change owed. The admission-table flag choice (the complementary `stopped` and `dispatched` pair against one three-state literal) is ruled: the flags stay (plan K30, `wf-decide-all` ruling 3).

## `@orkestrel/interpret`

### UP6: `Narrator.audit` reports 16 label gaps without a glossary

- **Finding.** `Narrator` `describe`, `narrate`, `verify`, and `explain` pass over the four tables. `audit` reports 16 label gaps unless the caller supplies a glossary, and `@orkestrel/interpret` ships none for a reason family package.
- **Trace back here.** `tests/tree.test.ts:1154-1170` (the audit case reads no gap under the workflow glossary and 16 gaps without it). The workflow entry landed in `@orkestrel/interpret` after your acceptance of the design (rulings R3 and R16): its commits `869cbcf`, `41ead79`, `7919d58`, and `c902c70` sit on `claude/workflow-upstream`, unpublished; `ROADMAP.md` item 3 of that package holds the `verify` and read-back follow-up.

## `@orkestrel/emitter`

### UP7: no teardown hook

- **Finding.** `@orkestrel/emitter` exposes no teardown event or hook, so the order in which a `destroy` call tears down the task, phase, and workflow emitters is unobservable. This package pins only that the `destroy` event fires before any emitter tears down and that `destroyed` reads `true` before the stop cascade.
- **Trace back here.** `tests/src/core/Workflow.test.ts:415` (the `destroy` order case); `src/core/Workflow.ts` `destroy`.
- **Close by.** Expose a teardown observation (an event or a returned list) from the emitter.
- **Then change here.** Extend the case to assert the order between emitters.

## `@orkestrel/queue`

### UP8: the queue reports no attempt number

- **Finding.** A queue attempt carries no number, so `FlowRunner` derives `controller.attempt` itself (ruling D2) from a per-unit iterator.
- **Trace back here.** `src/core/FlowRunner.ts` (`#attempts`), `src/core/helpers.ts` `generateAttempts`.
- **Status.** `info`. If `queue` adds an attempt number, delete `generateAttempts` and read the number from the queue.

### UP29: the live entry id outlives the handler's promise

- **Finding.** In `@orkestrel/queue` 0.0.31 the queue holds an entry's id as live until about three microtask hops after the handler's promise resolves (`dist/src/core/index.js` lines 794-797, 873-884, 953-958), and it refuses a duplicate live id (lines 447-450). A caller that resumes when the handler resolves and adds the same id gets a duplicate refusal. The `wf-runner-core` run queue hit it as `await runner.execute(DEFINITION)` twice on one runner (the Opus objective review of the runner, claim 8).
- **Consequence kept here.** A run that settles early while it waits on a capped run queue (a bound fired before the queue reached its entry) keeps its workflow id held until the queue reaches and releases the entry, so an `execute` of that id in the meantime rejects `CLAIM` with `runAdmission-7` and a message that names an in-flight run. The `execute` TSDoc states the limit (reading of the runner closure reviewer, 2026-12-11, from source and not run).
- **Trace back here.** `src/core/WorkflowRunner.ts` (the run-queue entry id is the workflow id); the fix round `wf-fix-runner-src` settles the run from the entry promise to avoid the window.
- **Close by.** The queue releases the live id before it settles the entry promise, or documents the window.
- **Then change here.** None, if the runner keeps settling from the entry promise.
- **Status.** `open`.

## `@orkestrel/timeout`, `@orkestrel/budget`, and `@orkestrel/pool`

### UP30: a deadline abort carries no reason

- **Finding.** In `@orkestrel/timeout` 0.0.x the expiry aborts the signal with no `reason` (`dist/src/core/index.js` line 186), so every attempt deadline reads as the host's generic "This operation was aborted" and a consumer cannot tell a deadline from another abort.
- **Trace back here.** `src/core/WorkflowRunner.ts` (the `TaskFailure` message for an expired attempt; the fix round reads `settlement.origin` instead).
- **Close by.** The timeout aborts with a typed reason that carries the deadline, as `@orkestrel/budget` does with `BudgetError`.
- **Then change here.** Read the reason in place of the origin projection.
- **Adoption 2026-12-12 (`wf-up-adopt`).** On the pinned `@orkestrel/timeout` an expired attempt's `controller.signal.reason` passes `isTimeoutError` with `{ id, ms }`, and the failure already reads origin `timeout` with the message `Attempt 1 of task "wait" passed its 5 ms deadline`. The origin projection (`settlement.origin === 'timeout'` in `src/core/WorkflowRunner.ts`) holds exactly when no handler outcome exists and the attempt's own `TimeoutError` is the first abort of the linked signal, so a reason read matches it on every reachable state and no case can be red on the untouched tree; a broad `isTimeoutError(outcome.error)` read would mislabel a handler that rejects with its own `TimeoutError` (`TaskFailure` has no slot for the typed reason, `types.ts` line 522). The Orchestrator ruled that this package needs no change and keeps the projection.
- **Status.** `closed` for this package: the reason reaches handlers and consumers through the landed `@orkestrel/timeout` change (`9cda523`); no source edit follows here.

### UP31: a budget serves one in-flight request

- **Finding.** `BudgetInterface.start()` re-arms a fresh per-request `signal` (`dist/src/core/index.d.ts` lines 139-148), so two in-flight requests that share one budget leave the earlier one holding a signal the budget never aborts. The runner refuses an `execute` whose budget another in-flight run holds (ruling E3, `types.ts` `WorkflowRunOptions`).
- **Trace back here.** `src/core/WorkflowRunner.ts` (the budget registry and the `valid` axis).
- **Close by.** Document the single-request contract, or expose a per-request handle that aborts every armed signal.
- **Status.** `info`.

### UP32: `Pool.destroy` disposes leased records

- **Finding.** `@orkestrel/pool` `destroy` disposes every record, leased or idle (`dist/src/core/index.js` line 339), so a test that compares the destroyed count with the created count cannot see a leaked lease. The runner tests read the pool's `acquire` and `release` hooks instead.
- **Trace back here.** `tests/src/core/WorkflowRunner.test.ts` (the lease cases).
- **Status.** `info`.

### UP34: `Queue.restore` swallows entry promises and teardown removes stored jobs

- **Finding.** `@orkestrel/queue` `restore()` re-adds each stored entry and swallows its promise, and `stop`, `abort`, `clear`, `destroy`, and a settled entry remove the stored job. The handler receives only the entry id. A durable caller therefore reads `jobs.load()` once, rebuilds each run from its own journal, and enqueues the id itself; `restore()` alone cannot report a recovered run's outcome, and a runner `destroy` empties the job store.
- **Trace back here.** `src/core/WorkflowRunner.ts` (`restore` and `destroy`, after `wf-durable` lands) and `src/core/WorkflowPersistence.ts`.
- **Status.** `info`.

### UP35: a missing required option reads without its expected shape

- **Finding.** In `@orkestrel/contract`, the refusal that `resolveOptions` and `resolveOptionFields` raise for a missing required field reads "new WorkflowRunner: missing required option owner" and names the key path only. `documentation.md` line 59 asks a refusal to name the subject, exact key path, expected shape, valid candidates, and every missing or unexpected item. `buildWorkflowOptionError` keeps only the message, so every required mount field of the entity and runner classes shares the gap.
- **Trace back here.** `src/core/helpers.ts` `buildWorkflowOptionError` and the constructors of `Workflow`, `Phase`, `Task`, `WorkflowManager`, `WorkflowPersistence`, and `WorkflowRunner`.
- **Close by.** Add the guard's expected shape to the `missing` fault in `@orkestrel/contract`, or document that a constructor refusal names the key only.
- **Then change here.** Pass the shape through `buildWorkflowOptionError` into the message.
- **Status.** `open`.

## `@orkestrel/database` and the drivers

### UP9: JSON driver limits

- **Finding.** Two processes on one JSON file both win every key (300 double wins in 300 keys), so the journal claim holds only for one process per file. The driver rewrites its whole document on each write, so a journal on it grows at the document's size.
- **Trace back here.** `plan.md` § Claims 3 and § Exclusions; the journal growth bench in `wf-stores`.
- **Status.** `info` for the `database` owner: state both limits in the database guide.
- **Landed 2026-12-12 (`wf-up-database`, commit `85013cb` on `claude/workflow-upstream` of database, unpublished).** `tests/src/server/drivers/JSONDriver.test.ts` holds the one-process case (two instances over one file both resolve `add` of one key and the file keeps the later row; a control shows one instance refusing the second `add` with `CONFLICT` and `context.duplicate`; a planted shared-memory mutant turns it red), and the database guide § Persistence with the JSON driver states the rule without a figure. UP48 records a further finding from the same unit.
- **Reading 2026-12-12 (`wf-document`).** `guides/database.md` § Persistence with the JSON driver states that the driver decorates the in-memory driver and runs each mutation on its own queue, and states no cross-process rule; the workflow guide states the one-process rule from that decorator reading and cites the section. A sentence that names the rule, with a case that opens two driver instances on one file and reads the double win, closes the gap in the database package.

### UP10: IndexedDB claim exclusion is unmeasured

- **Finding.** The database guide documents no native transaction on the IndexedDB driver, and no reading of `Table.add` exclusion across tabs exists. `plan.md` claims it for in-memory, SQLite, and IndexedDB, with the IndexedDB reading owed at `wf-verify`.
- **Trace back here.** `plan.md` § Supported hosts and § Seam stops (`Journal claim`).
- **Close by.** Measure exclusion across two tabs and state the result in the database guide.
- **Reading 2026-12-12 (`wf-indexeddb-instrument`).** Two connections of one origin in Chromium 158.0.8127.88 never both won one id: 1000 of 1000 contended ids read one `resolved` and one `CLAIM` (cause a `DatabaseError` `CONFLICT` with `context.duplicate === true`), the disjoint-id control read 2000 of 2000 resolved, and the same loop through `table.set` read 1000 double wins, so the instrument can fail the claim. The probe files are git-ignored (`tmp/probes/indexeddb/` in this package), so the readings are not derivable from committed code over committed data and the workflow guide (`guides/workflow.md` § Drivers) states only that `Table.add` refuses a duplicate key with `CONFLICT`.
- **Then change in the database package.** A browser case that opens two connections of one origin and asserts one winner per id belongs in `tests/src/browser/` of `@orkestrel/database`, with one guide sentence that cites it; this package then adds the claim to its guide.
- **Landed 2026-12-12 (`wf-up-database`, commit `85013cb` on `claude/workflow-upstream` of database, unpublished).** `tests/src/browser/drivers/IndexedDBDriver.test.ts` holds the two-connection case (one `add` resolves and the other rejects `CONFLICT` with `context.duplicate` for every contended id; the disjoint-id control resolves every `add`; the same loop through `set` resolves both, and a planted `set` mutant turns it red), and the database guide § Persistence with the IndexedDB driver states the claim without a figure. Separate tabs are not exercised. This package adds the claim to its guide only after the republished database guide reaches the vendored mirror at the release visit.

### UP48: JSON driver instances in one process stage under one temp file name

- **Finding.** `JSONDriver.#serialize` names the staging file `${path}.${process.pid}.${flushCount}.tmp` (`src/server/drivers/JSONDriver.ts` line 760), so two instances over one file in one process both stage their first flush as `database.json.<pid>.1.tmp`. When both write a distinct key at once, one write resolves and the other rejects `DRIVER` with an `ENOENT` cause on `rename`; the sequential control resolves both (`wf-up-database` probe, deleted).
- **Reading.** This strengthens UP9: one instance per file holds inside one process too. The workflow guide already tells a caller to run the JSON driver one process per file and does not claim two instances in one process.
- **Change owed in the database package.** Name the staging file with a per-instance token (or refuse a second open of one path in one process), with a case that writes two distinct keys from two instances at once. This needs a `src/**` change, which this campaign did not make.
- **Status.** Ruled 2026-12-12 (`tmp/units/wf-decide-open-report.md` DR7): no `src/**` change on the database branch; the owner keeps the question of a refusal at open as a design item, and the workflow guide line "JSON file" changes to "Give one JSON file to one driver instance in one process." in `wf-doc-close`.

### UP11: database-family campaign records are unreachable

- **Finding.** The `.orkestrel` records of `database`, `relation`, `sqlite`, and `indexeddb` are on no branch reachable from this session, and the named campaign session shows only `msg` and `html` work in its reachable transcript window. The quality and performance bars for `wf-stores` rest on the probes in `plan.md` § Claims alone.
- **Owner.** You. Supply the records, or confirm the readings in `plan.md` § Database campaign tenets.

### UP12: the journal batch gap (DW1), ruled out

- **Finding.** The ratified `WorkflowJournalStoreInterface` `save` method takes one entry. The `wf-stores` report priced no multi-entry transition, because each `WorkflowEntry` records one externally triggered call at its `path` and a cascade (a workflow `stop`, a failed task that fails its phase) is re-derived by replaying that call through the entities and `Lifecycle`. One transition is therefore one entry.
- **Ruling (Orchestrator, 2026-12-11).** No contract amendment and no `database` batch API is owed. If `wf-durable` finds a transition that needs two entries, it stops and reports, and the Orchestrator then rules a list `save` against a second entry kind.
- **Status.** Closed. The database side is untouched, and the keyed methods already batch by overload if the question returns.

### UP27: driver readings from the store proofs

- **Finding.** Readings on `@orkestrel/database` 0.0.35, each for the `database` owner to confirm or document:
  - SQLite reads `-0` back as `0`.
  - SQLite refuses overlapping `database.open()` calls as busy, so a fixture opens writers one at a time.
  - Without a retry, 60 to 70 percent of cross-process writes per run were busy refusals (a 10-run reading); each refusal reads `DRIVER` with `context.retryable` true.
  - The memory and JSON drivers answer a range read (`load('release', 4)` returning 7 of 49 rows) with one scan of all 49 rows; SQLite reads at most the returned rows plus 1. A rows-read bound for a ranged read therefore holds on SQLite only.
  - A raw `table.add` on the JSON driver grows 2.58 times when the entry count doubles (the whole document rewrites on each write), above the 2.5 bar the plan set for the journal.
  - Fix round readings (`wf-fix-stores`): the SQLite recorder reads rows read equal to rows returned (7 of 7) for a ranged `load`, and `keys()` reads 0 rows, so a key-only `remove` reads 0 row values. SQLite refuses a raw `driver.write` with a mistyped column ("Value cannot be stored in column sequence") where the memory and JSON drivers store it. `bindRowKey` binds the primary column to the storage key, so a raw row written with a different `id` under a key reads back as the key on all three drivers. The bench reads store growth 2.370 against driver growth 2.393 (spread 1.080) on JSON and 2.153 against 2.019 (spread 1.270) on SQLite.
- **Trace back here.** `tests/src/core/stores/DatabaseWorkflowJournalStore.test.ts` (rows-read case), `tests/src/core/stores/DatabaseWorkflowJournalStore.bench.ts`, `tests/src/server/integration.test.ts`, `plan.md` § Database campaign tenets (DW4).
- **Status.** `info`. The journal bench restates its bar against the driver's own growth (the store adds nothing beyond the driver) and the JSON growth stays a stated limit.

### UP33: the compiled upper bound adds an `OR "id" IS NULL` term

- **Finding.** In `@orkestrel/database` 0.0.35 the upper bound of a ranged read compiles to `("id" <= ? OR "id" IS NULL)` (read by `wf-fix-stores` from the SQLite driver's statement), so the engine can search the index from the lower bound to the end of the table. The `StorageRecorder` counts rows returned, not rows the engine scans, so the rows-read bound the store tests assert (7 returned for 7 rows) does not measure this cost; `EXPLAIN QUERY PLAN` through the driver settles the scan.
- **Trace back here.** `src/core/helpers.ts` `buildEntryQuery` (the `from` and `to` bounds), `tests/src/core/stores/DatabaseWorkflowJournalStore.test.ts` (the rows-read case and the `release:1` neighbour fixture).
- **Close by.** Compile the upper bound without the null term when the column is a non-null primary key, or document the cost.
- **Status.** `open`.

### UP28: a transaction-scope `CONFLICT` might read as a lost claim

- **Finding.** The journal store maps a `CONFLICT` from `Table.add` to `WorkflowError('CLAIM')` (plan K12). `guides/database.md` lines 1023 to 1024 and 1117 to 1118 say a root operation on the JSON driver, and a root table during an active transaction, also throw `CONFLICT`. If the error context cannot tell a duplicate key from a lost transaction scope, a lost scope reads as a lost claim and the runner then stops a run another writer does not hold.
- **Evidence.** The `wf-audit-stores-classes` Unknown 1, then the probe in the `Reading` bullet that follows.
- **Trace back here.** `src/core/stores/DatabaseWorkflowJournalStore.ts` (the `CONFLICT` branch of `save`) and `src/core/helpers.ts` `buildClaimError`.
- **Reading 2026-12-12 (`tmp/probes/journal/conflict.ts`, rerun by the Orchestrator as lane `journal-up28`, output in `tmp/runs/journal-up28.jsonl`).** On the JSON driver and on the SQLite driver, a root-table `add` during `database.transaction` raises `CONFLICT` with the message `Database 'database' has an active transaction` and the context `{ name: 'database' }`; through the journal store the same call became `CLAIM` with the message `Journal entry "..." is already stored` and that `CONFLICT` as `cause`, although the transaction fulfilled and the table held only the earlier row. A duplicate-key `add` also raises `CONFLICT`, with the message `Row '...' already exists in table 'entries'` and the context `{ table, key }` on the JSON driver, and with the message `UNIQUE constraint failed: entries.id` and a context holding the `SQLiteError` cause and `code: 'CONSTRAINT'` on the SQLite driver. The `message` text differs between the two causes, but no documented field of `code` or `context` does, so a caller that branches on `code` cannot tell them apart. The hazard is confirmed on both drivers. This package's runner and stores never open a transaction, so the hazard needs a caller that calls the journal store inside its own `database.transaction`; the guide states that (`wf-document`).
- **Close by.** Give the `CONFLICT` context a field that names the cause (duplicate key or transaction scope), or document that the store never opens a transaction on a root table.
- **Then change here.** Map only the duplicate-key `CONFLICT` to `CLAIM`.

### UP40: the SQLite driver ships a busy timeout of 0

- **Finding.** `createSQLiteDriver` in `@orkestrel/database/server` 0.0.35 (over `@orkestrel/sqlite` 0.0.24 and `node:sqlite`) opens a WAL database with a busy timeout of 0, so a second writer process on one file meets `database is locked` on any write that overlaps another writer's commit. `wf-probe-journal` measured it on 2026-12-12 (Linux 6.18, 4 cores, Node 22.23.5; 500 back-to-back journal writes per writer and repeat; readings under `tmp/probes/journal/results/`, written by `measure.ts`):
  - one writer (`w1.json`): 0 refusals over 10,000 writes;
  - two writers (`w2.json`, 20,000 writes): 15,672 writes needed 0 repeats and 4,328 needed 1 to 21; the per-run maxima ranged 10 to 21, so no count bound is safe (`b24-w2.json`: a bound of 24 still exhausted one write);
  - eight writers (`w8.json`, 96,000 writes): the per-run maxima ranged 324 to 558 repeats (`w8-n1000.json` reached 560); with a `setImmediate` yield between repeats (`y8.json`) one write needed 4,610 repeats and took 1,487 ms;
  - every refusal was a `STORAGE` error over a retryable `DRIVER` error with the message `database is locked` that `matchesRetryableRefusal` accepts, and every refused member was `save`;
  - the shipped retry bound of 3 exhausted a write in every two-writer repeat (`b3-w2.json`) and 7 writes in every eight-writer repeat (`b3-w8.json`);
  - with the driver `timeout` of 1000 ms and the bound of 3 (`t1000-b3-w8.json`), eight writers saw 0 refusals over 20,000 writes, and the longest write took 8.19 ms.
- **Consequence here.** A count bound and a yield cannot stop the tail, so this package keeps `JOURNAL_RETRIES` at 3 as a backstop (plan K33) and the guide states that a second process on one SQLite file needs the driver `timeout`. Only 1000 ms was measured; the smallest working timeout and a Windows host are unread, and the guide says the wait blocks the event loop.
- **Open for you.** Whether `@orkestrel/database` documents the timeout as a requirement for multi-process use, defaults it to a nonzero value, or exposes a cross-process write claim (plan D6 holds the conditional-write request). `@orkestrel/database` is your package; nothing here blocks on it.
- **Trace back here.** `tmp/probes/journal/` (`writer.ts`, `measure.ts`, `conflict.ts`, `bounds/`, `results/`), `plan.md` K33 and D6, UP27, UP28.

### UP45: readings from the `wf-up-d` round that the database owner can rule

- **Finding 1.** The settled-scope leg of the `insert-atomic` conformance phase in `/home/user/database/src/core/compilers.ts` refuses a `duplicate` mark on a `CONFLICT` a settled scope raises, but does not require the scope to refuse at all, because `createPlannedDriver` in `tests/setup.ts` keeps its journal storage live after settle; a strict form needs that fixture to invalidate its scope.
- **Finding 2.** The in-memory and IndexedDB drivers declare no `transaction`, so the settled leg runs only on the JSON and SQLite drivers.
- **Finding 3.** The SQLite codes 1555 (primary key) and 2067 (unique) are inline literals in `#guard` (`src/server/drivers/SQLiteDriver.ts`); a named constant belongs in `src/server/constants.ts` and adds a public export.
- **Finding 4.** A raw driver insert that omits a required column reads `CONFLICT` (errcode 1299, `NOT NULL`) with no `duplicate` mark; the owner can rule whether it belongs under `VALIDATION`.
- **Finding 5.** The 2067 mark can label a unique index over a non-key column as a duplicate; the ruling for UP28 sanctions it, because the driver cannot tell a key from a unique index.
- **Status.** `info`; every finding is report-only for this package.

### UP46: `table.add` adopts an existing table without validating it

- **Finding.** The `wf-up-d-review` round read that a `table.add` migration step runs `CREATE TABLE IF NOT EXISTS`, so a table that already exists physically and lies outside the stored schema (reachable through the public `stamp` with a schema that omits the table) is adopted as the projected schema without `#validateTable` (`/home/user/database/src/server/drivers/SQLiteDriver.ts` lines 466 to 491, 489, and 1209 to 1212). A column the schema calls required can then hold `NULL`, and the bare `<` of UP33 misses that row where the earlier text and the core engine returned it. The defect predates `bd83857`; the bare bound widens its effect.
- **Premise correction (UP33).** The pinned `age` case in the compiler tests names a required column, so the unit restated it as the bare form and pins the nullable `meta` column as the kept-term case.
- **Close by.** Run `#validateTable` against the step's schema on `table.add` and refuse a mismatch, with a failing-first driver test.
- **Then change here.** Nothing; this package never calls `stamp`.
- **Reading 2026-12-12 (`wf-up-d` round 3).** On the unfixed source a physical `logs` table with a nullable `value` column holding `NULL` in one row, plus a `table.add` of a schema that declares `value` required, migrated without refusal, and a `below 10` read returned only the row with a value, where the core engine over a scan returned both rows. After the fix `#applyPlan` in `src/server/drivers/SQLiteDriver.ts` runs `#validateTable` on each `table.add` step before its DDL, so a mismatch raises the `DRIVER` error that `open` raises (`context.aspect`) and the plan rolls back; a `table.add` over a missing table and over a matching table still pass. The same round pins the two-sided plan (`SEARCH ... USING INDEX ... (position>? AND position<?)`) on a required indexed column, and the optional column reads a `MULTI-INDEX OR` plan with a second arm that searches for the `NULL` case.
- **Status.** `landed` on branch `claude/workflow-upstream` at `3e88427` (unpublished; the release visit publishes `@orkestrel/database`).

### UP47: readings from the `wf-document` round that the `@orkestrel/guide` owner can rule

- **Finding 1.** The guide checker of `@orkestrel/guide` 0.0.39 resolves a relative link together with its anchor as a file path, so `database.md#contract` reads as a broken link; a guide can link the file and name the section in prose only.
- **Finding 2.** The checker counts a method as exampled when its name appears in any `ts` fence, so a guide can reach full example coverage by naming a method in a fence that does not exercise it; this package's fences run (`tests/guides.test.ts` settles the statuses the lifecycle fence claims) and the count alone does not require that.
- **Finding 3.** The installed 0.0.39 `ParityResult` carries a `surface` field that the 0.0.38 drop-in `tests/guides.test.ts` shape asserts nowhere.
- **Finding 4.** `scaffold surface` against this package reads 0 recorded and 0 closed collisions and 13 signature advisories (for example `WorkflowSnapshotStoreInterface` beside other packages' store interfaces); the advisories are report-only.
- **Owner.** `@orkestrel/guide` is outside this session's repository scope, so every finding stays report-only here.
- **Status.** `info`.

## `@orkestrel/scaffold`

### UP13: the vendored brief guide still lists `Task`

- **Finding.** `@orkestrel/brief` 0.0.32 renamed its `Task` to `Directive` and the live `npx scaffold surface` reads 0 recorded collisions. The installed `@orkestrel/scaffold` 0.0.162 still vendors the older brief guide (`dist/host/guides/brief.md`), so `npx scaffold surface --offline` exits 1 with "Task: brief, workflow" and, since the runner fix round, "isTask: brief, workflow" (the guard `isTask` in `src/core/validators.ts`, plan K1; the live run reads 0 collisions).
- **Trace back here.** `tests/policy.test.ts` (the `surface` assertion on `src/core/Task.ts`, the one known red), `src/core/validators.ts` (`isTask`), `plan.md` § State (2026-12-11 `wf-entities` and brief 0.0.32 lines).
- **Release block.** `prepublishOnly` in this package runs `npm test`, which runs `test:policy`, so this red blocks a publish (`wf-decide-all` ruling 7, plan Release bar); a standing red is no pass (`recovery.md`).
- **Close by.** Release a scaffold that vendors the brief 0.0.32 guide.
- **Then change here.** Bump the `@orkestrel/scaffold` development dependency and rerun the policy test; no `SURFACE_TRANSFERS` entry is needed.

### UP14: `scaffold surface` misreports a hard-linked file

- **Finding.** The surface reader refuses any file whose link count is not 1 (`node_modules/@orkestrel/scaffold/dist/src/server/index.js:1157`, `readFileHex`) and reports "Host manifest is not readable text at node_modules/@orkestrel/scaffold/dist/host/manifest.json". A probe tree built with `cp -al` hard-links that manifest and breaks every `scaffold surface` run in the repository until the tree is deleted. A symlinked `node_modules` fails Vite's physical-package-root check in browser mode, so a browser probe tree needs the hard-link copy, and the two instruments conflict.
- **Evidence.** `wf-faces` (probe tree under `tmp/probes/faces`) and `wf-fix-entity-tests` deviation 1; the tree is deleted and the live reading is 0 collisions.
- **Recurrence.** The hazard blocked the `scaffold surface` reading of three concurrent writers (`wf-fix-entity-tests`, `wf-stores`, and `wf-runner-core`) while another writer's probe tree existed. Until scaffold changes, a probe tree that hard-links `node_modules` must replace the manifest with a real copy (`cp --remove-destination`) and delete the tree after its last mutant.
- **Close by.** Name the link count in the error message, or admit a hard-linked manifest, and state the probe-tree rule for browser mode.

### UP15: `scaffold surface` reads no name from `tests/setup.ts`

- **Finding.** The CLI reads the `src` barrels and the guide only. Names in `tests/setup.ts` (`TestClock`, `LIFECYCLE_FIXTURE`) fall under `inspectPolicySurface` in `tests/setupPolicy.ts`, so a fleet-wide collision of a setup name has no live-registry check.
- **Status.** `info`.

### UP16: no rule names the way to test an absent host global

- **Finding.** `policy/no-mocking` rejects `vi.stubGlobal`. The face tests replace host globals with `Object.defineProperty` wrappers that delegate to the real primitive, remove a primitive to reach the fallback branch, and restore each original in `afterEach`. `tests.md` line 19 admits a scripted boundary stub, but no rule says whether removing a global or restoring an accessor descriptor is the sanctioned form.
- **Trace back here.** `tests/src/browser/BrowserPacer.test.ts`, `IdlePacer.test.ts`, `FramePacer.test.ts`, and `tests/src/server/NodePacer.test.ts`; the audit also found the restore writes a data descriptor over a possible accessor (finding 7 of `wf-audit-faces-tests`).
- **Close by.** Name the admitted pattern and a shared helper in `tests/setupBrowser.ts` form, with a sibling proof.
- **Fix round reading (`wf-fix-faces`).** The shared wrapper is now the `HostGlobals` class in `tests/setupBrowser.ts`, and the restore keeps the own descriptor (the real Chromium `scheduler` is an own accessor, which the old data-property restore replaced). No sibling proof file has a valid home: `vite.config.ts` has no browser setup project, the Node `setup` project excludes `tests/setupBrowser.test.ts`, and `tests/config.test.ts` throws "Missing browser setup project" when that file exists. The proof lives in `tests/setup.test.ts` on fixture globals. Close by adding a browser setup project to the scaffold `vite.config.ts` template, or ruling the placement.

### UP17: the matrix scanner admits `owed` on single-outcome rows only

- **Finding.** The `orkestrel-matrix` scanner accepts the state `owed` only on a row that concludes one outcome, so the three multi-outcome matrices carry `holds`.
- **Trace back here.** `tests/fixtures/matrices/` (the `Reading` legend of each matrix) and `plan.md` § State (`wf-matrix`).
- **Status.** `info`.

### UP18: `readonly T[]` against the lint gate

- **Finding.** `typescript.md` says `readonly T[]` while the lint rule `array-simple` refuses it, so `PRESENCE_SUBJECTS` is `ReadonlyArray<...>` in `src/core/constants.ts:100`.
- **Close by.** Align the rule text and the lint gate.

### UP19: rule readings the faces audits could not settle

The Orchestrator's interim ruling follows each reading, so you can overrule it with the owner.

- **Pure leaf against host read.** `architecture.md` "Centralize any pattern repeated twice" against `names.md` `read*` for a live host read. Interim: centralize the paired host read in one `read*` helper.
- **`abort` against `cancel`.** `names.md` "Never alternate `abort`/`cancel`" against the mirrored host verbs `cancelIdleCallback` and `cancelAnimationFrame`. Interim: the mirrored host names stand and project locals and prose use `clear`.
- **Folder or flat.** `architecture.md` "nest only its class files in a lowercase plural folder" against "Keep co-equal native-object wrapper primitives flat". Interim: the faces stay flat at the environment root.
- **`@example` on constants and types.** `typescript.md` "every public export ... a short `@example`" against the core precedent. Interim: types and constants carry none.
- **Barrel order.** The barrel sample lists `factories.js` before the class lines and no rule fixes the order. Interim: follow the sample.
- **Method doc blocks.** `documentation.md` "a class implementing a differently named interface ... carries its own `## Methods` table and method doc blocks". Interim: the eight face methods carry one-sentence blocks; a class implementing its own `{Class}Interface` does not.
- **Code token and noun.** `writing.md` "Wrap code tokens in backticks followed by a noun" has no mechanical check and the ratified `types.ts` uses the bare-token pattern throughout. Ruled 2026-12-12 (`wf-decide-all` ruling 4, plan K31): apply the letter of the rule, one sweep over `src` in `wf-document`, with a comment-stripped digest equal before and after. `.claude/rules/writing.md` leaves the rule itself to its owner: scaffold's own `src/core/types.ts` follows the purpose reading (70 of 110 token lines match a bare-token pattern, a Grep reading of 2026-12-12).

### UP20: `policy/no-test-helper` passes repeated inline infrastructure

- **Finding.** The rule reads only function-valued module-scope bindings, so a listener-spy block repeated verbatim in four face test files and a wrap-and-restore step repeated in three pass lint while `tests.md` line 79 ("Extract and export reusable fixtures, recorders, waits ... in root setup files") and `architecture.md` "Centralize any pattern repeated twice" bind.
- **Trace back here.** `tests/src/server/NodePacer.test.ts:173-188`, `tests/src/browser/BrowserPacer.test.ts:253-268`, `IdlePacer.test.ts:218-233`, `FramePacer.test.ts:218-233`, and `tests/src/core/HostOperation.test.ts:160-180`.
- **Close by.** Extend the rule or the audit skill to count repeated inline bodies.

### UP21: `rejects.toThrow('TEXT')` passes for an `undefined` rejection

- **Finding.** The assertion passes when the promise rejects with `undefined`, so a defect that loses the error goes unseen. This package asserts rejections with `rejects.toMatchObject`.
- **Status.** `info` for `tests.md` and a possible lint rule.

### UP22: `lane.js` side effects

- **Finding.** `lane.js` heavy-release bookkeeping creates an untracked `releases/` folder in the package root, which trips the Stop hook until it is excluded locally (`.git/info/exclude`). `lane.js` also writes progress files under `tmp/runs/`, outside a unit's probe folder, and permits one `--solo` window per 1800 seconds, which stalled `wf-fix-w2`.
- **Close by.** Ignore `releases/` and `tmp/runs/` in the package template, or write them under the probe folder.

### UP49: the release chain reads red on a Linux host that runs as root

- **Finding.** The `wf-scaffold-release` unit (2026-12-12, node v22.23.5, npm 11.21.3, root) read `test:src:core` 18 of 742, `test:setup` 3 of 552, `test:tree` 1 of 23, and `test:skills` 12 of 1690 red in sources unchanged from `806fb19`; earlier releases ran their proofs on Windows. Classes: (a) `tests/setupServer.ts` `runEntry` (about line 4745) lacks the PATH fallback that `resolveNpmEntry` (about line 830) has, so 16 `compilers.test.ts` guide-entry cases and one `setupServer.test.ts` case fail with "The npm CLI module is unavailable"; (b) `readProcessPriority` (about line 6868) spawns `powershell.exe` with no platform gate; (c) `observeSkillsCases` (about line 10840) never creates `<scratch>/sockets`, so a Unix socket `listen` fails with `EACCES`; (d) eight `board.test.ts` cases rely on `chmod` denial, which root ignores; (e) one `mutate.test.ts` case and two `receipt.test.ts` cases exit 127.
- **Two more readings, report-only.** The `pins` step looks for the exact subject `Release 0.0.162` and misses `Release 0.0.162: ...`. When `AI_AGENT` or `CLAUDECODE` is set, Vitest selects its `minimal` reporter and `@orkestrel/test` `createProgressPlugin` replaces only the `default` one, so the `compilers.test.ts` case "lists a generated distribution project without creating a staging directory" fails on `806fb19` too (the owner of `@orkestrel/test` rules it).
- **Rule tension.** `orkestrel-harden` § Isolate fresh clones and packed consumers places a release-chain clone outside the checkout `tmp/`; the `.agents/orchestration.md` permission floor allows scratch only under the checkout `tmp/`. Ruled 2026-12-12: the hardening rule governs the clone (it names the operation and its reason); the scaffold owner can state the exception in the floor.
- **Status.** Repairs (a) to (e) are assigned to the same unit on `claude/workflow-upstream`; this entry records the landed commits at the release visit.

## `@orkestrel/agent`

### UP23: migration census and the alias question

- **Finding.** `@orkestrel/agent` follows in its own campaign (ruling R12) and this package ships no alias. The census against 0.0.37 (3867 source tests, 207 policy tests, 686 config tests, 8 tree tests, and 212 guide tests passed in a scratch copy):
  - `agent` imports only interfaces and factories and never subclasses `Runner`, `Controller`, or `Scheduler`.
  - It calls `yield({ signal })` only and keys its `#spawned` guard by `controller.id`, so `id` stays stable across attempts (the `FlowController` contract holds this).
  - Rename `createNodeScheduler` to `createNodePacer` and `createBrowserScheduler` to the `BrowserPacer` factory.
  - `tests/src/core/agents/factories.test.ts:932` asserts a `QueueError` message on the runner path and reads a `WorkflowError` after K16.
  - Its tests implement the scheduler interface directly (`tests/setup.ts` 1177, 3508-3571, 15586).
  - Event orders to keep: fan-out `start, unit, unit, settle, settle, finish`; spawn adds `spawn` after the parent `unit`; a handler failure emits `fail` then `abort` with the verbatim rejection; a retry emits `unit` again with the same id. This package renamed `unit` to `launch` and `settle` to `complete`.
- **Open for the agent campaign.** Whether `AgentRunnerInterface extends FlowRunnerInterface` with no added member counts as an alias under `AGENTS.md` "zero aliases"; whether to add `AgentPacer`; the absent `AgentController` class.
- **Open for you.** The `Flow` prefix and the absent `AgentController` class stay overrulable.
- **Ruled 2026-12-12 (`wf-decide-all` ruling 2, plan K35).** An `Agent*` declaration that adds no member or behavior is an alias and is refused, so `AgentRunnerInterface extends FlowRunnerInterface` with an empty body is out; the migration writes an `Agent*` name only with its first added member or behavior, and plan D13 holds a controller factory seam for the case that a member appears. The Orchestrator owns the migration in this campaign (R12 revised).
- **Trace back here.** `plan.md` K10, K16, K21, K35 and § State (`wf-baseline`, the Flow-rename lines).

### UP36: agent trial branch readings

- **Finding.** The branch `claude/agent-on-workflow-reason` on `orkestrel/agent` (commit `1895560`, from `main` at release 0.0.58) runs agent on a packed build of this package (0.0.1) through `"@orkestrel/workflow": "file:vendor/orkestrel-workflow-0.0.1.tgz"`, with the mechanical rename and no alias or wrapper (ruling R12). Against the baseline clone on 0.0.37, the agent gates read the same: 3867 source, 207 policy (1 skipped), 686 config (16 skipped), 358 setup, 212 guide, and 8 tree tests pass; `npm run check`, `format:check`, `lint:check`, and `build` exit 0. Rename census (sites): `createRunner` to `createFlowRunner` (38), `SchedulerInterface` to `FlowPacerInterface` (26), `createScheduler` to `createFlowPacer` (10), `RunnerInterface` to `FlowRunnerInterface` (7), `ControllerInterface` to `FlowControllerInterface` (6), `SchedulerOptions` to `FlowPacerOptions` (3), `createNodeScheduler` to `createNodePacer` (2), and `RunnerOptions` to `FlowRunnerOptions` (1). One agent test changed outcome: `tests/src/core/agents/factories.test.ts` "bounds each unit with the runner's per-attempt timeout and cancels its agent" now reads a `SCHEDULE` `WorkflowError` whose `cause` is the `QueueError` (K16).
- **Open for the agent campaign.**
  - `npm run test:distribution` fails in the trial (the baseline passes 13): the packed agent archive cannot install its nested relative `file:vendor/...` dependency (`ENOENT`). `release.md` requires an absolute `file:` spec, which `swap.js --pin` writes and keeps uncommitted, so `wf-agent-migrate` takes the reading through the pin and the gate needs no registry publication (`wf-decide-all` ruling 7); the registry range replaces the pin only at release.
  - Withdrawn (2026-12-12, user): the reading that `@orkestrel/reason` entering agent through this package breaks the layer law. The `AGENT_FORBIDDEN_DEPENDENCIES` entry means agent takes no direct dependency on reason; this package was never a reason dependent, agent uses it for the runner, and a transitive copy is fine. The trial leaves the list and its tests alone.
  - Closed in the trial branch (commit `cf3f8cf`, `wf-agent-trial-fix`): `@orkestrel/pool` installed three times (root 0.0.26 from the dev dependency `@orkestrel/probe` 0.0.36, and 0.0.27 under `@orkestrel/workflow` and `@orkestrel/worker`); `@orkestrel/probe` 0.0.37 depends on `pool ^0.0.27`, and `npm ls @orkestrel/pool` now reads one copy. Probe 0.0.37 differs from 0.0.36 only by its version string and its transitive tree (declarations and core code are byte-identical), so the paired bench differs from the baseline clone in the probe version as well as the workflow build. Other duplicates remain and need no change here: `@orkestrel/scaffold` 0.0.162 (the latest release) holds `contract` ^0.0.29, `emitter` ^0.0.21, `console`, `markdown`, `process`, and `html` at older ranges, and `@orkestrel/ollama` 0.0.52 and `@orkestrel/study` 0.0.38 pin `agent` ^0.0.57. Bumping `ollama` to ^0.0.53 and `study` to ^0.0.39 clears the ollama and study duplicates but changes the `StudyAgentJudge` constructor from `(judge, latch)` to `(judge, options)` and breaks three agent call sites (`studies/chat/sessions/StudyChatSession.ts`, `studies/memory/sessions/StudyMemorySession.ts`, `tests/studies/chat/integration.test.ts`), so it belongs to the agent campaign.
  - The stale names in `guides/agent.md` (7 names on 6 lines), `guides/README.md` (2 names), and five `src` comments are replaced in commit `cf3f8cf`. Two stale places remain and wait for the guide: the `guides/workflow.md` mirror of the 0.0.37 guide, and the workflow versions in `.claude/agents/orkestrel.md` (lines 105 and 111), which is scaffold-owned.
  - Mirror parity (read from the agent's code, no swap probe run): no test compares `guides/workflow.md` byte for byte. `tests/policy.test.ts:959` requires every top-level `guides/<name>.md` other than the package's own guide and the README to be a row of the `## Package catalog` in `.claude/agents/orkestrel.md`; a catalog mirror skips the prose sweep; the guide gate compares only `## Surface` sections. The replacement must keep the file name `guides/workflow.md` and the catalog row. This package ships only `dist/src` and `README.md` and holds no `guides/workflow.md` yet, so `wf-document` must write that guide in this repository (the mirror then refreshes by one file copy), and `guides/README.md` lines 114 to 119 in the agent already name `FlowPacerInterface` and `FlowRunner` ahead of the 0.0.37 mirror text.
  - The agent's own names (`scheduler` options, `RecordedSchedulerInterface`, `createFailingScheduler`) stay as they are; renaming them (UP37) and writing `AgentPacer`, `AgentRunner`, or `AgentController` belong to the `agent` migration in this campaign and follow plan K35.
- **Trace back here.** `plan.md` § State (`wf-agent-trial`), `tmp/units/wf-agent-trial-brief.md`, and the measured series in the State line that follows it.

### UP37: the built agent declarations carry this package's type names

- **Finding.** A comparison on 2026-12-12 of the built `dist/src/core/index.d.ts` of the baseline clone (agent 0.0.58 on workflow 0.0.37) and the trial clone (commit `cf3f8cf`) shows the same 648 export names and 8 declaration lines that differ, each a workflow type name: `AgentFanout.execute` and its twin take `FlowControllerInterface` in place of `ControllerInterface`; `AgentOptions.scheduler`, the registry member `scheduler(name)` (two interfaces), and the `schedulers` record carry `FlowPacerInterface` in place of `SchedulerInterface`; `createAgentRunner` returns `FlowRunnerInterface` in place of `RunnerInterface`. The option and member names `scheduler` and `schedulers` stay.
- **Consequence.** A consumer that names none of those eight members compiles unchanged, and every consumer that installs the republished `agent` also resolves the `FlowPacerInterface`, `FlowControllerInterface`, and `FlowRunnerInterface` types from `@orkestrel/workflow`, which `agent` already lists as a dependency.
- **Ruled 2026-12-12 (plan K41, on the `wf-perf-decide` report), open for you until `wf-agent-migrate` starts.** The `agent` options and members `scheduler`, `schedulers`, and `scheduler(name)` rename to `pacer` in this republish, with the serialized job field. The rename ships in the same release as the workflow names or not at all, because it breaks any caller that sets the option; no published dependent reads the member (UP38). Reach of the rename in the trial clone: the job field (`src/core/agents/types.ts` line 1306), its shape (`shapers.ts` line 42), the key catalogs (`constants.ts` lines 191 and 259), the refusal texts (`AgentFanout.ts` line 107, `helpers.ts` lines 771 to 773), and the test names `RecordedSchedulerInterface` and `createFailingScheduler`. A stored job that carries `scheduler` is refused after the rename, and the agent guide states it; whether any stored job exists is a fact you hold.
- **Trace back here.** `tmp/census/exports.ts` (the export comparison), `tmp/agent-baseline` and `tmp/agent-trial` (the builds), `upstream.md` UP36.

### UP42: agent-side performance readings

- **Finding.** `wf-perf-decide` read three agent-side items and ruled none into `wf-agent-migrate`, because a speed change there would confound its acceptance of agent gates equal to the baseline: A1, `scanJobTree` runs per attempt (the agent's own ledger already defers it, per the consumers inventory); A2, `AgentFanout.ts` line 116 copies the `#spawned` set per parent, and no reading prices it; the construction cost is 21.90 µs per batch at 1 unit against a tool execution per unit, because a `FlowRunner` is one-shot (`FlowRunner.ts` lines 160 to 165) and `agent` builds one per delegate batch. A3 (double validation in `AgentFanout.execute` and `AgentRegistry.build`) is dropped: each is a public door that admits its own input.
- **Correction recorded.** `AgentFanout` registers no runner listener (`AgentFanout.ts` lines 92 to 120 read `controller.input`, `.id`, `.spawn`, and `.signal` only).
- **Close by.** The `agent` campaign decides whether A1 or A2 earn a reading.
- **Trace back here.** `tmp/units/wf-perf-decide-report.md` § Agent side, `tmp/units/wf-perf-inv-consumers-report.md`.
- **Status.** `info`.

### UP38: published dependents of `workflow` and `agent`

- **Finding.** The registry manifests of the 59 packages in the `wave.js --plan` layer list (read 2026-12-12) show these runtime edges to `@orkestrel/workflow` or `@orkestrel/agent`; the list comes from the same layer plan, and the registry search CLI returned no names to cross-check it.

  | Package | Tip | Edge | Names read from `agent` | Owes after the republish |
  | --- | --- | --- | --- | --- |
  | `@orkestrel/agent` | 0.0.58 | `workflow` ^0.0.37 | n/a | the migration (R12 revised), a bump, and a republish |
  | `@orkestrel/ollama` | 0.0.53 | `agent` ^0.0.58 | judge and provider names | re-pin, gates, bump, republish |
  | `@orkestrel/infer` | 0.0.11 | `agent` ^0.0.58 | judge, provider, message, and think-splitter names | re-pin, gates, bump, republish |
  | `@orkestrel/study` | 0.0.39 | peer `agent` ^0.0.58, runtime `ollama` ^0.0.53 | request-measure and ledger names | re-pin (takes the republished `ollama`), gates, bump, republish |
  | `@orkestrel/train` | 0.0.9 | `agent` ^0.0.58, `infer` ^0.0.10, `worker` ^0.0.33 | judgment and conversation names | re-pin, gates, bump, republish; its `infer` range trails the 0.0.11 tip |
  | `@orkestrel/toolbox` | 0.0.44 | `agent` ^0.0.58, `workflow` ^0.0.37 | agent registry and caller names | deferred (UP39) |

- **Reading.** `ollama`, `infer`, `study`, and `train` import none of the eight changed `agent` declaration lines (UP37) and import no name from `@orkestrel/workflow`, so none needs a source edit for the republish. Each still obeys `release.md` § What a bump obliges: a `0.0.x` caret pins one exact release, so each re-pins `agent`, re-runs its gates, bumps, and republishes in layer order, and a dependent left on `agent` ^0.0.58 beside the republished `agent` installs two copies. `@orkestrel/brief` 0.0.32 holds no edge, and `supervisor` and `taverna` return 404 on the registry, so no registry release depends on them.
- **Reach of the local checkouts.** This session reaches `infer`, `study`, and `train` (GitHub scope) and can prove their gates against pinned tarballs in a fresh worktree under `tmp/`; `ollama` and `toolbox` are outside that scope, so only a tarball reading backs them, and their owner runs the re-pin.
- **Layer reading.** `wave.js --plan` on 2026-12-12 places `workflow` at layer 4, `agent` at 5, `infer`, `ollama`, and `toolbox` at 6, and `study` and `train` at 7. This package keeps layer 4 only if `@orkestrel/worker` leaves its `dependencies` (plan K34): an unused `worker` dependency at layer 4 would lift this package, `agent`, and every dependent one layer. The release visit rederives the order; this entry fixes none.
- **Version.** The registry tip of this package is 0.0.37 and the trial manifest holds 0.0.1, so the release version must exceed 0.0.37; the next `0.0.x` patch is 0.0.38, and `agent` follows at 0.0.59. The release visit sets both.
- **Open for you.** Whether `ollama` (outside this session's scope) takes its re-pin from you in a separate session, and whether the `agent` call-site fixes for `ollama` ^0.0.53 and `study` ^0.0.39 ship in the same `agent` release (the plan assumes yes: `wf-agent-migrate`).
- **Proof 2026-12-12 (`wf-propagate`, readings in `tmp/propagate/readings.md`, lane journals `base-*`, `pin-*`, `propagate-summary`).** Each of `infer` 0.0.12 (`18676da`), `study` 0.0.39 (`6ae3564`), and `train` 0.0.9 (`2eef5c5`) ran in a fresh detached worktree twice: once on the registry build and once with the six recorded tarballs (`agent` `ad5f94b`, `workflow` `7890cd9`, `contract`, `timeout`, `database`, `queue`) pinned through `swap.js --pin` with the overrides `agent`, `workflow`, `queue`, `database`, `contract` (and `timeout` for `train`). The type check, format check, lint, core test project, guide test, build, and `scaffold surface` read the same on both sides for every package: `infer` 2531 passed, `study` 334 passed, `train` 616 passed with 1 failed on both sides. No TypeScript file in any dependent imports `@orkestrel/workflow`, and a control probe (`AgentOptions['scheduler']`) passes on the base and fails on the pin with TS2339, so the pinned type check reads the renamed declaration. Each exports-map entry of the three built dependents exports the same names on both sides (426 runtime names on the installed `agent`). One copy of each pinned package resolves in every pinned worktree. The distribution test fails at install for `infer` and `train` on the pins (the pinned `agent` asks for `@orkestrel/workflow` `^0.0.38`, which the registry lacks until the release visit); `study` passes on both sides only because it installs the registry `agent`. A packed archive of each pinned build installed in a scratch consumer with the six tarballs as overrides exits 0, with equal export names. The three dependents need no source edit. Each still owes re-pin, gates, bump, and republish; `infer`, `study`, and `train` also refresh their `guides/agent.md` mirror (`study`'s is older), and the `ollama` and `study` development ranges on `agent` nest a second `agent` copy until each republishes.
- **Trace back here.** `tmp/census/` (the registry readings, `imports.ts`, and `exports.ts`), `tmp/propagate/readings.md`, `plan.md` K34 and § Sequence (`wf-agent-migrate`, `wf-propagate`).

### UP50: the `train` integration case reads red on the registry build

- **Finding.** In `@orkestrel/train` 0.0.9, the case "trains, calibrates, writes, loads, binds, and judges with a head on the tiny hybrid base at a delta depth and an attention depth" fails on this container host with the same assertion on the registry build, on the pinned build, and on the parent commit `e945755` (`base-train-parent-integration`): `tests/src/core/integration.test.ts` line 254 compares the digest of the written head file with the `file` digest at `tests/setup.ts` line 350 (last changed in `c0cdb84`), and reads `00a02e165c7f…` where the fixture expects `c1fce7cdd494…`. The feature and weight digests (lines 252 and 253) pass.
- **Location.** `tests/setup.ts` line 350 and `tests/src/core/integration.test.ts` line 254 in `@orkestrel/train`. The red case blocks that package's `prepublishOnly` on this host whatever the pins.
- **Reading.** The cause is unread: whether a different host or commit produced `c1fce7cd…`, or the written head file differs by host arithmetic, is settled by running the case on the host and commit that recorded it. This package's pins and the `infer` `^0.0.12` adoption do not cause it.
- **Owner action.** Run the case on your own machine at the `train` visit; repair the fixture or the source when it reads red there.
- **Status.** open (the `train` owner).

### UP51: `swap.js` readings from the dependents proof

- **Finding.** Four behaviors of `swap.js` and the generated distribution test surfaced while pinning `infer`, `study`, and `train` (`wf-propagate`, journals `pin-*-swap*`, `pin-*-status-final`):
  1. `--pin` refuses a tarball path as `--source` (exit 64, "No package name and version in …tgz"), so a pin from recorded tarballs needs an extracted directory.
  2. The scope check refuses the first pin whenever the pinned build adds a transitive dependency to the install (here `@orkestrel/reason`, added by the rebuilt workflow); a second `--pin` over the changed state exits 0.
  3. A source directory inside another git checkout records that checkout's `HEAD` as its source commit, so `--status` later reads `moved` for every pin when that checkout advances (6 drifts, exit 3, each `moved` only).
  4. `--pin` rewrites `dependencies` and `devDependencies` and never `peerDependencies`, and the generated distribution consumer carries no overrides, so a distribution test cannot read a pin.
- **Reading.** `lane.js` refuses the brief's `--cap 900` under `--role opus` (the unit cap is 300 s) and defaults its role to `orchestrator` when none is set; the charter says to stop at `T1` while a brief can assign `T2` to `T4` readings.
- **Owner action.** Rule each behavior, or document each as designed; scaffold `ROADMAP.md` item 227 carries the four (`c3cf89c` on `claude/workflow-upstream`).
- **Status.** open (`@orkestrel/scaffold`).

## `@orkestrel/brief` and consumers

### UP24: `Task` renamed to `Directive` (closed)

- **Finding.** You published `@orkestrel/brief` 0.0.32, which renames its `Task` to `Directive`; `@orkestrel/workflow` owns `Task` (ruling R13). The live registry reads 0 collisions. The offline residue is UP13.

### UP25: end consumers

- **Finding.** `@orkestrel/toolbox`, `supervisor`, `taverna`, and `@orkestrel/brief` are end consumers that follow the packages (rulings R10, R11, R13); they bound no lower-level name. Each needs the renames before it bumps this package: `Scheduler` to `Pacer` and the `Flow*` trio for anything that read the 0.0.37 generic runner.
- **Census 2026-12-12.** Only `@orkestrel/toolbox` among them is a published package with an edge to `workflow` (UP38); `@orkestrel/brief` 0.0.32 holds none; `supervisor` and `taverna` return 404 on the registry. The user deferred `toolbox` the same day (UP39).

### UP39: `toolbox` migration list (deferred)

- **Finding.** `@orkestrel/toolbox` 0.0.44 imports 12 names from `@orkestrel/workflow` (a tarball reading on 2026-12-12; the user deferred this package, so nothing here blocks a release). Five of them are absent from this package's declarations:

  | 0.0.37 name | Replacement in this package | Note |
  | --- | --- | --- |
  | `createWorkflowContract()` | `workflowDefinitionContract` | a constant of type `ContractInterface<WorkflowDefinition>`, not a factory; `is`, `audit`, and `schema` stay |
  | `MAX_TIMER_MS` | `MAX_TIMEOUT_MS` from `@orkestrel/timeout` | both equal 0x7fffffff |
  | `WorkflowStoreInterface` | `WorkflowStorage` (journal, snapshots, and jobs) | a different shape, not a rename |
  | `createInMemoryWorkflowStore` | `createInMemoryWorkflowStorage` | returns that `WorkflowStorage` |
  | the per-run `store` option of `execute` | `storage` injected into `createWorkflowRunner` | storage belongs to the runner, so a toolbox tool that checkpoints per run builds a runner per storage |

- **Kept.** `createWorkflowRunner`, `WorkflowRunnerInterface`, `WorkflowDefinition`, `WorkflowFault`, `WorkflowFunction`, `WorkflowRegistry`, `WorkflowResult`, `LifecycleStatus`, `PhaseDefinition`, and `TaskDefinition` keep their names; the declared shapes of `WorkflowFault`, `WorkflowResult`, and `LifecycleStatus` are equal, and `WorkflowFunction` gains a resource type parameter that defaults to `undefined`. `isWorkflowLineage` is a function `toolbox` defines itself and imports nothing from here.
- **Not read.** The members of `WorkflowRunOptions` beyond `store`, and the behavior of a `toolbox` tool run against this package; the owner checks both.
- **Status.** Deferred by you on 2026-12-12; no release of this package waits on it.

## Readings the running units owe

### UP26: `pool`, `queue`, and `timeout`

- **Pending from `wf-runner-core`.** The error classes `@orkestrel/pool` acquire and release can reject with and the `WorkflowError` code each maps to; whether queue `pause` parks a phase without parking attempts already in flight; the exact queue `restore` and `drain` semantics the run queue needs; how the task silence window arms and clears its timer against the injected clock. Append each upstream defect the report names.
- **Reading from `wf-perf-probe` (2026-12-12, run).** `@orkestrel/pool` with `min: 1` creates no record for a queued acquire, so a lease parks forever until the caller starts the pool (`guides/pool.md` lines 113 and 114 say so): a `WorkflowRunner` built with `pool: { create, min: 1, restarts: 0 }` hung on a one-task workflow in 10 of 10 runs, with 0 creates and 0 handler calls. The fix is in this package (`wf-fix-pool`: await `pool.start()` once before the first lease). Separately, `{ create, min: 0, restarts: 0 }` is refused at construction with `SCHEDULE` and the message "pool input is invalid"; the refusal is documented pool behavior and needs no pool change: `/home/user/pool/guides/pool.md` lines 107 to 109 require `min` to be a positive safe integer and refuse a `restarts` bound without `min` (`tmp/probes/perf/probe/results/r1/pool-zero.json`). Status: closed for `@orkestrel/pool` (2026-12-12).
- **Source readings from `wf-perf-decide`, marked `unverified` (read from source, not run).** The queue `saveAttempt` await and the pool `#state` descriptor reads; neither rules a row.
- **Pending from the faces audit.** `src/core/factories.ts` `createHostDelay` has no test that proves it clears its timer on abort (`tests/src/core/factories.test.ts:325-343`). This one belongs to this package, and the fix round carries it.

## Release cascade

The release order comes from `wave.js --plan` at the visit and never from this file (`release.md` § What a bump obliges). The open items that precede this package are `@orkestrel/scaffold` (UP13 blocks `prepublishOnly`; the rule items follow) and the `@orkestrel/contract` and `@orkestrel/emitter` entries, each of which holds a recorded workaround and blocks nothing by itself. After this package, `@orkestrel/agent` and the dependents of UP38 follow in the layers the plan derives. This branch is a trial (ruling R8): `main` stays at 0.0.37 until you rule the package stable and production ready, and each upload needs your word and credentials.
