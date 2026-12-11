# Status derivation

Which status does a phase or a workflow derive from its presence flags?

## Reading

Every row matches when the `level` cell and each non-blank flag cell match the presence subject, and each row concludes the `status` outcome. A flag says whether at least one child holds that state, never how many do. Phase rows read the `started`, `open`, `failed`, `stopped`, and `completed` flags; workflow rows read the `halted`, `started`, `open`, `stopped`, and `completed` flags. The rows of one level are exclusive and total over the product of that level's flags.

- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered.
- `out` rows are retired.

## Axes

| column    | part      | from                                                                                                        |
| --------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| level     | condition | Subject level (`phase` or `workflow`)                                                                       |
| halted    | condition | A phase `failed` under `bail: true` (workflow level; `yes` or `no`)                                         |
| started   | condition | A child left `pending` (`yes` or `no`)                                                                      |
| open      | condition | A child is `pending` or `running` (`yes` or `no`)                                                           |
| failed    | condition | A task is `failed` (phase level; `yes` or `no`)                                                             |
| stopped   | condition | A child is `stopped` (`yes` or `no`)                                                                        |
| completed | condition | A child is `completed`; at workflow level, a phase `failed` under `bail: false` also counts (`yes` or `no`) |
| status    | outcome   | `DerivationResult.status` in `LIFECYCLE_STATUSES`                                                           |

## Rules

| id                  | level    | halted | started | open | failed | stopped | completed | status    | why                                                                                                                                             | state         | today |
| ------------------- | -------- | ------ | ------- | ---- | ------ | ------- | --------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| statusDerivation-1  | phase    |        | no      |      |        |         |           | pending   | A phase with the `started` flag no derives the `pending` status.                                                                                | owed wf-logic |       |
| statusDerivation-2  | phase    |        | yes     | yes  |        |         |           | running   | A phase with the `started` and `open` flags yes derives the `running` status.                                                                   | owed wf-logic |       |
| statusDerivation-3  | phase    |        | yes     | no   | yes    |         |           | failed    | A phase with the `started` flag yes, the `open` flag no, and the `failed` flag yes derives the `failed` status.                                 | owed wf-logic |       |
| statusDerivation-4  | phase    |        | yes     | no   | no     | yes     |           | stopped   | A phase with the `started` flag yes, the `open` and `failed` flags no, and the `stopped` flag yes derives the `stopped` status.                 | owed wf-logic |       |
| statusDerivation-5  | phase    |        | yes     | no   | no     | no      | yes       | completed | A phase with the `started` flag yes, the `open`, `failed`, and `stopped` flags no, and the `completed` flag yes derives the `completed` status. | owed wf-logic |       |
| statusDerivation-6  | phase    |        | yes     | no   | no     | no      | no        | skipped   | A phase with the `started` flag yes and the `open`, `failed`, `stopped`, and `completed` flags no derives the `skipped` status.                 | owed wf-logic |       |
| statusDerivation-7  | workflow | yes    |         |      |        |         |           | failed    | A workflow with the `halted` flag yes derives the `failed` status.                                                                              | owed wf-logic |       |
| statusDerivation-8  | workflow | no     | no      |      |        |         |           | pending   | A workflow with the `halted` and `started` flags no derives the `pending` status.                                                               | owed wf-logic |       |
| statusDerivation-9  | workflow | no     | yes     | yes  |        |         |           | running   | A workflow with the `halted` flag no and the `started` and `open` flags yes derives the `running` status.                                       | owed wf-logic |       |
| statusDerivation-10 | workflow | no     | yes     | no   |        | yes     |           | stopped   | A workflow with the `halted` and `open` flags no and the `started` and `stopped` flags yes derives the `stopped` status.                        | owed wf-logic |       |
| statusDerivation-11 | workflow | no     | yes     | no   |        | no      | yes       | completed | A workflow with the `halted`, `open`, and `stopped` flags no and the `started` and `completed` flags yes derives the `completed` status.        | owed wf-logic |       |
| statusDerivation-12 | workflow | no     | yes     | no   |        | no      | no        | skipped   | A workflow with the `halted`, `open`, `stopped`, and `completed` flags no and the `started` flag yes derives the `skipped` status.              | owed wf-logic |       |
