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
| accepted  | outcome   | `TransitionResult.accepted` (`yes` means true and `no` means false)           |

## Transitions

| id               | from      | event    | retryable | to        | accepted | why                                                                                               | state | today |
| ---------------- | --------- | -------- | --------- | --------- | -------- | ------------------------------------------------------------------------------------------------- | ----- | ----- |
| taskLifecycle-1  | pending   | start    |           | running   | yes      | Starting a `pending` leaf begins its first attempt in the `running` status.                       | holds |       |
| taskLifecycle-2  | pending   | complete |           | pending   | no       | A `pending` leaf refuses the `complete` event because it is not `running`.                        | holds |       |
| taskLifecycle-3  | pending   | fail     |           | pending   | no       | A `pending` leaf refuses the `fail` event because it is not `running`.                            | holds |       |
| taskLifecycle-4  | pending   | skip     |           | skipped   | yes      | Skipping a `pending` leaf settles it in the `skipped` status without a result.                    | holds |       |
| taskLifecycle-5  | pending   | stop     |           | stopped   | yes      | Stopping a `pending` leaf settles it in the `stopped` status without a result.                    | holds |       |
| taskLifecycle-6  | running   | start    | yes       | running   | yes      | Retrying a `running` leaf within its retry budget starts a fresh attempt in the `running` status. | holds |       |
| taskLifecycle-7  | running   | start    | no        | running   | no       | Exhausting retries refuses another `start` event while keeping the leaf `running`.                | holds |       |
| taskLifecycle-8  | running   | complete |           | completed | yes      | Completing a `running` leaf settles it in the `completed` status and records its result.          | holds |       |
| taskLifecycle-9  | running   | fail     |           | failed    | yes      | Failing a `running` leaf settles it in the `failed` status and records its normalized fault.      | holds |       |
| taskLifecycle-10 | running   | skip     |           | skipped   | yes      | Skipping a `running` leaf aborts its attempt and settles in the `skipped` status.                 | holds |       |
| taskLifecycle-11 | running   | stop     |           | stopped   | yes      | Stopping a `running` leaf aborts its attempt and settles in the `stopped` status.                 | holds |       |
| taskLifecycle-12 | completed | start    |           | completed | no       | A `completed` leaf is terminal and refuses the `start` event.                                     | holds |       |
| taskLifecycle-13 | completed | complete |           | completed | no       | A `completed` leaf is terminal and refuses the `complete` event.                                  | holds |       |
| taskLifecycle-14 | completed | fail     |           | completed | no       | A `completed` leaf is terminal and refuses the `fail` event.                                      | holds |       |
| taskLifecycle-15 | completed | skip     |           | completed | no       | A `completed` leaf is terminal and refuses the `skip` event.                                      | holds |       |
| taskLifecycle-16 | completed | stop     |           | completed | no       | A `completed` leaf is terminal and refuses the `stop` event.                                      | holds |       |
| taskLifecycle-17 | failed    | start    |           | failed    | no       | A `failed` leaf is terminal and refuses the `start` event.                                        | holds |       |
| taskLifecycle-18 | failed    | complete |           | failed    | no       | A `failed` leaf is terminal and refuses the `complete` event.                                     | holds |       |
| taskLifecycle-19 | failed    | fail     |           | failed    | no       | A `failed` leaf is terminal and refuses the `fail` event.                                         | holds |       |
| taskLifecycle-20 | failed    | skip     |           | failed    | no       | A `failed` leaf is terminal and refuses the `skip` event.                                         | holds |       |
| taskLifecycle-21 | failed    | stop     |           | failed    | no       | A `failed` leaf is terminal and refuses the `stop` event.                                         | holds |       |
| taskLifecycle-22 | skipped   | start    |           | skipped   | no       | A `skipped` leaf is terminal and refuses the `start` event.                                       | holds |       |
| taskLifecycle-23 | skipped   | complete |           | skipped   | no       | A `skipped` leaf is terminal and refuses the `complete` event.                                    | holds |       |
| taskLifecycle-24 | skipped   | fail     |           | skipped   | no       | A `skipped` leaf is terminal and refuses the `fail` event.                                        | holds |       |
| taskLifecycle-25 | skipped   | skip     |           | skipped   | no       | A `skipped` leaf is terminal and refuses the `skip` event.                                        | holds |       |
| taskLifecycle-26 | skipped   | stop     |           | skipped   | no       | A `skipped` leaf is terminal and refuses the `stop` event.                                        | holds |       |
| taskLifecycle-27 | stopped   | start    |           | stopped   | no       | A `stopped` leaf is terminal and refuses the `start` event.                                       | holds |       |
| taskLifecycle-28 | stopped   | complete |           | stopped   | no       | A `stopped` leaf is terminal and refuses the `complete` event.                                    | holds |       |
| taskLifecycle-29 | stopped   | fail     |           | stopped   | no       | A `stopped` leaf is terminal and refuses the `fail` event.                                        | holds |       |
| taskLifecycle-30 | stopped   | skip     |           | stopped   | no       | A `stopped` leaf is terminal and refuses the `skip` event.                                        | holds |       |
| taskLifecycle-31 | stopped   | stop     |           | stopped   | no       | A `stopped` leaf is terminal and refuses the `stop` event.                                        | holds |       |
