import type {
	AdmissionResult,
	DerivationResult,
	LifecycleStatus,
	PhaseContext,
	PhaseDefinition,
	PhaseDerivation,
	PhasePresence,
	PhaseSnapshot,
	SettlementResult,
	TaskContext,
	TaskDefinition,
	TaskFailure,
	TaskResult,
	TaskSnapshot,
	TransitionResult,
	WorkflowContext,
	WorkflowDefinition,
	WorkflowErrorCode,
	WorkflowPresence,
	WorkflowSnapshot,
} from './types.js'
import type {
	AuditFault,
	ContractInterface,
	JSONSchema,
	JSONValue,
	OptionFault,
	Result,
} from '@orkestrel/contract'
import type { QueueError } from '@orkestrel/queue'
import type { Rule } from '@orkestrel/reason'
import {
	admitValue,
	attempt,
	describeFaults,
	failure,
	FAULT_TEXT_LIMIT,
	INTRINSICS,
	isArray,
	isObject,
	isRecord,
	isString,
	optionFaultToError,
	preview,
	renderList,
	renderPath,
	success,
} from '@orkestrel/contract'
import { extractConclusions } from '@orkestrel/reason'
import {
	DEFAULT_BAIL,
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	TASK_FAILURE_ORIGINS,
	WORKFLOW_ERROR_CODES,
} from './constants.js'
import { WorkflowError } from './errors.js'
import { isPhaseSnapshot, isTaskSnapshot } from './validators.js'

/**
 * Computes the lookup key of one lifecycle subject from its own enumerable string-keyed fields.
 *
 * @remarks
 * Serializes the `[key, value]` entries in sorted key order, so two subjects with equal fields
 * share one key whatever order their properties were written in, and a changed, an extra, or a
 * missing field yields another key. Admits flat boolean, string, and finite number fields only;
 * a `-0` value shares the key of the `0` value.
 *
 * @param subject - A transition, presence, admission, or settlement subject whose fields hold
 * flat boolean, string, or finite number values
 * @returns The sorted entries as JSON text
 * @throws Thrown when a field holds another value (an `undefined` value, a `NaN` value, a
 * function, a symbol, a `bigint` value, a `null` value, or an object), carrying the field names
 * under the `context.fields` field, or when reading the fields throws, carrying the thrown error
 * as the `cause` property, as an `INVARIANT` {@link WorkflowError}
 *
 * @example
 * ```ts
 * computeSubjectKey({ from: 'pending', event: 'start', retryable: true })
 * // '[["event","start"],["from","pending"],["retryable",true]]'
 * ```
 */
export function computeSubjectKey(subject: object): string {
	const outcome = attempt(() =>
		Object.keys(subject)
			.toSorted()
			.map((key): readonly [string, unknown] => [key, INTRINSICS.reflect.read(subject, key)]),
	)
	if (!outcome.success) {
		throw new WorkflowError('Subject fields cannot be read', {
			code: 'INVARIANT',
			cause: outcome.error,
		})
	}
	const fields = outcome.value
		.filter(
			([, value]) =>
				typeof value !== 'boolean' && typeof value !== 'string' && !Number.isFinite(value),
		)
		.map(([key]) => key)
	if (fields.length > 0) {
		throw new WorkflowError('Subject fields hold no boolean, string, or finite number', {
			code: 'INVARIANT',
			context: { fields },
		})
	}
	return JSON.stringify(outcome.value)
}

/**
 * Finds the settled answer of one subject in a lifecycle answer map.
 *
 * @param answers - The answers keyed by {@link computeSubjectKey}
 * @param subject - The subject a caller passed, unchecked
 * @param method - The lifecycle method name the refusal reports
 * @returns The answer the subject's key maps to
 * @throws Thrown when the subject is not an object, cannot be keyed, or has no answer, as an
 * `INVARIANT` {@link WorkflowError} carrying the `method` and `subject` fields under the `context`
 * field and a keying failure as the `cause` property
 *
 * @example
 * ```ts
 * findSubjectAnswer(new Map([['[["aborted",true]]', 'stop']]), { aborted: true }, 'settle') // 'stop'
 * ```
 */
export function findSubjectAnswer<TResult>(
	answers: ReadonlyMap<string, TResult>,
	subject: unknown,
	method: string,
): TResult {
	const outcome = attempt(() =>
		isObject(subject) ? answers.get(computeSubjectKey(subject)) : undefined,
	)
	if (outcome.success && outcome.value !== undefined) return outcome.value
	throw new WorkflowError(`Lifecycle ${method} has no answer for the subject`, {
		code: 'INVARIANT',
		cause: outcome.success ? undefined : outcome.error,
		context: { method, subject },
	})
}

