# Workflow Derivation

How do phase statuses, effective `bail` policy, and root overrides determine workflow status and run-control predicates?

## Reading

Every row matches when `shape` and `override` match a live `Workflow` snapshot state. `derived` names the resulting `Workflow.status`, and `halted`, `stoppable`, and `completable` state the live predicate values returned by `isHalted`, `isStoppable`, and `isCompletable`.

## Axes

| column      | part      | from                                                                        |
| ----------- | --------- | --------------------------------------------------------------------------- |
| shape       | condition | Equivalence classes of live `Phase` child status and `bail` pairs           |
| override    | condition | Root `Workflow` override state (`unset`, `completed`, `skipped`, `stopped`) |
| derived     | outcome   | Resulting `Workflow.status`                                                 |
| halted      | outcome   | Boolean answer from `isHalted` (`yes` or `no`)                              |
| stoppable   | outcome   | Boolean answer from `isStoppable` (`yes` or `no`)                           |
| completable | outcome   | Boolean answer from `isCompletable` (`yes` or `no`)                         |

## Rules

| id                     | shape                | override  | derived   | halted | stoppable | completable | why                                                                                                        | state | today |
| ---------------------- | -------------------- | --------- | --------- | ------ | --------- | ----------- | ---------------------------------------------------------------------------------------------------------- | ----- | ----- |
| workflow-derivation-1  | empty                | unset     | pending   | no     | yes       | yes         | With an `unset` override, an `empty` phase list derives pending and remains completable.                   | holds |       |
| workflow-derivation-2  | all-pending          | unset     | pending   | no     | yes       | yes         | With an `unset` override, `all-pending` phases derive pending and stay ready to run or stop.               | holds |       |
| workflow-derivation-3  | has-running          | unset     | running   | no     | yes       | no          | With an `unset` override, a `has-running` phase set keeps status running and stoppable.                    | holds |       |
| workflow-derivation-4  | has-strict-failed    | unset     | failed    | yes    | no        | no          | With an `unset` override, `has-strict-failed` phases propagate failed immediately and halt.                | holds |       |
| workflow-derivation-5  | graceful-failed-only | unset     | completed | no     | yes       | no          | With an `unset` override, `graceful-failed-only` failures fold into completed without halting.             | holds |       |
| workflow-derivation-6  | all-skipped          | unset     | skipped   | yes    | yes       | no          | With an `unset` override, `all-skipped` phases derive skipped and halt dispatch while remaining stoppable. | holds |       |
| workflow-derivation-7  | has-completed        | unset     | completed | no     | yes       | no          | With an `unset` override, `has-completed` settled phases derive completed without halting.                 | holds |       |
| workflow-derivation-8  | has-stopped          | unset     | stopped   | yes    | no        | no          | With an `unset` override, `has-stopped` phases derive stopped and freeze further stop transitions.         | holds |       |
| workflow-derivation-9  |                      | completed | completed | no     | yes       | no          | Root `completed` override fixes status completed without marking the run halted.                           | holds |       |
| workflow-derivation-10 |                      | skipped   | skipped   | yes    | yes       | no          | Root `skipped` override halts work while leaving run cancellation stoppable.                               | holds |       |
| workflow-derivation-11 |                      | stopped   | stopped   | yes    | no        | no          | Root `stopped` override halts work and closes further stop transitions.                                    | holds |       |
