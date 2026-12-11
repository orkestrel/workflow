# Run admission

Does a run enter, does it stop before its first dispatch, and which `WorkflowErrorCode` does a refusal carry?

## Reading

Every row matches when the `tree` cell and each non-blank `valid`, `claim`, and `aborted` cell match the admission subject. A refused run concludes the `refused` flag and the `code` it rejects with; an admitted run concludes the `admitted` flag, leaves `code` blank, and concludes either the `stopped` flag when it settles `stopped` before any dispatch or the `dispatched` flag when it enters its first dispatch. Blank outcome cells conclude nothing, because the reason engine refuses a conclusion that asserts `false`. The rows are exclusive and total over the product of the `tree`, `valid`, `claim`, and `aborted` axes.

- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered.
- `out` rows are retired.

## Axes

| column     | part      | from                                                                                            |
| ---------- | --------- | ----------------------------------------------------------------------------------------------- |
| tree       | condition | `RunReadiness` of the tree (`ready`, `empty`, `unresolved`, `running`, `terminal`, `destroyed`) |
| valid      | condition | Run `timeout` and every bound of a node that can still run are in range (`yes` or `no`)         |
| claim      | condition | `RunClaim` of the opening journal claim (`claimed`, `lost`, `unknown`)                          |
| aborted    | condition | A run bound fired before dispatch (`yes` or `no`)                                               |
| admitted   | outcome   | `yes` when the run enters, blank when refused                                                   |
| refused    | outcome   | `yes` when the run is refused, blank when admitted                                              |
| stopped    | outcome   | `yes` when the admitted run settles `stopped` before dispatch, blank otherwise                  |
| dispatched | outcome   | `yes` when the admitted run dispatches its first node, blank otherwise                          |
| code       | outcome   | `WorkflowErrorCode` of a refusal, blank when admitted                                           |

## Rules

| id              | tree       | valid | claim   | aborted | admitted | refused | stopped | dispatched | code       | why                                                                                                                           | state | today |
| --------------- | ---------- | ----- | ------- | ------- | -------- | ------- | ------- | ---------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| runAdmission-1  | unresolved |       |         |         |          | yes     |         |            | TRANSITION | A tree with `unresolved` readiness is refused with the `TRANSITION` code.                                                     | holds |       |
| runAdmission-2  | running    |       |         |         |          | yes     |         |            | TRANSITION | A tree with `running` readiness is refused with the `TRANSITION` code.                                                        | holds |       |
| runAdmission-3  | terminal   |       |         |         |          | yes     |         |            | TRANSITION | A tree with `terminal` readiness is refused with the `TRANSITION` code.                                                       | holds |       |
| runAdmission-4  | destroyed  |       |         |         |          | yes     |         |            | TRANSITION | A tree with `destroyed` readiness is refused with the `TRANSITION` code.                                                      | holds |       |
| runAdmission-5  | empty      |       |         |         |          | yes     |         |            | SCHEDULE   | A tree with `empty` readiness is refused with the `SCHEDULE` code.                                                            | holds |       |
| runAdmission-6  | ready      | no    |         |         |          | yes     |         |            | SCHEDULE   | A tree with `ready` readiness and the `valid` flag no is refused with the `SCHEDULE` code.                                    | holds |       |
| runAdmission-7  | ready      | yes   | lost    |         |          | yes     |         |            | CLAIM      | A tree with `ready` readiness, the `valid` flag yes, and a `lost` claim is refused with the `CLAIM` code.                     | holds |       |
| runAdmission-8  | ready      | yes   | unknown |         | yes      |         | yes     |            |            | A tree with `ready` readiness, the `valid` flag yes, and an `unknown` claim is admitted and stops.                            | holds |       |
| runAdmission-9  | ready      | yes   | claimed | yes     | yes      |         | yes     |            |            | A tree with `ready` readiness, the `valid` flag yes, a `claimed` claim, and the `aborted` flag yes is admitted and stops.     | holds |       |
| runAdmission-10 | ready      | yes   | claimed | no      | yes      |         |         | yes        |            | A tree with `ready` readiness, the `valid` flag yes, a `claimed` claim, and the `aborted` flag no is admitted and dispatches. | holds |       |