/**
 * Builds the `INVARIANT` refusal for a table rule whose conclusion does not fit the answer it
 * projects.
 *
 * @param rule - The rule whose conclusion is refused
 * @param conclusions - The conclusion fields the rule asserts
 * @param answer - The answer noun the message names, such as the `transition` noun
 * @returns The {@link WorkflowError} instance, carrying the rule's `id` field and the conclusion
 * fields under `context`
 *
 * @example
 * ```ts
 * buildRuleError(TASK_TRANSITIONS.rules[0], { to: 'running' }, 'transition').message
 * // 'Rule taskLifecycle-1 concludes no transition'
 * ```
 */
export function buildRuleError(
	rule: Rule,
	conclusions: Readonly<Record<string, unknown>>,
	answer: string,
): WorkflowError {
	return new WorkflowError(`Rule ${rule.id} concludes no ${answer}`, {
		code: 'INVARIANT',
		context: { rule: rule.id, conclusions },
	})
}

/**
 * Projects a `TASK_TRANSITIONS` table rule into the {@link TransitionResult} it answers.
 *
 * @remarks
 * Reads the conclusion's `to` status and exactly one complementary flag: the `accepted` flag
 * asserted `true` for an accepted event, or the `refused` flag asserted `true` for a refused one.
 *
 * @param rule - A rule concluding the `to` field and one of the `accepted` and `refused` fields
 * @returns The frozen answer, carrying the rule's `id` field
 * @throws Thrown when the conclusion names no status, asserts neither flag or both flags, or
 * names another key, as an `INVARIANT` {@link WorkflowError}
 *
 * @example
 * ```ts
 * ruleToTransition(TASK_TRANSITIONS.rules[0]) // { accepted: true, to: 'running', rule: 'taskLifecycle-1' }
 * ```
 */
export function ruleToTransition(rule: Rule): TransitionResult {
	const conclusions = extractConclusions(rule.conclusion)
	const to = LIFECYCLE_STATUSES.find((status) => status === conclusions.to)
	const accepted = conclusions.accepted === true
	const refused = conclusions.refused === true
	if (to === undefined || accepted === refused || Object.keys(conclusions).length !== 2) {
		throw buildRuleError(rule, conclusions, 'transition')
	}
	return Object.freeze({ accepted, to, rule: rule.id })
}

/**
 * Projects a `STATUS_DERIVATIONS` table rule into the {@link DerivationResult} it answers.
 *
 * @param rule - A rule concluding the `status` field
 * @returns The frozen answer, carrying the rule's `id` field
 * @throws Thrown when the conclusion names no status or another key, as an `INVARIANT`
 * {@link WorkflowError}
 *
 * @example
 * ```ts
 * ruleToDerivation(STATUS_DERIVATIONS.rules[0]) // { status: 'pending', rule: 'statusDerivation-1' }
 * ```
 */
export function ruleToDerivation(rule: Rule): DerivationResult {
	const conclusions = extractConclusions(rule.conclusion)
	const status = LIFECYCLE_STATUSES.find((value) => value === conclusions.status)
	if (status === undefined || Object.keys(conclusions).length !== 1) {
		throw buildRuleError(rule, conclusions, 'status')
	}
	return Object.freeze({ status, rule: rule.id })
}

/**
 * Projects a `RUN_ADMISSIONS` table rule into the {@link AdmissionResult} it answers.
 *
 * @remarks
 * Reads one of two shapes. A refused run asserts the `refused` flag `true` and the `code` field it
 * rejects with, and never stops. An admitted run asserts the `admitted` flag `true` and exactly
 * one of the complementary `stopped` and `dispatched` flags `true`, and carries no `code` field.
 *
 * @param rule - A rule concluding the `refused` and `code` fields, or the `admitted` field and one
 * of the `stopped` and `dispatched` fields
 * @returns The frozen answer, carrying the rule's `id` field
 * @throws Thrown when the conclusion breaks both shapes, as an `INVARIANT` {@link WorkflowError}
 *
 * @example
 * ```ts
 * ruleToAdmission(RUN_ADMISSIONS.rules[4]) // { admitted: false, stopped: false, code: 'SCHEDULE', rule: 'runAdmission-5' }
 * ```
 */
