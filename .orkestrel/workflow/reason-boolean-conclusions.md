# Boolean conclusions in `@orkestrel/reason`: evidence and options

This memo carries the evidence for one design question to the `reason` campaign: whether a logical rule conclusion can assert the boolean `false`, and how a boolean differs from the strings `'true'` and `'false'` and from the labels `'yes'` and `'no'`. Every reading names its source. A reading marked **not run** comes from source text only.

Date of the readings: 2026-12-11. Versions: `@orkestrel/reason` 0.0.29, `@orkestrel/interpret` 0.0.41, Node 22.23.5.

## Resolution

The `@orkestrel/reason` family owner ruled on this memo on 2026-12-11. The ruling closes F2, keeps the refusal, and adopts option 1B, a positive-flag form of option 2. The sections that follow keep the evidence as it stood before the ruling.

- **F2 holds as live code, not a stale rationale.** `@orkestrel/qualifier` projects `false` for every key that an unmet rule concludes (`reasonResultToProjection`, `qualifier/src/core/helpers.ts:223-237`, documented at `qualifier/guides/qualifier.md:496` and pinned by `qualifier/tests/src/core/Qualifier.test.ts:1084`). A met rule that asserted `false` would read the same to a later pass as a rule that never fired. `reason` keeps the refusal of a `false` conclusion permanently.
- **Options 3, 4, and 5 are rejected.** Option 3 loses to the preceding F2 proof. Option 4 loses because the family adds no `Rule.payload` side channel. Option 5 loses to F7 (the ban is circumvented by spelling).
- **Option 1B is adopted.** A binary answer becomes two complementary positive flags, and the caller reads exactly one of them:
  - An accepting transition row concludes `accepted equals true`. A refusing transition row concludes `refused equals true`. Each row also concludes its `to` status.
  - An admission row concludes `refused equals true` with its `code`, or `admitted equals true` with one of the complementary `stopped` and `dispatched` flags.
  - Literal unions stay for genuine three-state and larger values (`to`, `status`, `event`, `origin`, `code`).
  - The four tables conclude no `'yes'`, `'no'`, `'true'`, or `'false'` string and no `false` value.
- **Projection stays native.** `ruleToTransition` and `ruleToAdmission` return a `boolean` for `accepted` and `admitted`. A rule that concludes neither flag, or both, throws `WorkflowError` with the `INVARIANT` code, and so does a rule that adds any other key.
- **Reads of a derived flag use `equals true` or `not true`.** A read of a derived binary flag never uses `equals false`, because a closed key never meets it (F3).
- **Matrices stay readable.** The `taskLifecycle` and `runAdmission` matrices carry one outcome column per flag with `yes` or a blank cell. A blank cell concludes nothing. `tests/tree.test.ts` scans every subject for exactly one flag of each pair, so a silent row fails loudly.
- **Evidence.** `tests/src/core/helpers.test.ts` (projection and both failure shapes), `tests/src/core/Lifecycle.test.ts` (validation of the four tables, the zero-literal sweep, and a `@orkestrel/qualifier` pass that reads an unfired flag as `false`), and `tests/tree.test.ts` (matrix scans, parity of tables and matrices, and `Narrator` accounts for accepting and refusing rows).

## Decision requested

Rule on the first question and the second question, then pick one option under § Options.

1. **Semantics.** When a rule derives a key with the value `false`, what must `K equals false` and `K not true` read on that key, and what must they read on a key that no rule derived (a closed key)? Today a closed key reads `unmet` for `equals` and `met` for `not`.
2. **Purpose.** Is a rule conclusion a derived fact that other rules read, or can it also carry a data row that only a caller reads? The workflow package uses it as a data row.

## What happened in `@orkestrel/workflow`

The workflow package encodes its four lifecycle state machines as named `LogicalDefinition` tables (59 rules). Each rule concludes the answer a caller reads back, for example whether a transition is accepted. The audit rule `AGENTS.md:55` ("Binary switches are booleans") and `names.md:96` ("Keep binary switches boolean (never `'continue' | 'halt'`); keep ... external-spec literals as unions") pointed at concluding `true` and `false`. A writer tried it and the engine refused every `Lifecycle` construction:

```text
INVARIANT "Lifecycle tables did not settle"
cause ReasonError INVALID: Validation failed: Conclusion on "accepted" may not assert false (x23)
```

The package first concluded `'yes'` and `'no'` as strings and mapped them to booleans in its projections. The question was whether that is the right permanent encoding, and § Resolution records the answer.

## Findings

