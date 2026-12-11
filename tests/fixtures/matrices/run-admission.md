# Run Admission

Does a run enter, does it halt before its first dispatch, and which `WorkflowErrorCode` does a refusal carry?

## Reading

Every row matches when `tree` and each non-blank `valid`, `claim`, and `aborted` cell match the admission subject. A refused run concludes `admitted` no, `halted` no, and the `code` it rejects with; an admitted run concludes `admitted` yes, leaves `code` blank, and concludes `halted` yes when it settles `stopped` before any dispatch. The rows are exclusive and total over the product of the four axes.

## Axes

| column   | part      | from                                                                                            |
| -------- | --------- | ----------------------------------------------------------------------------------------------- |
| tree     | condition | `RunReadiness` of the tree (`ready`, `empty`, `unresolved`, `running`, `terminal`, `destroyed`) |
| valid    | condition | Run `timeout` and every live node bound are in range (`yes` or `no`)                            |
| claim    | condition | `RunClaim` of the opening journal claim (`claimed`, `lost`, `failed`)                           |
| aborted  | condition | A run bound fired before dispatch (`yes` or `no`)                                               |
| admitted | outcome   | Whether the run enters (`yes` or `no`)                                                          |
| halted   | outcome   | Whether the admitted run settles `stopped` before dispatch (`yes` or `no`)                      |
| code     | outcome   | `WorkflowErrorCode` of a refusal, blank when admitted                                           |

## Rules

| id               | tree       | valid | claim   | aborted | admitted | halted | code       | why                                                                                          | state | today |
| ---------------- | ---------- | ----- | ------- | ------- | -------- | ------ | ---------- | -------------------------------------------------------------------------------------------- | ----- | ----- |
| run-admission-1  | unresolved |       |         |         | no       | no     | TRANSITION | A tree with `unresolved` readiness is refused with `TRANSITION`.                             | holds |       |
| run-admission-2  | running    |       |         |         | no       | no     | TRANSITION | A tree with `running` readiness is refused with `TRANSITION`.                                | holds |       |
| run-admission-3  | terminal   |       |         |         | no       | no     | TRANSITION | A tree with `terminal` readiness is refused with `TRANSITION`.                               | holds |       |
| run-admission-4  | destroyed  |       |         |         | no       | no     | TRANSITION | A tree with `destroyed` readiness is refused with `TRANSITION`.                              | holds |       |
| run-admission-5  | empty      |       |         |         | no       | no     | SCHEDULE   | A tree with `empty` readiness is refused with `SCHEDULE`.                                    | holds |       |
| run-admission-6  | ready      | no    |         |         | no       | no     | SCHEDULE   | A `ready` tree with `valid` no is refused with `SCHEDULE`.                                   | holds |       |
| run-admission-7  | ready      | yes   | lost    |         | no       | no     | CLAIM      | A `ready` tree with `valid` yes and a `lost` claim is refused with `CLAIM`.                  | holds |       |
| run-admission-8  | ready      | yes   | failed  |         | yes      | yes    |            | A `ready` tree with `valid` yes and a `failed` claim is admitted and halts.                  | holds |       |
| run-admission-9  | ready      | yes   | claimed | yes     | yes      | yes    |            | A `ready` tree with `valid` yes, a `claimed` claim, and `aborted` yes is admitted and halts. | holds |       |
| run-admission-10 | ready      | yes   | claimed | no      | yes      | no     |            | A `ready` tree with `valid` yes, a `claimed` claim, and `aborted` no is admitted and runs.   | holds |       |