export function ruleToAdmission(rule: Rule): AdmissionResult {
	const conclusions = extractConclusions(rule.conclusion)
	const code = WORKFLOW_ERROR_CODES.find((value) => value === conclusions.code)
	const stopped = conclusions.stopped === true
	const dispatched = conclusions.dispatched === true
	const keys = Object.keys(conclusions).length
	if (conclusions.admitted === true && stopped !== dispatched && keys === 2) {
		return Object.freeze({ admitted: true, stopped, rule: rule.id })
	}
	if (conclusions.refused === true && code !== undefined && keys === 2) {
		return Object.freeze({ admitted: false, stopped: false, code, rule: rule.id })
	}
	throw buildRuleError(rule, conclusions, 'admission')
}

/**
 * Projects an `ATTEMPT_SETTLEMENTS` table rule into the {@link SettlementResult} it answers.
 *
 * @remarks
 * Reads the conclusion's `event` field; a `fail` event also carries its `origin` field, and no
 * other event does.
 *
 * @param rule - A rule concluding the `event` field, and on a `fail` event also the `origin`
 * field
 * @returns The frozen answer, carrying the rule's `id` field
 * @throws Thrown when the conclusion breaks that shape, as an `INVARIANT` {@link WorkflowError}
 *
 * @example
 * ```ts
 * ruleToSettlement(ATTEMPT_SETTLEMENTS.rules[2]) // { event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' }
 * ```
 */
export function ruleToSettlement(rule: Rule): SettlementResult {
	const conclusions = extractConclusions(rule.conclusion)
	const event = LIFECYCLE_EVENTS.find((value) => value === conclusions.event)
	const origin = TASK_FAILURE_ORIGINS.find((value) => value === conclusions.origin)
	if (event !== undefined && event !== 'fail' && Object.keys(conclusions).length === 1) {
		return Object.freeze({ event, rule: rule.id })
	}
	if (event === 'fail' && origin !== undefined && Object.keys(conclusions).length === 2) {
		return Object.freeze({ event, origin, rule: rule.id })
	}
	throw buildRuleError(rule, conclusions, 'settlement')
}

// === Definitions, snapshots, and positions

/**
 * Checks whether every own enumerable key of an object appears in a list of declared keys.
 *
 * @param value - The object whose keys are read
 * @param keys - The declared keys
 * @returns True if `value` holds no undeclared key; false otherwise
 *
 * @example
 * ```ts
 * matchesKeys({ id: 'build', tasks: [] }, ['id', 'name']) // false
 * ```
 */
export function matchesKeys(value: object, keys: readonly string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key))
}

/**
 * Checks whether two contexts carry the same `id`, `name`, and `description`.
 *
 * @param left - The first context
 * @param right - The second context
 * @returns True if the identity fields match, an absent description matching only another
 * absent one; false otherwise
 *
 * @example
 * ```ts
 * matchesContext({ id: 'build', name: 'Build' }, { id: 'build', name: 'Build all' }) // false
 * ```
 */
export function matchesContext(left: WorkflowContext, right: WorkflowContext): boolean {
	return left.id === right.id && left.name === right.name && left.description === right.description
}

/**
 * Describes the refusal of a definition or a patch, one line per correction, within the
 * `FAULT_TEXT_LIMIT` constant of `@orkestrel/contract`.
 *
 * @remarks
 * The repeated ids come first because no contract fault states them; the `describeFaults` text of
 * `@orkestrel/contract` follows, encoding caller text and naming omitted faults.
 *
 * @param subject - The value the refusal names, such as the `Workflow definition` subject
 * @param schema - The schema the value is held to
 * @param faults - The contract faults, empty when the value could not be read
 * @param duplicates - The path of each repeated id, as `scanDuplicateIds` returns them
 * @returns The refusal text
 *
 * @example
 * ```ts
 * describeWorkflowFaults('Workflow definition', workflowContract.schema, [], [['phases', '1', 'id']])
 * // 'Workflow definition refused; correct each line and send it again:\nRepeated ids at …'
 * ```
 */