### F1. The refusal is a literal comparison with `false`

`scanConclusion` refuses a conclusion atom when `value === false` (`reason/src/core/helpers.ts:2286`). The same test sits in two more places: `LogicalReasoner.#asserts` (`reason/src/core/reasoners/LogicalReasoner.ts:487`) and `#singleConclusionAsserts` (`:442`). `validate` calls `scanConclusion` (`:221`). The guide states the rule: "A conclusion may only assert: `equals` atoms, joined by `and`, none asserting `false`" (`reason/guides/reason.md:1024`).

Probe reading (`validate` on a one-rule definition, conclusion `ok equals V`):

| Value `V` | `valid` | Message |
| --- | --- | --- |
| `false` | `false` | `Conclusion on "ok" may not assert false` |
| `'false'` | `true` | none |
| `0` | `true` | none |
| `''` | `true` | none |
| `null` | `true` | none |
| `true` | `true` | none |
| `'no'`, `'yes'` | `true` | none |

The ban covers exactly one value. Falsy lookalikes and the string `'false'` pass.

### F2. The stated rationale does not match the code I read

The comment on `scanConclusion` says: "`false` is refused because a settled pass writes it to mean 'this rule did not fire'" (`helpers.ts:2252`). I found no code that writes `false` for a closed key.
- `LogicalState.close(key)` adds the key to a `#closed` set and wakes readers (`reason/src/core/LogicalState.ts:288`). It writes no value.
- A search of `LogicalState.ts` and `LogicalReasoner.ts` for a `false` write finds only a plan-cache entry (`LogicalReasoner.ts:306`).
- The refusal arrived in release 0.0.19 (commit `309f7c9`, 2026-11-14), together with the same comment. The 0.0.19 reasoner also closed keys through `state.closed(...)` and wrote no `false`.

The sentence might describe an earlier design. The reason owner must confirm. If the rationale is stale, the refusal protects a convention, not a mechanism.

### F3. A conclusion key has three states, and `false` is the closed state

Forward chaining runs rules to a fixpoint. A conclusion key (one an enabled rule concludes) holds a derived value, or it is closed after every rule that could conclude it settled unmet, or it is pending and reads `unread` (`LogicalState.ts:33-41`). The closed reading is fixed by `readClosedState` (`helpers.ts:360`): `equals` and `any` are `unmet`, `not` and `none` are `met`, ordering and range are `unread`. The guide says closed-world "covers one thing: a key an enabled rule of the same definition concludes" (`guides/reason.md:1107`).

The engine therefore already has a way to say "false" for a derived key: do not derive it, and read it with `not` or `none`.

Probe reading (chain: rule `derive` concludes `adult equals true`; three rules read `adult`):

| Subject | `readTrue` (`adult equals true`) | `readFalse` (`adult equals false`) | `readNot` (`adult not true`) |
| --- | --- | --- | --- |
| `age 25` (derived `true`) | met | unmet | unmet |
| `age 15` (key closed) | unmet | **unmet** | met |

On a closed key, `equals false` is never met. The only negative read of a derived key is `not true`. This differs from a premise on an input field, where `equals false` reads the supplied boolean and works (the workflow status table uses it on input flags such as `halted`).

### F4. Conclusions are derived overlay values, and a result does not return them

`LogicalResult` carries `conclusion` (a `CheckState`), `rules` (each with `id`, `state`, `premises`, `checks`), `count`, `trace`, `refusals`, and `faults` (`reason/src/core/types.ts:675-686`). It carries no derived value. A caller that wants a rule's answer reads the met rule's id and reads the answer from the definition (`extractConclusions(rule.conclusion)`). The workflow package does exactly this. For the workflow use, a conclusion is a data row on the rule, and the engine's overlay semantics do not apply because no rule reads those keys.

### F5. A string that looks like a boolean makes a typed premise refuse the run

Probe reading (rule `derive` concludes `adult equals 'true'`; three rules read `adult`; `age 25`):

| Rule | Premise | State |
| --- | --- | --- |
| `readBoolean` | `adult equals true` | `unread`, and the run refuses with cause `comparison` (`success: false`) |
| `readString` | `adult equals 'true'` | met |
| `readStringFalse` | `adult equals 'false'` | unmet |

`equals` is type-strict. A boolean premise on a derived string is not `unmet`; it makes the whole run unsuccessful. A mixed encoding therefore fails loudly at run time, not at `validate` (the `validate` reading was `valid: true`). With `age 15` (closed key) the same definition ran with `success: true` and all four rules `unmet`.

