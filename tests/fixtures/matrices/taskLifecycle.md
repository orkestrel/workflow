# Task lifecycle

How does a live leaf task advance across its declared lifecycle statuses and handle retryable starts?

## Reading

Every row matches when the `from` cell, the `event` cell, and any non-blank `retryable` guard match the live leaf state. Accepted events advance or retain the `to` outcome; refused events throw a `TRANSITION` `WorkflowError` and leave the `to` outcome unchanged at the `from` value.

- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered.
- `out` rows are retired.

## Axes

| column    | part      | from                                                                          |
| --------- | --------- | ----------------------------------------------------------------------------- |
| from      | condition | `LIFECYCLE_STATUSES`                                                          |
| event     | condition | `LIFECYCLE_EVENTS`                                                            |
| retryable | condition | Live retry budget availability (`attempts < retries + 1`)                     |
| to        | outcome   | `TransitionResult.to`                                                         |
| decision  | outcome   | `TransitionResult.accepted` (`accepted` means true and `refused` means false) |

## Transitions

| id               | from      | event    | retryable | to        | decision | why                                                                                               | state | today |
| ---------------- | --------- | -------- | --------- | --------- | -------- | ------------------------------------------------------------------------------------------------- | ----- | ----- |
| taskLifecycle-1  | pending   | start    |           | running   | accepted | Starting a `pending` leaf begins its first attempt in the `running` status.                       | holds |       |
| taskLifecycle-2  | pending   | complete |           | pending   | refused  | A `pending` leaf refuses the `complete` event because it is not `running`.                        | holds |       |
| taskLifecycle-3  | pending   | fail     |           | pending   | refused  | A `pending` leaf refuses the `fail` event because it is not `running`.                            | holds |       |
| taskLifecycle-4  | pending   | skip     |           | skipped   | accepted | Skipping a `pending` leaf settles it in the `skipped` status without a result.                    | holds |       |
| taskLifecycle-5  | pending   | stop     |           | stopped   | accepted | Stopping a `pending` leaf settles it in the `stopped` status without a result.                    | holds |       |
| taskLifecycle-6  | running   | start    | yes       | running   | accepted | Retrying a `running` leaf within its retry budget starts a fresh attempt in the `running` status. | holds |       |
| taskLifecycle-7  | running   | start    | no        | running   | refused  | Exhausting retries refuses another `start` event while keeping the leaf `running`.                | holds |       |
| taskLifecycle-8  | running   | complete |           | completed | accepted | Completing a `running` leaf settles it in the `completed` status and records its result.          | holds |       |
| taskLifecycle-9  | running   | fail     |           | failed    | accepted | Failing a `running` leaf settles it in the `failed` status and records its normalized fault.      | holds |       |
| taskLifecycle-10 | running   | skip     |           | skipped   | accepted | Skipping a `running` leaf aborts its attempt and settles in the `skipped` status.                 | holds |       |
| taskLifecycle-11 | running   | stop     |           | stopped   | accepted | Stopping a `running` leaf aborts its attempt and settles in the `stopped` status.                 | holds |       |
| taskLifecycle-12 | completed | start    |           | completed | refused  | A `completed` leaf is terminal and refuses the `start` event.                                     | holds |       |
| taskLifecycle-13 | completed | complete |           | completed | refused  | A `completed` leaf is terminal and refuses the `complete` event.                                  | holds |       |
| taskLifecycle-14 | completed | fail     |           | completed | refused  | A `completed` leaf is terminal and refuses the `fail` event.                                      | holds |       |
| taskLifecycle-15 | completed | skip     |           | completed | refused  | A `completed` leaf is terminal and refuses the `skip` event.                                      | holds |       |
| taskLifecycle-16 | completed | stop     |           | completed | refused  | A `completed` leaf is terminal and refuses the `stop` event.                                      | holds |       |
| taskLifecycle-17 | failed    | start    |           | failed    | refused  | A `failed` leaf is terminal and refuses the `start` event.                                        | holds |       |
| taskLifecycle-18 | failed    | complete |           | failed    | refused  | A `failed` leaf is terminal and refuses the `complete` event.                                     | holds |       |
| taskLifecycle-19 | failed    | fail     |           | failed    | refused  | A `failed` leaf is terminal and refuses the `fail` event.                                         | holds |       |
| taskLifecycle-20 | failed    | skip     |           | failed    | refused  | A `failed` leaf is terminal and refuses the `skip` event.                                         | holds |       |
| taskLifecycle-21 | failed    | stop     |           | failed    | refused  | A `failed` leaf is terminal and refuses the `stop` event.                                         | holds |       |
| taskLifecycle-22 | skipped   | start    |           | skipped   | refused  | A `skipped` leaf is terminal and refuses the `start` event.                                       | holds |       |
| taskLifecycle-23 | skipped   | complete |           | skipped   | refused  | A `skipped` leaf is terminal and refuses the `complete` event.                                    | holds |       |
| taskLifecycle-24 | skipped   | fail     |           | skipped   | refused  | A `skipped` leaf is terminal and refuses the `fail` event.                                        | holds |       |
| taskLifecycle-25 | skipped   | skip     |           | skipped   | refused  | A `skipped` leaf is terminal and refuses the `skip` event.                                        | holds |       |
| taskLifecycle-26 | skipped   | stop     |           | skipped   | refused  | A `skipped` leaf is terminal and refuses the `stop` event.                                        | holds |       |
| taskLifecycle-27 | stopped   | start    |           | stopped   | refused  | A `stopped` leaf is terminal and refuses the `start` event.                                       | holds |       |
| taskLifecycle-28 | stopped   | complete |           | stopped   | refused  | A `stopped` leaf is terminal and refuses the `complete` event.                                    | holds |       |
| taskLifecycle-29 | stopped   | fail     |           | stopped   | refused  | A `stopped` leaf is terminal and refuses the `fail` event.                                        | holds |       |
| taskLifecycle-30 | stopped   | skip     |           | stopped   | refused  | A `stopped` leaf is terminal and refuses the `skip` event.                                        | holds |       |
| taskLifecycle-31 | stopped   | stop     |           | stopped   | refused  | A `stopped` leaf is terminal and refuses the `stop` event.                                        | holds |       |