export function describeWorkflowFaults(
	subject: string,
	schema: JSONSchema,
	faults: readonly AuditFault[],
	duplicates: ReadonlyArray<readonly string[]>,
): string {
	if (faults.length === 0 && duplicates.length === 0) {
		return `${subject} refused: it could not be read; send plain JSON data`
	}
	const head = `${subject} refused; correct each line and send it again:`
	const repeated =
		duplicates.length === 0
			? []
			: [
					`Repeated ids at ${renderList(duplicates.map((path) => renderPath(path)))}; give each phase, and each task within one phase, a unique id`,
				]
	const used = [head, ...repeated].join('\n').length + 1
	const listed =
		faults.length === 0 ? [] : [describeFaults(faults, schema, { limit: FAULT_TEXT_LIMIT - used })]
	return [head, ...repeated, ...listed].join('\n')
}

/**
 * Returns the path of each `id` that repeats an earlier one among the phases of a definition, the
 * tasks of one phase, or the tasks of a phase definition.
 *
 * @remarks
 * A schema states no uniqueness, so admission runs this scan beside the contract. One task id in
 * two phases is no repeat. Total: an unreadable value yields no path.
 *
 * @param value - The workflow or phase definition to scan, unchecked
 * @returns The path of each repeated `id`, phases first, in order
 *
 * @example
 * ```ts
 * scanDuplicateIds({ phases: [{ id: 'build' }, { id: 'build' }] }) // [['phases', '1', 'id']]
 * ```
 */
export function scanDuplicateIds(value: unknown): ReadonlyArray<readonly string[]> {
	const outcome = attempt(() => {
		const phases = isRecord(value) && isArray(value.phases) ? value.phases : []
		const lists = [
			{ path: ['phases'], entries: phases },
			...(isRecord(value) && isArray(value.tasks)
				? [{ path: ['tasks'], entries: value.tasks }]
				: []),
			...phases.flatMap((phase, index) =>
				isRecord(phase) && isArray(phase.tasks)
					? [{ path: ['phases', String(index), 'tasks'], entries: phase.tasks }]
					: [],
			),
		]
		return lists.flatMap(({ path, entries }) => {
			const ids = entries.map((entry) =>
				isRecord(entry) && isString(entry.id) ? entry.id : undefined,
			)
			return ids.flatMap((id, index) =>
				id !== undefined && ids.indexOf(id) < index ? [[...path, String(index), 'id']] : [],
			)
		})
	})
	return outcome.success ? outcome.value : []
}

/**
 * Admits a definition through its contract and the repeated-id scan, or refuses it with every
 * fault listed.
 *
 * @remarks
 * Admission is strict through `admitValue`: an undeclared key, a missing member, and a value a
 * lossless repair would fix all refuse. The scan reads the owned value the contract admitted, so a
 * value whose reads change admits no repeated id. The refusal carries `faults` and `duplicates`
 * under `context`, and the contract read failure of an unreadable value as `cause`.
 *
 * @typeParam T - The definition the contract describes
 * @param contract - The compiled contract of the definition
 * @param value - The value to admit
 * @param code - The code a refusal carries
 * @param subject - The name a refusal gives the value
 * @returns The owned definition, or a failure listing every fault
 *
 * @example
 * ```ts
 * const admitted = admitDefinition(workflowContract, definition, 'SCHEDULE', 'Workflow definition')
 * if (!admitted.success) throw admitted.error
 * ```
 */
export function admitDefinition<T>(
	contract: ContractInterface<T>,
	value: unknown,
	code: WorkflowErrorCode,
	subject: string,
): Result<T, WorkflowError> {
	const admitted = admitValue(contract, value)
	const duplicates = scanDuplicateIds(admitted.success ? admitted.value : value)
	if (admitted.success && duplicates.length === 0) return success(admitted.value)
	const faults = admitted.success ? [] : admitted.error.faults
	return failure(
		new WorkflowError(describeWorkflowFaults(subject, contract.schema, faults, duplicates), {
			code,
			cause: admitted.success ? undefined : admitted.error.cause,
			context: { faults, duplicates },
		}),
	)
}

/**
 * Admits a patch strictly through its contract, or refuses it as a `MUTATION` failure naming the
 * entry.
 *
 * @remarks
 * An undeclared key, a value of the wrong type, and an empty patch, which changes nothing, all
 * refuse. The refusal carries `id` and `faults` under `context`.
 *
 * @typeParam T - The patch the contract describes
 * @param contract - The compiled contract of the patch
 * @param value - The value to admit
 * @param id - The id of the entry the patch targets
 * @returns The owned patch, or a `MUTATION` failure
 *
 * @example
 * ```ts
 * admitPatch(taskUpdateContract, { name: 'Compile again' }, 'compile').success // true
 * admitPatch(taskUpdateContract, {}, 'compile').success // false
 * ```
 */
