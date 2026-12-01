# Workflow Runner

How do tree readiness, schedule bounds, durability checkpoints, cancellation signals, and bail policies decide `WorkflowRunner.execute` admission and settlement?

## Reading

Every row matches against pre-run tree state, runtime timer bounds, initial persistence outcome, abort triggers, and task failure policy.

## Axes

| column     | part      | from                                                                         |
| ---------- | --------- | ---------------------------------------------------------------------------- |
| tree       | condition | Pre-run `Workflow` structure and handler readiness                           |
| bound      | condition | Run `timeout` and tree timer bounds validity                                 |
| checkpoint | condition | Outcome of `WorkflowPersistence.checkpoint('initial')`                       |
| cancel     | condition | Run cancellation source (`clear`, `abort`, `timeout`)                        |
| bail       | condition | Effective `bail` policy on failing task (`strict`, `graceful`, `succeeding`) |
| admitted   | outcome   | Whether `#acquire` admits the run (`yes` or `no`)                            |
| outcome    | outcome   | Settled `Workflow.status` or `rejected`                                      |
| error      | outcome   | `WorkflowErrorCode` on refusal or `clear`                                    |

## Rules

| id                 | tree         | bound   | checkpoint | cancel  | bail       | admitted | outcome   | error      | why                                                                                      | state | today |
| ------------------ | ------------ | ------- | ---------- | ------- | ---------- | -------- | --------- | ---------- | ---------------------------------------------------------------------------------------- | ----- | ----- |
| workflow-runner-1  | unresolved   |         |            |         |            | no       | rejected  | TRANSITION | An `unresolved` named behavior refuses admission before bounds or checkpoints run.       | holds |       |
| workflow-runner-2  | running-task |         |            |         |            | no       | rejected  | TRANSITION | A tree with an already `running-task` refuses admission synchronously.                   | holds |       |
| workflow-runner-3  | terminal     |         |            |         |            | no       | rejected  | TRANSITION | A settled `terminal` workflow refuses re-execution synchronously.                        | holds |       |
| workflow-runner-4  | destroyed    |         |            |         |            | no       | rejected  | TRANSITION | A `destroyed` workflow refuses admission synchronously.                                  | holds |       |
| workflow-runner-5  | empty        |         |            |         |            | no       | rejected  | SCHEDULE   | An `empty` workflow with no tasks fails `requireRunnable` validation.                    | holds |       |
| workflow-runner-6  | ready        | invalid |            |         |            | no       | rejected  | SCHEDULE   | An `invalid` run timer bound fails schedule validation before claiming the tree.         | holds |       |
| workflow-runner-7  | ready        | valid   | failed     |         |            | yes      | stopped   | clear      | A `failed` initial durability checkpoint halts work and stops the workflow.              | holds |       |
| workflow-runner-8  | ready        | valid   | ok         | abort   |            | yes      | stopped   | clear      | A pre-aborted or external `abort` signal stops in-flight work cleanly.                   | holds |       |
| workflow-runner-9  | ready        | valid   | ok         | timeout |            | yes      | stopped   | clear      | A run `timeout` fires cancellation and settles the workflow as stopped.                  | holds |       |
| workflow-runner-10 | ready        | valid   | ok         | clear   | strict     | yes      | failed    | clear      | Under `strict` bail, a task failure halts later phases and settles failed.               | holds |       |
| workflow-runner-11 | ready        | valid   | ok         | clear   | graceful   | yes      | completed | clear      | Under `graceful` bail, a task failure folds into completed and runs remaining phases.    | holds |       |
| workflow-runner-12 | ready        | valid   | ok         | clear   | succeeding | yes      | completed | clear      | When all tasks are `succeeding` under valid bounds and ok checkpoint, the run completes. | holds |       |