### F6. `'yes'` and `'no'` behave as any enumerated label

Probe reading (rules `accept` and `refuse` conclude `accepted equals 'yes'` and `'no'`; `readNo` premises `accepted equals 'no'`):

| Subject | `accept` | `refuse` | `readNo` | `success` |
| --- | --- | --- | --- | --- |
| `age 25` | met | unmet | unmet | `true` |
| `age 15` | unmet | met | met | `true` |

Chained reads work with strict string equality, and a premise reads the explicit `'no'` as an ordinary value.

### F7. The engine treats `'true'`/`'false'` and `'yes'`/`'no'` identically

The refusal compares with the boolean `false` only. `'false'` passes `validate` (F1). At the engine, `'true'`/`'false'` and `'yes'`/`'no'` are opaque strings. The differences are outside the engine:

| Concern | `'true'` and `'false'` | `'yes'` and `'no'` |
| --- | --- | --- |
| Reader expectation | Looks like a boolean, so a reader or tool might coerce it | Reads as a label; nobody coerces it |
| JavaScript truthiness | `'false'` is truthy, so `if (value)` and `Boolean(value)` give `true` | Same truthiness, but no one writes the coercion |
| Mixed typing | A boolean premise on the string refuses the run (F5) | A boolean premise on the string refuses the run (F5) |
| The ban's intent | Circumvents it by spelling | Does not resemble the banned value |
| Mapping to a boolean result | Needs an explicit comparison, and invites `JSON.parse` or `=== 'true'` shortcuts | Needs an explicit comparison, and nothing invites a shortcut |

If a string must carry a binary answer, `'yes'`/`'no'` is the safer pair. `'true'`/`'false'` keeps the coercion trap and adds nothing.

### F8. The interpret package is encoding-agnostic for conclusion values

- `describe` and `narrate` never print a logical rule's conclusion value. Probe reading for the conclusion `accepted equals true`, `'yes'`, and `'true'`: identical text, "Adult is accepted / applies when age is at least 18" and, for `narrate`, "Adult is accepted applies / age is 25, which is at least 18".
- A premise on a conclusion key narrates as the verdict of the rules that bear on it. `findConditionRules` matches a rule when `settleComparison(concludedValue, operator, checkValue)` gives the bearing state (`interpret/src/core/helpers.ts:3476-3488`; `Narrator.#writeAtom`, `Narrator.ts:2868`). If a rule concluded `false` and a premise read `equals false`, `settleComparison` would return `met` and the rule would bear on the check (**not run**).
- The rule `may not assert false` is enforced in `reason` alone. A search for `scanConclusion`, `may not assert`, `#asserts`, and `singleConclusionAsserts` in the `interpret`, `qualifier`, `program`, `rater`, and `agent` sources finds no mirror. `interpret/guides/reason.md` copies the guide text.

### F9. The fleet writes positive flags

A regex census of single-line `createRule(..., createAtom(KEY, 'equals', VALUE))` conclusions, excluding `node_modules`, `dist`, and `tmp` (a lower bound, because multi-line rules are missed):

| Package | `true` | other values |
| --- | --- | --- |
| `reason` | 127 | `false` 7, `1` 9, `5` 3, `2` 3, `'30'` 2, `10` 1, `'yes'` 1 |
| `interpret` | 175 | `'gold'` 3, `'tin'` 2, `'long'` 1, `'group'` 1 |
| `qualifier` | 55 | `1` 1 |
| `program` | 25 | none |
| `rater` | 6 | none |
| `workflow` | 6 | `'x'` 1 |

The seven `false` hits in `reason` are fixtures for the replace helpers and manager tests, plus one integration case (`reason/tests/src/core/integration.test.ts:832`, not read). The `qualifier` examples read the negative the engine's way: `createRule('licensed', [createAtom('licensed', 'equals', false)], createAtom('blocked', 'equals', true))` (an input flag read as `false`, a positive flag concluded).

### F10. The workflow matrices need an explicit negative

The workflow conformance scans read each matrix row as one stated answer. A row's outcome cell is `yes` or `no`, and a silent-row scan detects a row that states no outcome. If a `no` became "the key is absent", a forgotten outcome and a stated `no` would look the same. This is why a presence-only encoding (conclude `true`, read absence as `false`) costs completeness checking. Every refusing rule would also still need one other conclusion atom, because a conclusion that joins nothing refuses its rule (`guides/reason.md:1024`).

## What allowing `false` would change