export function admitPatch<T>(
	contract: ContractInterface<T>,
	value: unknown,
	id: string,
): Result<T, WorkflowError> {
	const subject = `Patch for ${preview(id)}`
	const admitted = admitValue(contract, value)
	if (!admitted.success) {
		const { faults, cause } = admitted.error
		return failure(
			new WorkflowError(describeWorkflowFaults(subject, contract.schema, faults, []), {
				code: 'MUTATION',
				cause,
				context: { id, faults },
			}),
		)
	}
	if (isRecord(admitted.value) && Object.keys(admitted.value).length === 0) {
		const keys = Object.keys(contract.schema.properties ?? {}).join(', ')
		return failure(
			new WorkflowError(`${subject} changes nothing; set at least one of ${keys}`, {
				code: 'MUTATION',
				context: { id, faults: [] },
			}),
		)
	}
	return success(admitted.value)
}

/**
 * Translates one constructor option fault into the {@link WorkflowError} its door refuses with.
 *
 * @param code - The code the refusal carries
 * @param door - The constructor the refusal names, such as the `new Phase` door
 * @param fault - The option fault the resolver observed
 * @returns The error, carrying `door` under `context`
 *
 * @example
 * ```ts
 * buildWorkflowOptionError('SCHEDULE', 'new Phase', { reason: 'missing', path: ['workflow'], key: 'workflow' }).code
 * // 'SCHEDULE'
 * ```
 */
export function buildWorkflowOptionError(
	code: WorkflowErrorCode,
	door: string,
	fault: OptionFault,
): WorkflowError {
	return new WorkflowError(optionFaultToError(fault, door).message, { code, context: { door } })
}

/**
 * Builds the frozen {@link WorkflowContext} of a node from its `id`, `name`, and `description`.
 *
 * @param node - A definition, a snapshot node, or a context
 * @returns The context, omitting an absent description
 *
 * @example
 * ```ts
 * buildWorkflowContext({ id: 'release', name: 'Release' }) // { id: 'release', name: 'Release' }
 * ```
 */
export function buildWorkflowContext(node: WorkflowContext): WorkflowContext {
	return Object.freeze({
		id: node.id,
		name: node.name,
		...(node.description === undefined ? {} : { description: node.description }),
	})
}

/**
 * Builds the frozen {@link PhaseContext} of a phase node under its workflow.
 *
 * @param workflow - The parent workflow context
 * @param node - The phase node
 * @returns The context carrying the workflow lineage
 *
 * @example
 * ```ts
 * buildPhaseContext({ id: 'release', name: 'Release' }, { id: 'build', name: 'Build' }).workflow.id // 'release'
 * ```
 */
export function buildPhaseContext(workflow: WorkflowContext, node: WorkflowContext): PhaseContext {
	return Object.freeze({ ...buildWorkflowContext(node), workflow: buildWorkflowContext(workflow) })
}

/**
 * Builds the frozen {@link TaskContext} of a task node under its phase.
 *
 * @param phase - The parent phase context, which carries the workflow lineage
 * @param node - The task node
 * @returns The context carrying the phase and the workflow lineage
 *
 * @example
 * ```ts
 * buildTaskContext(phaseContext, { id: 'compile', name: 'Compile' }).phase.workflow.id // 'release'
 * ```
 */
export function buildTaskContext(phase: PhaseContext, node: WorkflowContext): TaskContext {
	return Object.freeze({
		...buildWorkflowContext(node),
		phase: buildPhaseContext(phase.workflow, phase),
	})
}

/**
 * Projects a {@link WorkflowDefinition} to the all-`pending` {@link WorkflowSnapshot} a fresh tree
 * builds from, at sequence `0`.
 *
 * @remarks
 * Every phase records the effective `bail` it runs under, its own `bail` or else the workflow
 * `bail`; `concurrency`, `behavior`, `retries`, and `timeout` carry over when present. The
 * snapshot shares no object with the definition.
 *
 * @param definition - The admitted definition
 * @param now - The time in milliseconds since the epoch that stamps `created` and `updated`
 * @param bail - The effective workflow failure policy. Default: the definition `bail`, else
 * `DEFAULT_BAIL`
 * @returns The fresh snapshot
 *
 * @example
 * ```ts
 * definitionToSnapshot({ id: 'release', name: 'Release', phases: [] }, 0).sequence // 0
 * ```
 */
