# Run admission

Does a run enter, does it stop before its first dispatch, and which `WorkflowErrorCode` does a refusal carry?

## Reading

Every row matches when the `tree` cell and each non-blank `valid`, `claim`, and `aborted` cell match the admission subject. A refused run concludes `admitted` no, `stopped` no, and the `code` it rejects with; an admitted run concludes `admitted` yes, leaves `code` blank, and concludes `stopped` yes when it settles `stopped` before any dispatch. The rows are exclusive and total over the product of the `tree`, `valid`, `claim`, and `aborted` axes.

- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered.
- `out` rows are retired.

## Axes

| column   | part      | from                                                                                            |
| -------- | --------- | ----------------------------------------------------------------------------------------------- |
| tree     | condition | `RunReadiness` of the tree (`ready`, `empty`, `unresolved`, `running`, `terminal`, `destroyed`) |
| valid    | condition | Run `timeout` and every bound of a node that can still run are in range (`yes` or `no`)         |
| claim    | condition | `RunClaim` of the opening journal claim (`claimed`, `lost`, `unknown`)                          |
| aborted  | condition | A run bound fired before dispatch (`yes` or `no`)                                               |
| admitted | outcome   | Whether the run enters (`yes` or `no`)                                                          |
| stopped  | outcome   | Whether the admitted run settles `stopped` before dispatch (`yes` or `no`)                      |
| code     | outcome   | `WorkflowErrorCode` of a refusal, blank when admitted                                           |

## Rules

| id              | tree       | valid | claim   | aborted | admitted | stopped | code       | why                                                                                                                           | state | today |
| --------------- | ---------- | ----- | ------- | ------- | -------- | ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| runAdmission-1  | unresolved |       |         |         | no       | no      | TRANSITION | A tree with `unresolved` readiness is refused with the `TRANSITION` code.                                                     | holds |       |
| runAdmission-2  | running    |       |         |         | no       | no      | TRANSITION | A tree with `running` readiness is refused with the `TRANSITION` code.                                                        | holds |       |
| runAdmission-3  | terminal   |       |         |         | no       | no      | TRANSITION | A tree with `terminal` readiness is refused with the `TRANSITION` code.                                                       | holds |       |
| runAdmission-4  | destroyed  |       |         |         | no       | no      | TRANSITION | A tree with `destroyed` readiness is refused with the `TRANSITION` code.                                                      | holds |       |
| runAdmission-5  | empty      |       |         |         | no       | no      | SCHEDULE   | A tree with `empty` readiness is refused with the `SCHEDULE` code.                                                            | holds |       |
| runAdmission-6  | ready      | no    |         |         | no       | no      | SCHEDULE   | A tree with `ready` readiness and the `valid` flag no is refused with the `SCHEDULE` code.                                    | holds |       |
| runAdmission-7  | ready      | yes   | lost    |         | no       | no      | CLAIM      | A tree with `ready` readiness, the `valid` flag yes, and a `lost` claim is refused with the `CLAIM` code.                     | holds |       |
| runAdmission-8  | ready      | yes   | unknown |         | yes      | yes     |            | A tree with `ready` readiness, the `valid` flag yes, and an `unknown` claim is admitted and stops.                             | holds |       |
| runAdmission-9  | ready      | yes   | claimed | yes     | yes      | yes     |            | A tree with `ready` readiness, the `valid` flag yes, a `claimed` claim, and the `aborted` flag yes is admitted and stops.     | holds |       |
| runAdmission-10 | ready      | yes   | claimed | no      | yes      | no      |            | A tree with `ready` readiness, the `valid` flag yes, a `claimed` claim, and the `aborted` flag no is admitted and dispatches. | holds |       |