**Code.** Three comparisons in `reason` (`helpers.ts:2286`, `LogicalReasoner.ts:442`, `:487`), the `scanConclusion` message and TSDoc, the guide sentence at `guides/reason.md:1024` and its mirror in `interpret/guides/reason.md`, and the tests that assert the refusal. The change widens what `validate` accepts. A definition that validated before still validates, so a consumer that did not rely on the refusal sees no break. I found no such consumer in the fleet sources.

**Semantics to define.**
- **Two representations of false.** A key could be derived `false` or closed. `K not true` reads `met` in both. `K equals false` would read `met` for derived `false` and `unmet` for closed (the closed reading does not change, F3). An author who writes `equals false` for "not true" gets two answers for what looks like one fact.
- **Conflict.** A rule concluding `K = true` and another concluding `K = false`, both met, is the same conflict as two different values today. I did not re-probe the conflict refusal for this pair.
- **Connectives.** `extractConclusions` ignores connectives, so `not(blocked)` asserts `blocked = true` (`helpers.ts:2253`). `scanConclusion` still refuses `not` in a conclusion. Allowing `false` does not weaken that guard.

**Probably unchanged (not run).** The `unstratified` refusal (deriving a key a fired rule read as closed) and the cycle-through-negation refusal read which keys a rule concludes and reads, not the asserted value (`reason/src/core/LogicalState.ts:33-41`, `reason/guides/reason.md:1107`).

## Options

1. **Keep the refusal; workflow keeps `'yes'` and `'no'`.** No `reason` change. The workflow tables keep a labeled encoding that the projections map to booleans. Cost: a binary switch is a string pair inside the tables, which reads against `names.md:96` unless the engine's contract counts as the "external-spec literal" exception. That reading is the workflow package's and is not ruled.
2. **Keep the refusal; workflow concludes only `true` and reads absence as `false`.** The family idiom (F9). Cost: F10 (no stated negative, a silent-row scan loses its meaning, and each refusing rule needs another atom).
3. **Allow the boolean `false` in conclusions.** Direct, explicit, and typed as the results are. Cost: the semantics under § What allowing `false` would change, chiefly two representations of false, which the campaign must define and document before the change.
4. **Add a payload channel** (for example an optional rule field whose JSON value a `RuleResult` returns and the overlay never reads). It separates derived facts from answers a caller reads, which is the actual workflow use (F4). Cost: the largest change (a contract field across `reason`, `interpret` describe and narrate, and the `qualifier` and `program` cloners, shapers, and parsers).
5. **Use `'true'` and `'false'` strings.** Reject. The engine gains nothing over `'yes'` and `'no'`, a reader sees a boolean that is not one, and the ban is circumvented by spelling (F7).

## Recommendation

- Reject option 5 in every case.
- Decide the first question before any code. If the campaign wants one canonical false (absence, read with `not true`), keep the refusal and document `not true` as the negative read of a derived key (option 1 or 2).
- If the campaign wants explicit negative answers, choose between option 3 (small change, two representations of false) and option 4 (larger change, no overlay ambiguity). The evidence favors option 4 for the workflow need, because the workflow reads its answers off the definition, not off derived facts (F4), and the fleet never concludes a derived `false` (F9). Option 3 is the smaller step if the campaign accepts the two-representation rule.
- The workflow package kept option 1 until the ruling in § Resolution. The move to flags was bounded to the workflow constants file, its projection helpers, two matrices, and the tests that read the encoding.

## Not verified

- Whether the stale-rationale reading in F2 is correct (the reason owner must confirm).
- The `interpret` narration of a derived `false` (F8, source reading only).
- The conflict refusal for `K = true` against `K = false` (F "What allowing false would change").
- IndexedDB and other storage drivers are unrelated to this question and unmeasured.

## Evidence index

| Evidence | Where |
| --- | --- |
| The refusal comparison | `reason/src/core/helpers.ts:2286`, `reason/src/core/reasoners/LogicalReasoner.ts:442`, `:487` |
| The stated rationale | `reason/src/core/helpers.ts:2252-2253` |
| Introduced in | `reason` release 0.0.19, commit `309f7c9`, 2026-11-14 |
| Closed-key reading | `reason/src/core/helpers.ts:344-364`, `reason/src/core/LogicalState.ts:33-41`, `:288` |
| Guide statements | `reason/guides/reason.md:986`, `:1024`, `:1107` |
| Result shape | `reason/src/core/types.ts:655-686` |
| Narrator matching | `interpret/src/core/helpers.ts:3454-3488`, `interpret/src/core/Narrator.ts:2868-2905` |
| Workflow failure | engine error x23 at `Lifecycle` construction, writer report `wf-fix-w1`, 2026-12-11 |
| Probe sources | Appendix; both run with `node PROBE.ts` from a directory that resolves `@orkestrel/reason` and `@orkestrel/interpret` |
| Law quoted | `scaffold/AGENTS.md:55`, `scaffold/.claude/rules/names.md:96` |