export function definitionToSnapshot(
	definition: WorkflowDefinition,
	now: number,
	bail: boolean = definition.bail ?? DEFAULT_BAIL,
): WorkflowSnapshot {
	return {
		id: definition.id,
		name: definition.name,
		...(definition.description === undefined ? {} : { description: definition.description }),
		status: 'pending',
		bail,
		paused: false,
		phases: definition.phases.map((phase) => phaseDefinitionToSnapshot(phase, bail)),
		sequence: 0,
		created: now,
		updated: now,
	}
}

/**
 * Projects a {@link PhaseDefinition} to its all-`pending` {@link PhaseSnapshot}.
 *
 * @param definition - The admitted phase definition
 * @param bail - The workflow failure policy the phase inherits when it declares none
 * @returns The fresh phase snapshot
 *
 * @example
 * ```ts
 * phaseDefinitionToSnapshot({ id: 'test', name: 'Test', tasks: [] }, true).bail // true
 * ```
 */
export function phaseDefinitionToSnapshot(
	definition: PhaseDefinition,
	bail: boolean,
): PhaseSnapshot {
	return {
		id: definition.id,
		name: definition.name,
		...(definition.description === undefined ? {} : { description: definition.description }),
		status: 'pending',
		bail: definition.bail ?? bail,
		...(definition.concurrency === undefined ? {} : { concurrency: definition.concurrency }),
		tasks: definition.tasks.map((task) => taskDefinitionToSnapshot(task)),
	}
}

/**
 * Projects a {@link TaskDefinition} to its fresh `pending` {@link TaskSnapshot} with empty metadata
 * and no attempt consumed.
 *
 * @param definition - The admitted task definition
 * @returns The fresh task snapshot
 *
 * @example
 * ```ts
 * taskDefinitionToSnapshot({ id: 'lint', name: 'Lint' }).attempts // 0
 * ```
 */
export function taskDefinitionToSnapshot(definition: TaskDefinition): TaskSnapshot {
	return {
		id: definition.id,
		name: definition.name,
		...(definition.description === undefined ? {} : { description: definition.description }),
		status: 'pending',
		metadata: {},
		attempts: 0,
		...(definition.behavior === undefined ? {} : { behavior: definition.behavior }),
		...(definition.retries === undefined ? {} : { retries: definition.retries }),
		...(definition.timeout === undefined ? {} : { timeout: definition.timeout }),
	}
}

/**
 * Names the first phase, and the first task within it, that fails its snapshot guard.
 *
 * @param value - The snapshot a guard refused, unchecked
 * @returns The `phase` and `task` ids it could read, or `undefined` when every phase passes or the
 * value cannot be read
 *
 * @example
 * ```ts
 * scanSnapshotContext(refused) // { phase: 'build', task: 'compile' }
 * ```
 */
export function scanSnapshotContext(value: unknown): Readonly<Record<string, string>> | undefined {
	const outcome = attempt(() => {
		const phases = isRecord(value) && isArray(value.phases) ? value.phases : []
		const phase = phases.find((candidate) => !isPhaseSnapshot(candidate))
		if (!isRecord(phase)) return undefined
		const tasks = isArray(phase.tasks) ? phase.tasks : []
		const task = tasks.find((candidate) => !isTaskSnapshot(candidate))
		return Object.freeze({
			...(isString(phase.id) ? { phase: phase.id } : {}),
			...(isRecord(task) && isString(task.id) ? { task: task.id } : {}),
		})
	})
	return outcome.success ? outcome.value : undefined
}

/**
 * Finds the first result whose boxed outcome is a `Failure`.
 *
 * @param results - The results to read, in positional order
 * @returns The first failed result, or `undefined` when none failed
 *
 * @example
 * ```ts
 * findFailure(workflow.results())?.task.id // the id of the first failed task
 * ```
 */
export function findFailure(results: readonly TaskResult[]): TaskResult | undefined {
	return results.find((result) => result.result?.success === false)
}

/**
 * Returns a copy of a positional list with one entry inserted.
 *
 * @typeParam T - The entry type
 * @param entries - The list, left unchanged
 * @param index - The insertion position, from `0` through the list length
 * @param entry - The entry to insert
 * @returns The new list
 *
 * @example
 * ```ts
 * insertEntry(['build', 'test'], 1, 'lint') // ['build', 'lint', 'test']
 * ```
 */
export function insertEntry<T>(entries: readonly T[], index: number, entry: T): readonly T[] {
	return entries.toSpliced(index, 0, entry)
}

