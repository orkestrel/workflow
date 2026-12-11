# Attempt settlement

Which `LifecycleEvent` does a task take when one attempt ends, and which `TaskFailureOrigin` does a `fail` record?

## Reading

Every row matches when each non-blank `aborted`, `expired`, `rejected`, and `retryable` cell matches the settlement subject. Precedence is abort, then expiry, then rejection. An explicit `skip` or `stop` of a task reaches the lifecycle before any settlement and is no row here; the attempt it aborts settles with `aborted` yes. The rows are exclusive and total over the product of the `aborted`, `expired`, `rejected`, and `retryable` axes.

- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered.
- `out` rows are retired.

## Axes

| column    | part      | from                                                                                                        |
| --------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| aborted   | condition | A run bound, a task `stop` or `skip`, or a sibling failure under `bail` aborted the attempt (`yes` or `no`) |
| expired   | condition | The attempt deadline passed (`yes` or `no`)                                                                 |
| rejected  | condition | The handler threw or rejected (`yes` or `no`)                                                               |
| retryable | condition | Live retry budget availability (`attempts < retries + 1`; `yes` or `no`)                                    |
| event     | outcome   | Next `LifecycleEvent` of the task (`LIFECYCLE_EVENTS`)                                                      |
| origin    | outcome   | `TaskFailureOrigin` a `fail` records, blank unless `event` is `fail`                                        |

## Rules

| id                  | aborted | expired | rejected | retryable | event    | origin  | why                                                                                                                                                          | state | today |
| ------------------- | ------- | ------- | -------- | --------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ----- |
| attemptSettlement-1 | yes     |         |          |           | stop     |         | An attempt with the `aborted` flag yes takes the `stop` event.                                                                                               | holds |       |
| attemptSettlement-2 | no      | yes     |          | yes       | start    |         | An attempt with the `aborted` flag no, the `expired` flag yes, and the `retryable` flag yes takes the `start` event.                                         | holds |       |
| attemptSettlement-3 | no      | yes     |          | no        | fail     | timeout | An attempt with the `aborted` flag no, the `expired` flag yes, and the `retryable` flag no takes the `fail` event with the `timeout` origin.                 | holds |       |
| attemptSettlement-4 | no      | no      | yes      | yes       | start    |         | An attempt with the `aborted` and `expired` flags no, the `rejected` flag yes, and the `retryable` flag yes takes the `start` event.                         | holds |       |
| attemptSettlement-5 | no      | no      | yes      | no        | fail     | handler | An attempt with the `aborted` and `expired` flags no, the `rejected` flag yes, and the `retryable` flag no takes the `fail` event with the `handler` origin. | holds |       |
| attemptSettlement-6 | no      | no      | no       |           | complete |         | An attempt with the `aborted`, `expired`, and `rejected` flags all no takes the `complete` event.                                                            | holds |       |
