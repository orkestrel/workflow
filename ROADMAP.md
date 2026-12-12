Each item is a chunk that reaches green before the next. An item keeps its number for life: a closed
item leaves this file and its number is never reused, so a commit message citing an item by number
stays true.

- **1.** When a package whose manifest excludes `@orkestrel/queue` imports the logic module at run time, extract the four tables and the `Lifecycle` class into their own package.
- **2.** When a third package imports the `FlowRunner`, `FlowController`, or `FlowPacer` class, transfer the trio to a lower package through a declared keeper per `.claude/rules/names.md` § Fleet name ownership.
- **3.** When a consumer definition needs a task skipped by a condition over earlier results, design authored guard expressions on tasks and phases.
- **4.** When a consumer runs a second process on one store whose driver reports `DRIVER` refusals past the `JOURNAL_RETRIES` bound, or reports a refused journal write read as stored under one `owner` token, request a conditional write from `@orkestrel/database` and add an optional per-write member to the `WorkflowEntry` type under Checkpoint A.
- **5.** When a consumer loads runs with their entries through `@orkestrel/relation` in shipped code, design a read model over the `WORKFLOW_TABLES` tables.
- **6.** When a measured run shows a task behavior blocking the event loop past a declared bar, design thread-hosted task behaviors on `@orkestrel/worker`.
- **7.** When a second application duplicates a listener that writes workflow events into `@orkestrel/memory` episodes, rule whether the bridge becomes shared code.
- **8.** On the user's reopening of cold-import cost, or when a consumer of the `Flow` trio reads a cold import over its bar and assigns the gap to `@orkestrel/reason` modules the trio does not import, split the kind files so one load path imports no `@orkestrel/reason` module (measured 2026-12-12 at `7890cd9`: 18.33 ms over 0.0.37). After that path lands, rebuild the four tables through the `cloneJSONValueAs` function and keep the rebuild only if the cold-import reading stays inside its bar. Owner: the user.
- **9.** When an `@orkestrel/agent` change names a member that an `Agent*` controller interface adds and a handler reads, add a controller factory option to the `FlowRunnerOptions` type under Checkpoint A.
- **10.** When a `restore` growth reading exceeds 2.5 as the task count doubles, or a consumer reports a slow `restore` call, make the replay fold linear (read 2026-12-12: 1.906 for twice the runs).
- **11.** When a consumer account must name a faulted task in a workflow whose phases share a task id, add a `phase` member to the `WorkflowFault` type under Checkpoint A.
- **12.** When `@orkestrel/contract` publishes a uniqueness fault, delete the `scanDuplicateIds` function and read the fault from the `context.faults` field.
- **13.** When `scaffold audit` still asks for a proof of the `tests/setupBrowser.ts` file, add a `tests/setupBrowser.test.ts` file that exercises each `HostGlobals` method (`wrap` of a function and of a member, `stub`, `remove`, and `restore` of an accessor and of an absent member), and wire the `setup:browser` project that `.claude/rules/tests.md` lines 64 and 113 place it in.