/**
 * Returns a copy of a positional list with one entry moved.
 *
 * @typeParam T - The entry type
 * @param entries - The list, left unchanged
 * @param from - The position of the entry to move; an index outside the list moves nothing
 * @param to - The destination position in the list without the entry
 * @returns The new list
 *
 * @example
 * ```ts
 * moveEntry(['build', 'test', 'ship'], 0, 2) // ['test', 'ship', 'build']
 * ```
 */
export function moveEntry<T>(entries: readonly T[], from: number, to: number): readonly T[] {
	return Number.isInteger(from) && from >= 0 && from < entries.length
		? entries.toSpliced(from, 1).toSpliced(to, 0, ...entries.slice(from, from + 1))
		: [...entries]
}

// === Entities

/**
 * Checks whether a {@link LifecycleStatus} is terminal: `completed`, `failed`, `skipped`, or
 * `stopped`.
 *
 * @param status - The status of a task, a phase, or a workflow
 * @returns True if no event moves a node out of `status`; false for `pending` and `running`
 *
 * @example
 * ```ts
 * matchesTerminal('skipped') // true
 * matchesTerminal('running') // false
 * ```
 */
export function matchesTerminal(status: LifecycleStatus): boolean {
	return status !== 'pending' && status !== 'running'
}

/**
 * Folds the statuses of a phase's tasks into the {@link PhasePresence} subject
 * `STATUS_DERIVATIONS` reads.
 *
 * @remarks
 * Each flag says whether at least one task holds that state, never how many do: `started` (a
 * task left `pending`), `open` (a task is `pending` or `running`), `failed`, `stopped`, and
 * `completed`. An empty list sets no flag but `level`.
 *
 * @param statuses - The tasks' statuses, in any order
 * @returns The frozen phase presence subject
 *
 * @example
 * ```ts
 * collectPhasePresence(['completed', 'pending']).open // true
 * ```
 */
export function collectPhasePresence(statuses: readonly LifecycleStatus[]): PhasePresence {
	return Object.freeze({
		level: 'phase',
		started: statuses.some((status) => status !== 'pending'),
		open: statuses.some((status) => !matchesTerminal(status)),
		failed: statuses.includes('failed'),
		stopped: statuses.includes('stopped'),
		completed: statuses.includes('completed'),
	})
}

/**
 * Folds the statuses and effective `bail` policies of a workflow's phases into the
 * {@link WorkflowPresence} subject `STATUS_DERIVATIONS` reads.
 *
 * @remarks
 * A `failed` phase sets `halted` under `bail: true` and `completed` under `bail: false`; every
 * other flag reads the status alone: `started` (a phase left `pending`), `open` (a phase is
 * `pending` or `running`), `stopped`, and `completed`.
 *
 * @param phases - Each phase's status beside its effective `bail`, in any order
 * @returns The frozen workflow presence subject
 *
 * @example
 * ```ts
 * collectWorkflowPresence([{ status: 'failed', bail: false }]).completed // true
 * ```
 */
export function collectWorkflowPresence(phases: readonly PhaseDerivation[]): WorkflowPresence {
	return Object.freeze({
		level: 'workflow',
		halted: phases.some((phase) => phase.status === 'failed' && phase.bail),
		started: phases.some((phase) => phase.status !== 'pending'),
		open: phases.some((phase) => !matchesTerminal(phase.status)),
		stopped: phases.some((phase) => phase.status === 'stopped'),
		completed: phases.some(
			(phase) => phase.status === 'completed' || (phase.status === 'failed' && !phase.bail),
		),
	})
}

/**
 * Computes where the pending suffix of a positional list begins: the contiguous trailing run of
 * `pending` entries a structural edit can reach.
 *
 * @remarks
 * A `pending` entry that precedes a started one sits outside the suffix, so a phase with no
 * tasks that stayed `pending` while a later phase ran is never editable.
 *
 * @param statuses - The entries' statuses, in positional order
 * @returns The index of the first entry of the suffix, or the list length when the last entry
 * is not `pending`
 *
 * @example
 * ```ts
 * computeBoundary(['completed', 'pending', 'running', 'pending']) // 3
 * computeBoundary(['pending', 'pending']) // 0
 * ```
 */
export function computeBoundary(statuses: readonly LifecycleStatus[]): number {
	return statuses.findLastIndex((status) => status !== 'pending') + 1
}

