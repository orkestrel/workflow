# Task Lifecycle

How does a live leaf `Task` advance across its declared lifecycle statuses and handle retryable starts?

## Reading

Every row matches when `from`, `event`, and any non-blank `retryable` guard match the live leaf state. Accepted events advance or retain `to`; refused events throw a `TRANSITION` `WorkflowError` and leave `to` unchanged at `from`.

## Axes

| column    | part      | from                                                      |
| --------- | --------- | --------------------------------------------------------- |
| from      | condition | `LIFECYCLE_STATUSES`                                      |
| event     | condition | `TASK_LIFECYCLE_EVENTS`                                   |
| retryable | condition | Live retry budget availability (`attempts < retries + 1`) |
| to        | outcome   | Resulting `Task.status`                                   |
| decision  | outcome   | Transition admission (`accepted` or `refused`)            |

## Transitions

| id                | from      | event    | retryable | to        | decision | why                                                                                    | state | today |
| ----------------- | --------- | -------- | --------- | --------- | -------- | -------------------------------------------------------------------------------------- | ----- | ----- |
| task-lifecycle-1  | pending   | start    |           | running   | accepted | Starting a `pending` leaf begins its first attempt in `running`.                       | holds |       |
| task-lifecycle-2  | pending   | complete |           | pending   | refused  | Completing a `pending` leaf before it is running is refused.                           | holds |       |
| task-lifecycle-3  | pending   | fail     |           | pending   | refused  | Failing a `pending` leaf before it is running is refused.                              | holds |       |
| task-lifecycle-4  | pending   | skip     |           | skipped   | accepted | Skipping a `pending` leaf settles it in `skipped` without a result.                    | holds |       |
| task-lifecycle-5  | pending   | stop     |           | stopped   | accepted | Stopping a `pending` leaf settles it in `stopped` without a result.                    | holds |       |
| task-lifecycle-6  | running   | start    | yes       | running   | accepted | Retrying a `running` leaf within its retry budget starts a fresh attempt in `running`. | holds |       |
| task-lifecycle-7  | running   | start    | no        | running   | refused  | Exhausting retries refuses another start while keeping the leaf `running`.             | holds |       |
| task-lifecycle-8  | running   | complete |           | completed | accepted | Completing a `running` leaf settles it in `completed` and records its result.          | holds |       |
| task-lifecycle-9  | running   | fail     |           | failed    | accepted | Failing a `running` leaf settles it in `failed` and records its normalized fault.      | holds |       |
| task-lifecycle-10 | running   | skip     |           | skipped   | accepted | Skipping a `running` leaf cancels its attempt and settles in `skipped`.                | holds |       |
| task-lifecycle-11 | running   | stop     |           | stopped   | accepted | Stopping a `running` leaf cancels its attempt and settles in `stopped`.                | holds |       |
| task-lifecycle-12 | completed | start    |           | completed | refused  | A `completed` leaf is terminal and refuses start.                                      | holds |       |
| task-lifecycle-13 | completed | complete |           | completed | refused  | A `completed` leaf is terminal and refuses complete.                                   | holds |       |
| task-lifecycle-14 | completed | fail     |           | completed | refused  | A `completed` leaf is terminal and refuses fail.                                       | holds |       |
| task-lifecycle-15 | completed | skip     |           | completed | refused  | A `completed` leaf is terminal and refuses skip.                                       | holds |       |
| task-lifecycle-16 | completed | stop     |           | completed | refused  | A `completed` leaf is terminal and refuses stop.                                       | holds |       |
| task-lifecycle-17 | failed    | start    |           | failed    | refused  | A `failed` leaf is terminal and refuses start.                                         | holds |       |
| task-lifecycle-18 | failed    | complete |           | failed    | refused  | A `failed` leaf is terminal and refuses complete.                                      | holds |       |
| task-lifecycle-19 | failed    | fail     |           | failed    | refused  | A `failed` leaf is terminal and refuses fail.                                          | holds |       |
| task-lifecycle-20 | failed    | skip     |           | failed    | refused  | A `failed` leaf is terminal and refuses skip.                                          | holds |       |
| task-lifecycle-21 | failed    | stop     |           | failed    | refused  | A `failed` leaf is terminal and refuses stop.                                          | holds |       |
| task-lifecycle-22 | skipped   | start    |           | skipped   | refused  | A `skipped` leaf is terminal and refuses start.                                        | holds |       |
| task-lifecycle-23 | skipped   | complete |           | skipped   | refused  | A `skipped` leaf is terminal and refuses complete.                                     | holds |       |
| task-lifecycle-24 | skipped   | fail     |           | skipped   | refused  | A `skipped` leaf is terminal and refuses fail.                                         | holds |       |
| task-lifecycle-25 | skipped   | skip     |           | skipped   | refused  | A `skipped` leaf is terminal and refuses skip.                                         | holds |       |
| task-lifecycle-26 | skipped   | stop     |           | skipped   | refused  | A `skipped` leaf is terminal and refuses stop.                                         | holds |       |
| task-lifecycle-27 | stopped   | start    |           | stopped   | refused  | A `stopped` leaf is terminal and refuses start.                                        | holds |       |
| task-lifecycle-28 | stopped   | complete |           | stopped   | refused  | A `stopped` leaf is terminal and refuses complete.                                     | holds |       |
| task-lifecycle-29 | stopped   | fail     |           | stopped   | refused  | A `stopped` leaf is terminal and refuses fail.                                         | holds |       |
| task-lifecycle-30 | stopped   | skip     |           | stopped   | refused  | A `stopped` leaf is terminal and refuses skip.                                         | holds |       |
| task-lifecycle-31 | stopped   | stop     |           | stopped   | refused  | A `stopped` leaf is terminal and refuses stop.                                         | holds |       |