## Appendix: probe source

The probe that produced every F1, F3, F5, F6, and F8 table (run with `node probe.ts`, output captured on 2026-12-11):

```ts
import { createAtom, createLogicalDefinition, createLogicalReasoner, createRule } from '@orkestrel/reason'
import { createNarrator, renderAccount } from '@orkestrel/interpret'

const reasoner = createLogicalReasoner()

function report(title: string, value: unknown): void {
	process.stdout.write(`\n## ${title}\n${JSON.stringify(value, null, 1)}\n`)
}

function states(definition: ReturnType<typeof createLogicalDefinition>, subject: Record<string, unknown>) {
	const result = reasoner.reason(subject, definition)
	return {
		success: result.success,
		refusals: result.refusals.map((entry) => entry.cause),
		rules: result.rules.map((rule) => `${rule.id}:${rule.state}`),
	}
}

// F1: which conclusion values does validate admit?
for (const value of [false, 'false', 0, '', null, true, 'no', 'yes']) {
	const definition = createLogicalDefinition('v', 'Value', [
		createRule('r', [createAtom('age', 'from', 18)], createAtom('ok', 'equals', value)),
	])
	const verdict = reasoner.validate(definition)
	report(`validate conclusion ok equals ${JSON.stringify(value)}`, { valid: verdict.valid, errors: verdict.errors })
}

// F3: a derived boolean key read three ways.
const chain = createLogicalDefinition('chain', 'Chain', [
	createRule('derive', [createAtom('age', 'from', 18)], createAtom('adult', 'equals', true)),
	createRule('readTrue', [createAtom('adult', 'equals', true)], createAtom('onTrue', 'equals', 'yes')),
	createRule('readFalse', [createAtom('adult', 'equals', false)], createAtom('onFalse', 'equals', 'yes')),
	createRule('readNot', [createAtom('adult', 'not', true)], createAtom('onNot', 'equals', 'yes')),
])
report('chain: age 25', states(chain, { age: 25 }))
report('chain: age 15', states(chain, { age: 15 }))

// F5: a derived string read as a boolean and as a string.
const stringChain = createLogicalDefinition('stringChain', 'String chain', [
	createRule('derive', [createAtom('age', 'from', 18)], createAtom('adult', 'equals', 'true')),
	createRule('readBoolean', [createAtom('adult', 'equals', true)], createAtom('onBoolean', 'equals', 'yes')),
	createRule('readString', [createAtom('adult', 'equals', 'true')], createAtom('onString', 'equals', 'yes')),
	createRule('readStringFalse', [createAtom('adult', 'equals', 'false')], createAtom('onStringFalse', 'equals', 'yes')),
])
report('string chain: age 25', states(stringChain, { age: 25 }))
report('string chain: age 15', states(stringChain, { age: 15 }))

// F6: the two-valued label encoding.
const answers = createLogicalDefinition('answers', 'Answers', [
	createRule('accept', [createAtom('age', 'from', 18)], createAtom('accepted', 'equals', 'yes')),
	createRule('refuse', [createAtom('age', 'below', 18)], createAtom('accepted', 'equals', 'no')),
	createRule('readNo', [createAtom('accepted', 'equals', 'no')], createAtom('stopped', 'equals', 'yes')),
])
report('yes/no: age 25', states(answers, { age: 25 }))
report('yes/no: age 15', states(answers, { age: 15 }))

// F8: the narrator over three encodings of one fact.
const narrator = createNarrator()
for (const [title, value] of [['boolean true flag', true], ['string yes', 'yes'], ['string true', 'true']] as const) {
	const definition = createLogicalDefinition('n', 'Eligibility', [
		createRule('adult', [createAtom('age', 'from', 18)], createAtom('accepted', 'equals', value), { name: 'Adult is accepted' }),
		createRule('minor', [createAtom('age', 'below', 18)], createAtom('stopped', 'equals', 'yes'), { name: 'Minor is stopped' }),
	])
	report(`narrator describe: ${title}`, renderAccount(narrator.describe(definition)).split('\n'))
	process.stdout.write(`\nnarrate: ${title}\n${renderAccount(narrator.narrate(definition, reasoner.reason({ age: 25 }, definition)))}\n`)
}
```