/**
 * Checks whether the phases of a workflow snapshot stand in an order a run can reach.
 *
 * @remarks
 * Phases run in order, so a started phase (`running`, `completed`, or `failed`) never follows a
 * phase that still blocks the run: one with tasks that is `pending`, `running`, or `failed` under
 * `bail: true`. A forced phase, one whose `override` is in force, neither blocks nor counts as
 * started, and a phase with no tasks never blocks, because a run moves past it while it stays
 * `pending`. At most one phase is `running`.
 *
 * @param phases - The phase snapshots, in positional order
 * @returns True if the order is reachable; false otherwise
 *
 * @example
 * ```ts
 * matchesFrontier(workflow.snapshot().phases) // true
 * ```
 */
export function matchesFrontier(phases: readonly PhaseSnapshot[]): boolean {
	const blocking = phases.map(
		(phase) =>
			phase.override === undefined &&
			phase.tasks.length > 0 &&
			(phase.status === 'pending' ||
				phase.status === 'running' ||
				(phase.status === 'failed' && phase.bail)),
	)
	return (
		phases.filter((phase) => phase.status === 'running').length <= 1 &&
		phases.every(
			(phase, index) =>
				phase.override !== undefined ||
				phase.status === 'pending' ||
				phase.status === 'skipped' ||
				phase.status === 'stopped' ||
				!blocking.slice(0, index).includes(true),
		)
	)
}

/**
 * Returns the persisted form of a task failure: an `origin` of the `TASK_FAILURE_ORIGINS`
 * catalog, else `handler`, and a non-empty `message`, else `unknown failure`.
 *
 * @remarks
 * Reads each field one time, so the stored failure passes {@link isTaskFailure} whatever the
 * caller passed.
 *
 * @param error - The failure a runner reports
 * @returns The frozen normalized failure
 *
 * @example
 * ```ts
 * normalizeTaskFailure({ origin: 'timeout', message: '' }) // { origin: 'timeout', message: 'unknown failure' }
 * ```
 */
export function normalizeTaskFailure(error: TaskFailure): TaskFailure {
	const { origin, message } = error
	return Object.freeze({
		origin: TASK_FAILURE_ORIGINS.find((value) => value === origin) ?? 'handler',
		message: isString(message) && message.length > 0 ? message : 'unknown failure',
	})
}

/**
 * Builds the frozen {@link TaskResult} a task records when it settles, stamped with its full
 * lineage.
 *
 * @param context - The task context, which carries the phase and the workflow lineage
 * @param status - The status the task settled in
 * @param outcome - The boxed outcome: a `Success` for `completed`, a `Failure` for `failed`
 * @param timestamp - The time in milliseconds since the epoch the result was created
 * @returns The result carrying the `task`, `phase`, and `workflow` contexts
 *
 * @example
 * ```ts
 * buildTaskResult(task.context, 'completed', success(null), 12).phase.id // the phase id
 * ```
 */
export function buildTaskResult(
	context: TaskContext,
	status: LifecycleStatus,
	outcome: Result<JSONValue, TaskFailure>,
	timestamp: number,
): TaskResult {
	return Object.freeze({
		task: context,
		phase: context.phase,
		workflow: context.phase.workflow,
		status,
		result: outcome,
		timestamp,
	})
}

// === Generic substrate

/**
 * Wraps one `@orkestrel/queue` error that crosses the package boundary in a `SCHEDULE`
 * {@link WorkflowError}.
 *
 * @param error - The queue error a queue raised for an option, an entry, a stop, or a timeout
 * @returns The error, carrying the queue error's message, the queue error as `cause`, and the
 * queue `code` under the `context.queue` field
 *
 * @example
 * ```ts
 * wrapQueueError(new QueueError('queue is stopped', { code: 'stopped' })).context // { queue: 'stopped' }
 * ```
 */
export function wrapQueueError(error: QueueError): WorkflowError {
	return new WorkflowError(error.message, {
		code: 'SCHEDULE',
		cause: error,
		context: { queue: error.code },
	})
}

/**
 * Generates the attempt numbers of one unit, counting from 1 without end.
 *
 * @remarks
 * Each call returns an independent iterator, so one unit's reads never advance another's count.
 *
 * @returns An iterator whose successive reads yield 1, 2, 3, and so on
 *
 * @example
 * ```ts
 * const attempts = generateAttempts()
 * attempts.next().value // 1
 * attempts.next().value // 2
 * ```
 */
export function* generateAttempts(): Generator<number, never, undefined> {
	for (let count = 1; ; count += 1) yield count
}
