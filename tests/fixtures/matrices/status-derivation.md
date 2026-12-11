# Status Derivation

Which status does a phase or a workflow hold when its children hold a given set of presence flags?

## Reading

Every row matches when `level` and each non-blank flag match the presence subject, and each row concludes `status`. A flag says whether at least one child holds that state, never how many do. Phase rows read `started`, `open`, `failed`, `stopped`, and `completed`; workflow rows read `halted`, `started`, `open`, `stopped`, and `completed`. The rows of one level are exclusive and total over the product of that level's flags.

## Axes

| column    | part      | from                                                                            |
| --------- | --------- | ------------------------------------------------------------------------------- |
| level     | condition | Subject level (`phase` or `workflow`)                                           |
| halted    | condition | A phase `failed` under `bail: true` (workflow level; `yes` or `no`)             |
| started   | condition | A child left `pending` (`yes` or `no`)                                          |
| open      | condition | A child is not terminal in `LIFECYCLE_STATUSES` (`yes` or `no`)                 |
| failed    | condition | A task is `failed` (phase level; `yes` or `no`)                                 |
| stopped   | condition | A child is `stopped` (`yes` or `no`)                                            |
| completed | condition | A child is `completed`, or a phase `failed` under `bail: false` (`yes` or `no`) |
| status    | outcome   | Derived `Phase.status` or `Workflow.status` in `LIFECYCLE_STATUSES`             |

## Rules

| id                   | level    | halted | started | open | failed | stopped | completed | status    | why                                                                                                           | state | today |
| -------------------- | -------- | ------ | ------- | ---- | ------ | ------- | --------- | --------- | ------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| status-derivation-1  | phase    |        | no      |      |        |         |           | pending   | A phase with `started` no derives `pending`.                                                                  | holds |       |
| status-derivation-2  | phase    |        | yes     | yes  |        |         |           | running   | A phase with `started` yes and `open` yes derives `running`.                                                  | holds |       |
| status-derivation-3  | phase    |        | yes     | no   | yes    |         |           | failed    | A phase with `started` yes, `open` no, and `failed` yes derives `failed`.                                     | holds |       |
| status-derivation-4  | phase    |        | yes     | no   | no     | yes     |           | stopped   | A phase with `started` yes, `open` no, `failed` no, and `stopped` yes derives `stopped`.                      | holds |       |
| status-derivation-5  | phase    |        | yes     | no   | no     | no      | yes       | completed | A phase with `started` yes, `open` no, `failed` no, `stopped` no, and `completed` yes derives `completed`.    | holds |       |
| status-derivation-6  | phase    |        | yes     | no   | no     | no      | no        | skipped   | A phase with `started` yes, `open` no, and `failed`, `stopped`, and `completed` no derives `skipped`.         | holds |       |
| status-derivation-7  | workflow | yes    |         |      |        |         |           | failed    | A workflow with `halted` yes derives `failed`.                                                                | holds |       |
| status-derivation-8  | workflow | no     | no      |      |        |         |           | pending   | A workflow with `halted` no and `started` no derives `pending`.                                               | holds |       |
| status-derivation-9  | workflow | no     | yes     | yes  |        |         |           | running   | A workflow with `halted` no, `started` yes, and `open` yes derives `running`.                                 | holds |       |
| status-derivation-10 | workflow | no     | yes     | no   |        | yes     |           | stopped   | A workflow with `halted` no, `started` yes, `open` no, and `stopped` yes derives `stopped`.                   | holds |       |
| status-derivation-11 | workflow | no     | yes     | no   |        | no      | yes       | completed | A workflow with `halted` no, `started` yes, `open` no, `stopped` no, and `completed` yes derives `completed`. | holds |       |
| status-derivation-12 | workflow | no     | yes     | no   |        | no      | no        | skipped   | A workflow with `halted` no, `started` yes, `open` no, and `stopped` and `completed` no derives `skipped`.    | holds |       |
