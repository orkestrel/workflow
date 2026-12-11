# Attempt Settlement

Which `LifecycleEvent` does a task take when one attempt ends, and which `TaskFailureOrigin` does a `fail` record?

## Reading

Every row matches when each non-blank `aborted`, `expired`, `rejected`, and `retryable` cell matches the settlement subject. Precedence is abort, then expiry, then rejection. An explicit `skip` or `stop` of a task reaches the lifecycle before any settlement and is no row here. The rows are exclusive and total over the product of the four axes.

## Axes

| column    | part      | from                                                                                             |
| --------- | --------- | ------------------------------------------------------------------------------------------------ |
| aborted   | condition | A run bound, a task `stop` or `skip`, or a sibling failure cancelled the attempt (`yes` or `no`) |
| expired   | condition | The attempt deadline passed (`yes` or `no`)                                                      |
| rejected  | condition | The handler threw or rejected (`yes` or `no`)                                                    |
| retryable | condition | Live retry budget availability (`attempts < retries + 1`; `yes` or `no`)                         |
| event     | outcome   | Next `LifecycleEvent` of the task (`LIFECYCLE_EVENTS`)                                           |
| origin    | outcome   | `TaskFailureOrigin` a `fail` records, blank unless `event` is `fail`                             |

## Rules

| id                   | aborted | expired | rejected | retryable | event    | origin  | why                                                                                                                | state | today |
| -------------------- | ------- | ------- | -------- | --------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------ | ----- | ----- |
| attempt-settlement-1 | yes     |         |          |           | stop     |         | An attempt with `aborted` yes takes `stop`.                                                                        | holds |       |
| attempt-settlement-2 | no      | yes     |          | yes       | start    |         | An attempt with `aborted` no, `expired` yes, and `retryable` yes takes `start`.                                    | holds |       |
| attempt-settlement-3 | no      | yes     |          | no        | fail     | timeout | An attempt with `aborted` no, `expired` yes, and `retryable` no takes `fail` with origin `timeout`.                | holds |       |
| attempt-settlement-4 | no      | no      | yes      | yes       | start    |         | An attempt with `aborted` no, `expired` no, `rejected` yes, and `retryable` yes takes `start`.                     | holds |       |
| attempt-settlement-5 | no      | no      | yes      | no        | fail     | handler | An attempt with `aborted` no, `expired` no, `rejected` yes, and `retryable` no takes `fail` with origin `handler`. | holds |       |
| attempt-settlement-6 | no      | no      | no       |           | complete |         | An attempt with `aborted`, `expired`, and `rejected` all no takes `complete`.                                      | holds |       |
