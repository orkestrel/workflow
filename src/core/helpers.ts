import type {
	AdmissionResult,
	DerivationResult,
	LifecycleEvent,
	LifecycleInterface,
	LifecycleStatus,
	PhaseContext,
	PhaseDefinition,
	PhaseDerivation,
	PhaseInterface,
	PhaseOptions,
	PhasePresence,
	PhaseSnapshot,
	RunReadiness,
	SettlementResult,
	TaskContext,
	TaskDefinition,
	TaskFailure,
	TaskInterface,
	TaskResult,
	TaskSnapshot,
	TransitionResult,
	WorkflowCheckpoint,
	WorkflowContext,
	WorkflowDefinition,
	WorkflowEntry,
	WorkflowEntryEvent,
	WorkflowEntryInput,
	WorkflowEntryRow,
	WorkflowErrorCode,
	WorkflowEventMap,
	WorkflowFault,
	WorkflowInterface,
	WorkflowJournalStoreInterface,
	WorkflowPresence,
	WorkflowResult,
	WorkflowSnapshot,
	WorkflowSnapshotStoreInterface,
} from './types.js'
import type {
	AuditFault,
	ContractInterface,
	Guard,
	JSONSchema,
	Failure,
	JSONValue,
	OptionFault,
	Result,
} from '@orkestrel/contract'
import type { QueryInput } from '@orkestrel/database'
import type { PoolError } from '@orkestrel/pool'
import type { QueueError } from '@orkestrel/queue'
import type { Rule } from '@orkestrel/reason'
import {
	admitValue,
	attempt,
	cloneJSONValue,
	describeFaults,
	errorToMessage,
	failure,
	FAULT_TEXT_LIMIT,
	INTRINSICS,
	isArray,
	isBoolean,
	isJSONValue,
	isNonEmptyString,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	objectOf,
	optionalOption,
	optionFaultToError,
	pickDefined,
	preview,
	renderList,
	renderPath,
	success,
} from '@orkestrel/contract'
import { extractConclusions } from '@orkestrel/reason'
import {
	DEFAULT_BAIL,
	ENTRY_SEQUENCE_WIDTH,
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	TASK_FAILURE_ORIGINS,
	WORKFLOW_ERROR_CODES,
} from './constants.js'
import { isWorkflowError, WorkflowError } from './errors.js'
import {
	isEmitterErrorHandler,
	isEmitterHooks,
	isLifecycleEvent,
	isPhaseSnapshot,
	isSequence,
	isTaskSnapshot,
} from './validators.js'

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
 * fields under the `context` field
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
 * asserted as the `true` value for an accepted event, or the `refused` flag asserted as the `true`
 * value for a refused one.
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
 * Reads one of two shapes. A refused run asserts the `refused` flag set to the `true` value and the
 * `code` field it rejects with, and never stops. An admitted run asserts the `admitted` flag set to
 * the `true` value and exactly one of the complementary `stopped` and `dispatched` flags set to the
 * `true` value, and carries no `code` field.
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
 * @returns True if the `value` parameter holds no undeclared key; false otherwise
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
 * Checks whether two contexts carry the same `id`, `name`, and `description` fields.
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
 * `FAULT_TEXT_LIMIT` constant of the `@orkestrel/contract` package.
 *
 * @remarks
 * The repeated ids come first because no contract fault states them; the `describeFaults` text of
 * the `@orkestrel/contract` package follows, encoding caller text and naming omitted faults.
 *
 * @param subject - The value the refusal names, such as the `Workflow definition` subject
 * @param schema - The schema the value is held to
 * @param faults - The contract faults, empty when the value could not be read
 * @param duplicates - The path of each repeated id, as the `scanDuplicateIds` function returns them
 * @returns The refusal text
 *
 * @example
 * ```ts
 * describeWorkflowFaults('Workflow definition', workflowDefinitionContract.schema, [], [['phases', '1', 'id']])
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
 * Returns the path of each `id` field that repeats an earlier one among the phases of a definition,
 * the tasks of one phase, or the tasks of a phase definition.
 *
 * @remarks
 * A schema states no uniqueness, so admission runs this scan beside the contract. One task id in
 * two phases is no repeat. Total: an unreadable value yields no path.
 *
 * @param value - The workflow or phase definition to scan, unchecked
 * @returns The path of each repeated `id` field, phases first, in order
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
 * Admission is strict through the `admitValue` function: an undeclared key, a missing member, and a
 * value a lossless repair would fix all refuse. The scan reads the owned value the contract
 * admitted, so a value whose reads change admits no repeated id. The refusal carries the `faults`
 * and `duplicates` fields under the `context` field, and the contract read failure of an unreadable
 * value as the `cause` option.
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
 * const admitted = admitDefinition(workflowDefinitionContract, definition, 'SCHEDULE', 'Workflow definition')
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
 * refuse. The refusal carries the `id` and `faults` fields under the `context` field.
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
 * @returns The error, carrying the `door` parameter under the `context` field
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
 * Builds the frozen {@link WorkflowContext} of a node from its `id`, `name`, and `description`
 * fields.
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
 * builds from, at the `0` sequence.
 *
 * @remarks
 * Every phase records the effective `bail` parameter it runs under, its own `bail` parameter or
 * else the workflow `bail` parameter; the `concurrency`, `behavior`, `retries`, and `timeout`
 * fields carry over when present. The snapshot shares no object with the definition.
 *
 * @param definition - The admitted definition
 * @param now - The time in milliseconds since the epoch that stamps `created` and `updated` fields
 * @param bail - If set to the `true` value, the first failure stops the workflow; if set to the
 * `false` value, a failed task is recorded and the workflow completes. Default: the definition
 * `bail` field, else the `DEFAULT_BAIL` constant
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
 * @param bail - If set to the `true` value, the first failure stops a phase that declares no `bail`
 * field; if set to the `false` value, such a phase records a failed task and completes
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
 * @returns The `phase` and `task` ids it could read, or the `undefined` value when every phase
 * passes or the value cannot be read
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
 * Finds the first result whose boxed outcome is a `Failure` result.
 *
 * @param results - The results to read, in positional order
 * @returns The first failed result, or the `undefined` value when none failed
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
 * Returns a copy of a positional list with one entry moved.
 *
 * @typeParam T - The entry type
 * @param entries - The list, left unchanged
 * @param from - The position of the entry to move; an index outside the list moves nothing
 * @param to - The destination position in the list without the entry
 * @returns The list with the entry moved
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

/**
 * Returns a copy of a list with the entry whose `id` field matches replaced.
 *
 * @typeParam T - The entry type
 * @param entries - The list, left unchanged
 * @param entry - The entry that replaces the one with its `id` field; an `id` field absent from the
 * list replaces nothing
 * @returns The list with the entry replaced
 *
 * @example
 * ```ts
 * replaceEntry([{ id: 'build', bail: false }], { id: 'build', bail: true }) // [{ id: 'build', bail: true }]
 * ```
 */
export function replaceEntry<T extends { readonly id: string }>(
	entries: readonly T[],
	entry: T,
): readonly T[] {
	return entries.map((candidate) => (candidate.id === entry.id ? entry : candidate))
}

// === Entities

/**
 * Checks whether a {@link LifecycleStatus} is terminal: the `completed`, `failed`, `skipped`, or
 * `stopped` status.
 *
 * @param status - The status of a task, a phase, or a workflow
 * @returns True if no event moves a node out of the `status` value; false otherwise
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
 * Computes the {@link PhasePresence} subject the `STATUS_DERIVATIONS` table reads from the
 * statuses of a phase's tasks.
 *
 * @remarks
 * Each flag says whether at least one task holds that state, never how many do: the `started`
 * flag (a task left the `pending` status), the `open` flag (a task holds the `pending` or
 * `running` status), and the `failed`, `stopped`, and `completed` flags. An empty list sets no
 * flag but the `level` field.
 *
 * @param statuses - The tasks' statuses, in any order
 * @returns The frozen phase presence subject
 *
 * @example
 * ```ts
 * computePhasePresence(['completed', 'pending']).open // true
 * ```
 */
export function computePhasePresence(statuses: readonly LifecycleStatus[]): PhasePresence {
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
 * Computes the {@link WorkflowPresence} subject the `STATUS_DERIVATIONS` table reads from the
 * statuses and effective `bail` policies of a workflow's phases.
 *
 * @remarks
 * A phase in the `failed` status sets the `halted` flag under a `bail` policy of the `true` value
 * and the `completed` flag under a `bail` policy of the `false` value, so both flags read the
 * policy. The other flags read the status alone: the `started` flag (a phase left the `pending`
 * status), the `open` flag (a phase holds the `pending` or `running` status), the `stopped` flag,
 * and the `completed` flag for a phase in the `completed` status.
 *
 * @param phases - Each phase's status beside its effective `bail` policy, in any order
 * @returns The frozen workflow presence subject
 *
 * @example
 * ```ts
 * computeWorkflowPresence([{ status: 'failed', bail: false }]).completed // true
 * ```
 */
export function computeWorkflowPresence(phases: readonly PhaseDerivation[]): WorkflowPresence {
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
 * Computes the status a phase derives from its tasks' statuses through the `STATUS_DERIVATIONS`
 * table, the status the phase holds when no override is in force.
 *
 * @param statuses - The tasks' statuses, in any order
 * @param lifecycle - The evaluator whose table derives the status
 * @returns The derived phase status
 *
 * @example
 * ```ts
 * computePhaseStatus(['completed', 'pending'], createLifecycle()) // 'running'
 * ```
 */
export function computePhaseStatus(
	statuses: readonly LifecycleStatus[],
	lifecycle: LifecycleInterface,
): LifecycleStatus {
	return lifecycle.derive(computePhasePresence(statuses)).status
}

/**
 * Computes the status a workflow derives from its phases' statuses and effective `bail` policies
 * through the `STATUS_DERIVATIONS` table, the status the workflow holds when no override is in
 * force.
 *
 * @param phases - Each phase's status beside its effective `bail` policy, in any order
 * @param lifecycle - The evaluator whose table derives the status
 * @returns The derived workflow status
 *
 * @example
 * ```ts
 * computeWorkflowStatus([{ status: 'failed', bail: true }], createLifecycle()) // 'failed'
 * ```
 */
export function computeWorkflowStatus(
	phases: readonly PhaseDerivation[],
	lifecycle: LifecycleInterface,
): LifecycleStatus {
	return lifecycle.derive(computeWorkflowPresence(phases)).status
}

/**
 * Computes where the pending suffix of a positional list begins: the contiguous trailing run of
 * entries in the `pending` status that a structural edit can reach.
 *
 * @remarks
 * An entry in the `pending` status that precedes a started one sits outside the suffix, so a
 * phase with no tasks that stayed in the `pending` status while a later phase ran is never
 * editable.
 *
 * @param statuses - The entries' statuses, in positional order
 * @returns The index of the first entry of the suffix, or the list length when the last entry
 * is not in the `pending` status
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
 * Phases run in order, so a started phase (one in the `running`, `completed`, or `failed` status
 * with a task whose `attempts` count is above 0) never follows a phase that still blocks the run:
 * one with tasks in the `pending` or `running` status, or in the `failed` status under a `bail`
 * policy of the `true` value. A forced phase, one whose `override` field is in force, neither
 * blocks nor counts as started, and a phase with no tasks never blocks, because a run moves past it
 * while it stays in the `pending` status. At most one started phase holds the `running` status. A
 * phase whose task a caller forced before the phase started derives the `running` status with no
 * attempt, so it counts as started for neither rule and still blocks a later phase.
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
	const launched = phases.map((phase) => phase.tasks.some((task) => task.attempts > 0))
	return (
		phases.filter((phase, index) => launched[index] === true && phase.status === 'running')
			.length <= 1 &&
		phases.every(
			(phase, index) =>
				phase.override !== undefined ||
				launched[index] !== true ||
				phase.status === 'pending' ||
				phase.status === 'skipped' ||
				phase.status === 'stopped' ||
				!blocking.slice(0, index).includes(true),
		)
	)
}

/**
 * Returns the persisted form of a task failure: an `origin` field from the `TASK_FAILURE_ORIGINS`
 * catalog, else the `handler` origin, and a non-empty `message` field, else the `unknown failure`
 * message.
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
		message: isNonEmptyString(message) ? message : 'unknown failure',
	})
}

/**
 * Builds the {@link TaskResult} a task records when it settles, frozen at the top level and
 * stamped with its full lineage.
 *
 * @param context - The task context, which carries the phase and the workflow lineage
 * @param status - The status the task settled in
 * @param outcome - The boxed outcome: a `Success` value for the `completed` status, a `Failure`
 * value for the `failed` status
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
	status: 'completed' | 'failed',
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

/**
 * Wraps one rejection of a snapshot store in a `STORAGE` {@link WorkflowError}, so no foreign
 * store error crosses the package boundary unwrapped.
 *
 * @remarks
 * Returns a rejection that {@link isWorkflowError} accepts unchanged, such as the `RESTORE` error
 * of a corrupt row. Reads nothing from a foreign rejection, so a revoked proxy wraps whole.
 *
 * @param error - The value the store rejected with
 * @param operation - The store method that rejected
 * @param id - The workflow id the store call named
 * @returns The error, carrying the rejection as the `cause` property and the `operation` and `id`
 * values under the `context` field
 *
 * @example
 * ```ts
 * wrapSnapshotError(new Error('disk full'), 'set', 'release').context // { operation: 'set', id: 'release' }
 * ```
 */
export function wrapSnapshotError(
	error: unknown,
	operation: keyof WorkflowSnapshotStoreInterface,
	id: string,
): WorkflowError {
	if (isWorkflowError(error)) return error
	return new WorkflowError(`Snapshot store ${operation} failed for workflow ${preview(id)}`, {
		code: 'STORAGE',
		cause: error,
		context: { operation, id },
	})
}

// === Generic substrate

/**
 * Wraps one `@orkestrel/queue` error that crosses the package boundary in a {@link WorkflowError}.
 *
 * @remarks
 * A job-store failure (the `store` and `cleanup` codes) maps to the `STORAGE` code; every other
 * code, the `timeout` code included, maps to the `SCHEDULE` code.
 *
 * @param error - The queue error a queue raised for an option, an entry, a stop, a timeout, or
 * its job store
 * @returns The error, carrying the queue error's message, the queue error as the `cause` property,
 * and the queue `code` field under the `context.queue` field
 *
 * @example
 * ```ts
 * wrapQueueError(new QueueError('queue is stopped', { code: 'stopped' })).code // 'SCHEDULE'
 * wrapQueueError(new QueueError('queue entry cleanup failed', { code: 'cleanup' })).code // 'STORAGE'
 * ```
 */
export function wrapQueueError(error: QueueError): WorkflowError {
	return new WorkflowError(error.message, {
		code: error.code === 'store' || error.code === 'cleanup' ? 'STORAGE' : 'SCHEDULE',
		cause: error,
		context: { queue: error.code },
	})
}

// === Stores

/**
 * Builds the id of a journal entry: the run id, a colon, and the sequence zero-padded to the
 * `ENTRY_SEQUENCE_WIDTH` constant, so the ids of one run sort as text in sequence order.
 *
 * @param run - The run id, which is the workflow id
 * @param sequence - The entry's non-negative safe-integer sequence
 * @returns The entry id
 *
 * @example
 * ```ts
 * buildEntryId('release', 10) // 'release:0000000000000010'
 * ```
 */
export function buildEntryId(run: string, sequence: number): string {
	return `${run}:${String(sequence).padStart(ENTRY_SEQUENCE_WIDTH, '0')}`
}

/**
 * Builds the read of one run's journal rows past the `after` bound, in ascending id order.
 *
 * @remarks
 * The two `id` bounds span the run's own ids, so a driver that answers a read natively searches its
 * primary-key index from the lower bound; the `run` condition drops a row of another run whose id
 * falls inside the bounds, such as a row of the `release:1` run inside the range of the `release`
 * run.
 *
 * @param run - The run id to read
 * @param after - The `after` bound: the last sequence the caller holds, which the read skips.
 * Default: every entry of the run
 * @returns The read, as the `QueryInput` type of the `@orkestrel/database` package declares it
 *
 * @example
 * ```ts
 * buildEntryQuery('release', 4).conditions?.[0]
 * // { column: 'id', operator: 'above', values: ['release:0000000000000004'], connector: 'and' }
 * ```
 */
export function buildEntryQuery(run: string, after?: number): QueryInput {
	return {
		conditions: [
			{
				column: 'id',
				operator: after === undefined ? 'from' : 'above',
				values: [buildEntryId(run, after ?? 0)],
				connector: 'and',
			},
			{
				column: 'id',
				operator: 'to',
				values: [buildEntryId(run, Number.MAX_SAFE_INTEGER)],
				connector: 'and',
			},
			{ column: 'run', operator: 'equals', values: [run], connector: 'and' },
		],
		order: [{ column: 'id', direction: 'ascending' }],
	}
}

/**
 * Admits a value through a guard after reading it one time into an owned, deeply frozen JSON
 * copy, or refuses it with one code.
 *
 * @remarks
 * The guard judges the copy, so the result shares no object with the value and a value whose reads
 * change admits one reading only.
 *
 * @typeParam T - The type the guard narrows to
 * @param value - The value to admit, unchecked
 * @param guard - The guard the copy must pass
 * @param code - The code a refusal carries
 * @param subject - The name a refusal gives the value, such as the `Journal entry` subject
 * @returns The owned copy, or a failure carrying the clone failure as the `cause` option when the
 * value is not plain JSON data
 *
 * @example
 * ```ts
 * admitJSONValue({ id: 'release' }, isWorkflowSnapshot, 'INVARIANT', 'Workflow snapshot').success
 * // false
 * ```
 */
export function admitJSONValue<T>(
	value: unknown,
	guard: Guard<T>,
	code: WorkflowErrorCode,
	subject: string,
): Result<T, WorkflowError> {
	const owned = attempt(() => cloneJSONValue(value))
	if (!owned.success) {
		return failure(
			new WorkflowError(`${subject} is not plain JSON data`, { code, cause: owned.error }),
		)
	}
	const copy = owned.value
	if (!guard(copy)) return failure(new WorkflowError(`${subject} is malformed`, { code }))
	return success(copy)
}

/**
 * Admits a value through a guard as {@link admitJSONValue} does, returning the owned copy or
 * throwing the refusal.
 *
 * @typeParam T - The type the guard narrows to
 * @param value - The value to admit, unchecked
 * @param guard - The guard the copy must pass
 * @param code - The code a refusal carries
 * @param subject - The name a refusal gives the value, such as the `Journal entry` subject
 * @returns The owned, deeply frozen copy
 * @throws Thrown when the value is not plain JSON data or the guard rejects the copy, as a
 * {@link WorkflowError} carrying the `code` parameter
 *
 * @example
 * ```ts
 * requireJSONValue({ id: 'release' }, isWorkflowSnapshot, 'INVARIANT', 'Workflow snapshot')
 * // throws an `INVARIANT` WorkflowError: 'Workflow snapshot is malformed'
 * ```
 */
export function requireJSONValue<T>(
	value: unknown,
	guard: Guard<T>,
	code: WorkflowErrorCode,
	subject: string,
): T {
	const admitted = admitJSONValue(value, guard, code, subject)
	if (!admitted.success) throw admitted.error
	return admitted.value
}

/**
 * Finds the first key column of a journal row that disagrees with the entry its opaque column
 * holds.
 *
 * @param row - The stored row
 * @param entry - The admitted entry of that row
 * @returns The name of the first of the `id`, `run`, and `sequence` columns whose value differs
 * from the entry's field, or the `undefined` value when all three agree
 *
 * @example
 * ```ts
 * findEntryMismatch({ id: entry.id, run: 'release', sequence: 10, entry }, entry) // 'sequence'
 * ```
 */
export function findEntryMismatch(
	row: WorkflowEntryRow,
	entry: WorkflowEntry,
): Exclude<keyof WorkflowEntryRow, 'entry'> | undefined {
	if (row.id !== entry.id) return 'id'
	if (row.run !== entry.run) return 'run'
	if (row.sequence !== entry.sequence) return 'sequence'
	return undefined
}

/**
 * Checks whether a primary key of the journal table is an entry id of one run, reading the key
 * alone.
 *
 * @remarks
 * A key belongs to the run when it equals the `buildEntryId` value of the run and the sequence its
 * suffix spells, so a key of a run whose id extends this one, such as the `release:1` run beside
 * the `release` run, never matches.
 *
 * @param key - The primary key to check
 * @param run - The run id
 * @returns True if the `key` parameter is the id of an entry of the `run` parameter; false
 * otherwise
 *
 * @example
 * ```ts
 * matchesEntryKey('release:0000000000000009', 'release') // true
 * matchesEntryKey('release:1:0000000000000009', 'release') // false
 * ```
 */
export function matchesEntryKey(key: unknown, run: string): boolean {
	if (!isString(key)) return false
	const sequence = Number(key.slice(run.length + 1))
	return isSequence(sequence) && buildEntryId(run, sequence) === key
}

/**
 * Builds the `CLAIM` {@link WorkflowError} a journal store rejects with when an entry id is
 * already stored.
 *
 * @param id - The entry id another write stored first
 * @param cause - The storage refusal that reported the stored id, when one did
 * @returns The error, carrying the `id` parameter under the `context` field
 *
 * @example
 * ```ts
 * buildClaimError('release:0000000000000000').code // 'CLAIM'
 * ```
 */
export function buildClaimError(id: string, cause?: unknown): WorkflowError {
	return new WorkflowError(`Journal entry ${preview(id)} is already stored`, {
		code: 'CLAIM',
		cause,
		context: { id },
	})
}

/**
 * Wraps one rejection of a journal store's storage in a `STORAGE` {@link WorkflowError}, so no
 * foreign storage error crosses the package boundary unwrapped.
 *
 * @remarks
 * Returns a {@link WorkflowError} unchanged. Reads nothing from a foreign rejection, so the cause,
 * and its `context.retryable` field, reach the caller whole.
 *
 * @param error - The value the storage rejected with
 * @param operation - The store method that rejected
 * @param id - The entry id a `save` call names, or the run id a `load` or `remove` call names;
 * omitted for the `clear` method
 * @returns The error, carrying the rejection as the `cause` property and the `operation` and `id`
 * values under the `context` field
 *
 * @example
 * ```ts
 * wrapJournalError(new Error('disk full'), 'load', 'release').context // { operation: 'load', id: 'release' }
 * ```
 */
export function wrapJournalError(
	error: unknown,
	operation: keyof WorkflowJournalStoreInterface,
	id?: string,
): WorkflowError {
	if (isWorkflowError(error)) return error
	return new WorkflowError(
		id === undefined
			? `Journal store ${operation} failed`
			: `Journal store ${operation} failed for ${preview(id)}`,
		{
			code: 'STORAGE',
			cause: error,
			context: id === undefined ? { operation } : { operation, id },
		},
	)
}

/**
 * Returns a store method's argument when a guard accepts it, or throws the `INVARIANT`
 * {@link WorkflowError} that {@link buildArgumentError} builds.
 *
 * @typeParam T - The type the guard narrows to
 * @param value - The argument, unchecked
 * @param guard - The guard the argument must pass
 * @param door - The method the refusal names, such as the `Journal store load` method
 * @param argument - The name of the parameter
 * @param expected - What the parameter takes, such as the `a non-empty string` text
 * @returns The argument, narrowed by the guard
 * @throws Thrown when the guard rejects the argument, as an `INVARIANT` {@link WorkflowError}
 * carrying the `door` and `argument` parameters under the `context` field
 *
 * @example
 * ```ts
 * requireArgument('release', isNonEmptyString, 'Journal store load', 'run', 'a non-empty string') // 'release'
 * ```
 */
export function requireArgument<T>(
	value: unknown,
	guard: Guard<T>,
	door: string,
	argument: string,
	expected: string,
): T {
	if (!guard(value)) throw buildArgumentError(door, argument, value, expected)
	return value
}

/**
 * Builds the `INVARIANT` {@link WorkflowError} a store rejects a malformed argument with.
 *
 * @param door - The method the refusal names, such as the `Journal store load` method
 * @param argument - The name of the refused parameter
 * @param value - The refused value, previewed in the message
 * @param expected - What the parameter takes, such as the `a non-empty string` text
 * @returns The error, carrying the `door` and `argument` parameters under the `context` field
 *
 * @example
 * ```ts
 * buildArgumentError('Journal store load', 'after', -1, 'a non-negative safe integer').message
 * // 'Journal store load refused the after argument -1; send a non-negative safe integer'
 * ```
 */
export function buildArgumentError(
	door: string,
	argument: string,
	value: unknown,
	expected: string,
): WorkflowError {
	return new WorkflowError(
		`${door} refused the ${argument} argument ${preview(value)}; send ${expected}`,
		{ code: 'INVARIANT', context: { door, argument } },
	)
}

/**
 * Builds the `RESTORE` {@link WorkflowError} a database store rejects with when the database
 * refuses a stored row against the table contract.
 *
 * @param subject - The name of the store, such as the `Journal` subject
 * @param id - The run id, which is the workflow id, that the read named
 * @param cause - The database refusal, which lists the row's faults
 * @returns The error, carrying the refusal as the `cause` property and the `id` parameter under the
 * `context` field
 *
 * @example
 * ```ts
 * buildRowFaultError('Journal', 'release', refusal).code // 'RESTORE'
 * ```
 */
export function buildRowFaultError(subject: string, id: string, cause: unknown): WorkflowError {
	return new WorkflowError(`${subject} row read for ${preview(id)} fails the table contract`, {
		code: 'RESTORE',
		cause,
		context: { id },
	})
}

/**
 * Builds the `RESTORE` {@link WorkflowError} a database store rejects with when one column of a
 * row disagrees with the key the store read or with the value its opaque column holds.
 *
 * @param subject - The name of the store, such as the `Journal` subject
 * @param key - The key the store read: the row's primary key
 * @param column - The column that disagrees, such as the `run` column
 * @param value - The disagreeing value: the field of the held value that the column contradicts,
 * or the column's own value when it contradicts the key
 * @returns The error, carrying the `key`, `column`, and `value` parameters under the `context`
 * field
 *
 * @example
 * ```ts
 * buildRowMismatchError('Journal', 'release:0000000000000009', 'run', 'release:1').message
 * // 'Journal row "release:0000000000000009" disagrees on its run column with "release:1"'
 * ```
 */
export function buildRowMismatchError(
	subject: string,
	key: string,
	column: string,
	value: unknown,
): WorkflowError {
	return new WorkflowError(
		`${subject} row ${preview(key)} disagrees on its ${column} column with ${preview(value)}`,
		{ code: 'RESTORE', context: { key, column, value } },
	)
}

// === Runner

/**
 * Wraps one `@orkestrel/pool` error that crosses the package boundary in a {@link WorkflowError}.
 *
 * @remarks
 * A refused pool option, a failing `create` hook, and a failing destroy hook (the `cleanup` code)
 * map to the `SCHEDULE` code; an acquire against a destroyed pool maps to the `INVARIANT` code,
 * because a live runner never destroys its own pool before its runs settle.
 *
 * @param error - The pool error a pool raised for an option, a lease, or a teardown
 * @returns The error, carrying the pool error's message, the pool error as the `cause` property,
 * and the pool `code` field under the `context.pool` field
 *
 * @example
 * ```ts
 * wrapPoolError(new PoolError({ code: 'create' })).context // { pool: 'create' }
 * ```
 */
export function wrapPoolError(error: PoolError): WorkflowError {
	return new WorkflowError(error.message, {
		code: error.code === 'destroyed' ? 'INVARIANT' : 'SCHEDULE',
		cause: error,
		context: { pool: error.code },
	})
}

/**
 * Computes the `tree` axis the `RUN_ADMISSIONS` table reads for one workflow snapshot.
 *
 * @remarks
 * Reads in the order `destroyed`, `running`, `terminal`, `empty`, `unresolved` readinesses, then
 * the `ready` readiness. A task is unresolved when it can still run and names a `behavior` field
 * absent from the `behaviors` list; a task without a `behavior` field resolves to the `null` value.
 * A recovered tree that a crash left in the `running` status skips the `running` step, so it reads
 * the `ready` readiness unless it holds no task or an unresolved one.
 *
 * @param snapshot - The snapshot of the tree the run would enter
 * @param destroyed - If set to the `true` value, the tree can no longer run, because the workflow
 * entity or the runner is destroyed, and the readiness is the `destroyed` value; if set to the
 * `false` value, the readiness is read from the snapshot
 * @param behaviors - The registry keys the runner resolves behaviors from
 * @param recovered - If set to the `true` value, the tree was rebuilt from a journal and the
 * `running` step is skipped; if set to the `false` value, a `running` status reads the `running`
 * status. Default: the `false` value.
 * @returns The readiness of the tree
 *
 * @example
 * ```ts
 * // RELEASE_DEFINITION: a workflow definition whose one task names the `compile` behavior
 * computeRunReadiness(createWorkflow(RELEASE_DEFINITION).snapshot(), false, ['compile']) // 'ready'
 * ```
 */
export function computeRunReadiness(
	snapshot: WorkflowSnapshot,
	destroyed: boolean,
	behaviors: readonly string[],
	recovered = false,
): RunReadiness {
	if (destroyed) return 'destroyed'
	if (snapshot.status === 'running' && !recovered) return 'running'
	if (matchesTerminal(snapshot.status)) return 'terminal'
	const tasks = snapshot.phases.flatMap((phase) => phase.tasks)
	if (tasks.length === 0) return 'empty'
	const unresolved = tasks.some(
		(task) =>
			!matchesTerminal(task.status) &&
			task.behavior !== undefined &&
			!behaviors.includes(task.behavior),
	)
	return unresolved ? 'unresolved' : 'ready'
}

/**
 * Checks whether the journal write that a refusal rejected can be written again: a `STORAGE`
 * {@link WorkflowError} whose `cause` property carries a `context.retryable` field of the `true`
 * value, the shape a `DRIVER` refusal of the `@orkestrel/database` package takes.
 *
 * @remarks
 * The `helpers.ts` module sits in the logic import set, and the runner modules import no
 * `@orkestrel/database` guard, so this check reads the cause structurally. It reads the `context`
 * and `retryable` members once each, and a revoked proxy or a throwing accessor yields the `false`
 * value.
 *
 * @param error - The value a journal `save` call rejected with
 * @returns True if the refusal is a retryable storage refusal; false otherwise
 *
 * @example
 * ```ts
 * matchesRetryableRefusal(new WorkflowError('Journal store save failed', { code: 'STORAGE', cause: { context: { retryable: true } } })) // true
 * ```
 */
export function matchesRetryableRefusal(error: unknown): boolean {
	return (
		isWorkflowError(error) &&
		error.code === 'STORAGE' &&
		objectOf({ context: objectOf({ retryable: (value): value is true => value === true }) })(
			error.cause,
		)
	)
}

/**
 * Infers the durability boundary a journal entry names when its write fails.
 *
 * @remarks
 * An `execute` entry or a `restore` entry is the `initial` claim; a task `start` entry is the
 * `attempt` checkpoint; a task `stop` or `skip` entry with no `rule` field, which records a status
 * the caller forced, is the `change` checkpoint; any other lifecycle event on a task path is the
 * `settlement` checkpoint; every other entry (a gate, a forced phase or workflow status, a
 * structural edit) is the `change` checkpoint.
 *
 * @param entry - The entry whose write failed
 * @returns The checkpoint the fault names
 *
 * @example
 * ```ts
 * inferCheckpoint({ event: 'start', path: ['build', 'compile'], attempt: 1 }) // 'attempt'
 * inferCheckpoint({ event: 'skip', path: ['build', 'compile'] }) // 'change'
 * ```
 */
export function inferCheckpoint(entry: WorkflowEntryInput): WorkflowCheckpoint {
	if (entry.event === 'execute' || entry.event === 'restore') return 'initial'
	if (entry.path.length !== 2 || !isLifecycleEvent(entry.event)) return 'change'
	if (entry.event === 'start') return 'attempt'
	const forced = entry.rule === undefined && (entry.event === 'stop' || entry.event === 'skip')
	return forced ? 'change' : 'settlement'
}

/**
 * Builds the frozen {@link WorkflowFault} a failed durable write settles its run with.
 *
 * @param checkpoint - The durability boundary the failed write names
 * @param error - The value the write rejected with; its message becomes the fault `message` field
 * @param entry - The journal entry whose write failed, if the write was a journal entry; a task
 * path adds its task id under the `task` field, and its `attempt` field carries over
 * @returns The fault
 *
 * @example
 * ```ts
 * buildFault('final', new Error('disk full')) // { checkpoint: 'final', message: 'disk full' }
 * buildFault('attempt', new Error('disk full'), { event: 'start', path: ['build', 'compile'], attempt: 1 }).task // 'compile'
 * ```
 */
export function buildFault(
	checkpoint: WorkflowCheckpoint,
	error: unknown,
	entry?: WorkflowEntryInput,
): WorkflowFault {
	return Object.freeze({
		checkpoint,
		message: errorToMessage(error),
		...pickDefined({
			task: entry?.path.length === 2 ? entry.path[1] : undefined,
			attempt: entry?.attempt,
		}),
	})
}

/**
 * Builds the frozen {@link WorkflowResult} of a settled run from its tree.
 *
 * @param workflow - The tree the run settled
 * @param durable - If set to the `true` value, the run's final entry, snapshot, and job removal
 * stored; if set to the `false` value, a durable write failed; omit it for a run without storage,
 * whose result carries no `durable` or `fault` field
 * @param fault - The first durable write that failed, if one did; the function ignores it when the
 * `durable` parameter is omitted
 * @returns The result, reading the tree's status and task results at the call
 *
 * @example
 * ```ts
 * // RELEASE_TREE: a settled workflow tree whose status is `completed`
 * buildWorkflowResult(RELEASE_TREE).status // 'completed'
 * buildWorkflowResult(RELEASE_TREE, false, buildFault('final', new Error('disk full'))).durable // false
 * ```
 */
export function buildWorkflowResult(
	workflow: WorkflowInterface,
	durable?: boolean,
	fault?: WorkflowFault,
): WorkflowResult {
	return Object.freeze({
		workflow,
		status: workflow.status,
		results: workflow.results(),
		...(durable === undefined ? {} : { durable, ...pickDefined({ fault }) }),
	})
}

/**
 * Builds the `RESTORE` {@link WorkflowError} a journal entry that does not replay raises.
 *
 * @param entry - The entry the replay refuses
 * @param reason - Why the entry does not replay over the folded snapshot, naming the valid
 * candidates where the reason can
 * @returns The error, carrying the entry `id` and `event` fields under the `context` property
 *
 * @example
 * ```ts
 * // START_ENTRY: a journal `start` entry whose path names the `compile` task
 * buildReplayError(START_ENTRY, 'it names no task').code // 'RESTORE'
 * ```
 */
export function buildReplayError(entry: WorkflowEntry, reason: string): WorkflowError {
	return new WorkflowError(
		`Journal entry ${preview(entry.id)} records ${preview(entry.event)} at path ${preview(entry.path.join('/'))} and does not replay: ${reason}; remove the run's journal and snapshot rows to execute the workflow again`,
		{ code: 'RESTORE', context: { id: entry.id, event: entry.event } },
	)
}

/**
 * Builds the failure that refuses one journal entry the replay cannot fold, carrying the
 * `RESTORE` {@link WorkflowError} that {@link buildReplayError} builds.
 *
 * @param entry - The entry the replay refuses
 * @param reason - Why the entry does not replay over the folded snapshot
 * @returns The failure
 *
 * @example
 * ```ts
 * // START_ENTRY: a journal `start` entry whose path names the `compile` task
 * buildReplayFailure(START_ENTRY, 'it names no task').error.code // 'RESTORE'
 * ```
 */
export function buildReplayFailure(entry: WorkflowEntry, reason: string): Failure<WorkflowError> {
	return failure(buildReplayError(entry, reason))
}

/**
 * Checks whether a journal entry follows a snapshot's `sequence` field by one, the continuity
 * every replayed entry keeps.
 *
 * @param snapshot - The fold of every entry before this one
 * @param entry - The entry to replay
 * @returns True if the entry's `sequence` field is one past the snapshot's; false otherwise
 *
 * @example
 * ```ts
 * // OPENING_SNAPSHOT: a snapshot at sequence 0; START_ENTRY: a journal entry at sequence 1
 * matchesSequence(OPENING_SNAPSHOT, START_ENTRY) // true
 * ```
 */
export function matchesSequence(snapshot: WorkflowSnapshot, entry: WorkflowEntry): boolean {
	return entry.sequence === snapshot.sequence + 1
}

/**
 * Builds the failure that refuses a journal entry that does not follow a snapshot's `sequence`
 * field by one, naming the sequence the entry must carry.
 *
 * @param snapshot - The fold of every entry before this one
 * @param entry - The entry the {@link matchesSequence} check refused
 * @returns The failure
 *
 * @example
 * ```ts
 * // OPENING_SNAPSHOT: a snapshot at sequence 0; GAP_ENTRY: a journal entry at sequence 2
 * buildSequenceFailure(OPENING_SNAPSHOT, GAP_ENTRY).error.code // 'RESTORE'
 * ```
 */
export function buildSequenceFailure(
	snapshot: WorkflowSnapshot,
	entry: WorkflowEntry,
): Failure<WorkflowError> {
	return buildReplayFailure(
		entry,
		`it does not carry the expected sequence ${snapshot.sequence + 1}`,
	)
}

/**
 * Normalizes a workflow snapshot so each phase and the workflow hold the status their overrides
 * and children derive, as the live entities recompute it.
 *
 * @remarks
 * A phase reads its `override` field or the {@link computePhaseStatus} derivation over its tasks'
 * statuses; the workflow reads its `override` field or the {@link computeWorkflowStatus}
 * derivation over its phases' statuses and `bail` policies. A terminal workflow reads its dispatch
 * gate open.
 *
 * @param snapshot - The snapshot whose statuses can be stale
 * @param lifecycle - The evaluator the derivation reads
 * @returns The snapshot with derived statuses
 *
 * @example
 * ```ts
 * // FOLDED_SNAPSHOT: a workflow snapshot whose one task a `start` entry moved to `running`
 * normalizeSnapshot(FOLDED_SNAPSHOT, createLifecycle()).status // 'running'
 * ```
 */
export function normalizeSnapshot(
	snapshot: WorkflowSnapshot,
	lifecycle: LifecycleInterface,
): WorkflowSnapshot {
	const phases = snapshot.phases.map((phase) => ({
		...phase,
		status:
			phase.override ??
			computePhaseStatus(
				phase.tasks.map((task) => task.status),
				lifecycle,
			),
	}))
	const status =
		snapshot.override ??
		computeWorkflowStatus(
			phases.map((phase) => ({ status: phase.status, bail: phase.bail })),
			lifecycle,
		)
	return { ...snapshot, status, paused: snapshot.paused && !matchesTerminal(status), phases }
}

/**
 * Folds one non-structural journal entry into the snapshot of the entries before it, through the
 * `TASK_TRANSITIONS` table for a task event.
 *
 * @remarks
 * - A `restore` entry folds as the claim it is and changes no node.
 * - A `pause` or `resume` entry at the `path: []` value closes or opens the workflow dispatch gate.
 * - A `stop` or `skip` entry at a workflow or phase path forces that node, which must not be terminal.
 * - A task entry folds through {@link foldTaskEntry}.
 *
 * Each entry must follow the snapshot's `sequence` field by one. A structural entry (an `add`,
 * `remove`, `move`, or `update` entry) re-admits through the entity that owns the edit, so this
 * fold refuses it.
 *
 * @param snapshot - The fold of every entry before this one
 * @param entry - The entry to fold
 * @param lifecycle - The evaluator whose tables decide each move
 * @returns A success carrying the folded snapshot, or a failure carrying the `RESTORE` error
 *
 * @example
 * ```ts
 * // OPENING_SNAPSHOT: a pending workflow snapshot at sequence 0
 * // START_ENTRY: a journal `start` entry at sequence 1 whose path names one of its tasks
 * foldEntry(OPENING_SNAPSHOT, START_ENTRY, createLifecycle()).success // true
 * ```
 */
export function foldEntry(
	snapshot: WorkflowSnapshot,
	entry: WorkflowEntry,
	lifecycle: LifecycleInterface,
): Result<WorkflowSnapshot, WorkflowError> {
	if (!matchesSequence(snapshot, entry)) return buildSequenceFailure(snapshot, entry)
	const stamped = {
		...snapshot,
		sequence: entry.sequence,
		updated: Math.max(snapshot.updated, entry.timestamp),
	}
	const [phaseId, taskId] = entry.path
	if (entry.event === 'restore') return success(stamped)
	if ((entry.event === 'pause' || entry.event === 'resume') && phaseId === undefined) {
		return success({ ...stamped, paused: entry.event === 'pause' })
	}
	if (!isLifecycleEvent(entry.event)) {
		return buildReplayFailure(entry, 'the fold replays only lifecycle events as data')
	}
	const forced = entry.event === 'stop' ? 'stopped' : entry.event === 'skip' ? 'skipped' : undefined
	if (phaseId === undefined) {
		if (forced === undefined || matchesTerminal(snapshot.status)) {
			return buildReplayFailure(
				entry,
				`the workflow is ${preview(snapshot.status)}; a workflow path replays a stop or skip entry while the workflow is pending or running`,
			)
		}
		return success(normalizeSnapshot({ ...stamped, override: forced }, lifecycle))
	}
	const phase = snapshot.phases.find((candidate) => candidate.id === phaseId)
	if (phase === undefined) {
		return buildReplayFailure(
			entry,
			`it names no phase; name one of ${renderList(snapshot.phases.map((candidate) => preview(candidate.id)))}`,
		)
	}
	if (taskId === undefined) {
		if (forced === undefined || matchesTerminal(phase.status)) {
			return buildReplayFailure(
				entry,
				`the phase is ${preview(phase.status)}; a phase path replays a stop or skip entry while the phase is pending or running`,
			)
		}
		const phases = replaceEntry(stamped.phases, { ...phase, override: forced })
		return success(normalizeSnapshot({ ...stamped, phases }, lifecycle))
	}
	const task = phase.tasks.find((candidate) => candidate.id === taskId)
	if (task === undefined) {
		return buildReplayFailure(
			entry,
			`it names no task; name one of ${renderList(phase.tasks.map((candidate) => preview(candidate.id)))}`,
		)
	}
	const moved = foldTaskEntry(task, entry, lifecycle)
	if (!moved.success) return moved
	const phases = replaceEntry(stamped.phases, {
		...phase,
		tasks: replaceEntry(phase.tasks, moved.value),
	})
	return success(normalizeSnapshot({ ...stamped, phases }, lifecycle))
}

/**
 * Folds one journal entry on a task path into that task's snapshot, through the
 * `TASK_TRANSITIONS` table.
 *
 * @remarks
 * The task moves to the status the table answers. A `start` entry consumes an attempt and opens an
 * empty activity frame stamped at the entry's `timestamp` field; a `complete` entry or a `fail`
 * entry restores the stored `result` field verbatim.
 *
 * @param task - The snapshot of the task the entry's path names
 * @param entry - The entry to fold
 * @param lifecycle - The evaluator whose table decides the move
 * @returns A success carrying the folded task snapshot, or a failure carrying the `RESTORE` error
 *
 * @example
 * ```ts
 * // COMPILE_TASK: a pending task snapshot; START_ENTRY: a journal `start` entry whose path names it
 * foldTaskEntry(COMPILE_TASK, START_ENTRY, createLifecycle()).success // true
 * ```
 */
export function foldTaskEntry(
	task: TaskSnapshot,
	entry: WorkflowEntry,
	lifecycle: LifecycleInterface,
): Result<TaskSnapshot, WorkflowError> {
	if (!isLifecycleEvent(entry.event)) {
		return buildReplayFailure(entry, 'the fold replays only lifecycle events as data')
	}
	const answer = lifecycle.transition({
		from: task.status,
		event: entry.event,
		retryable: matchesRetryable(task.attempts, task.retries),
	})
	if (!answer.accepted) {
		return buildReplayFailure(
			entry,
			`TASK_TRANSITIONS rule ${answer.rule} refuses it while ${preview(task.status)}`,
		)
	}
	const settled = entry.event === 'complete' || entry.event === 'fail'
	if (settled && entry.result === undefined) {
		return buildReplayFailure(entry, 'it carries no result')
	}
	return success({
		...task,
		status: answer.to,
		...(entry.event === 'start'
			? {
					attempts: task.attempts + 1,
					activity: { operations: [], constraints: [], updated: entry.timestamp },
				}
			: {}),
		...(settled && entry.result !== undefined ? { result: entry.result } : {}),
	})
}

/**
 * Projects a {@link PhaseSnapshot} to the {@link PhaseDefinition} that rebuilds it through the
 * `phaseDefinitionToSnapshot` function, the `definition` field of a journaled phase `add` entry.
 *
 * @param snapshot - The snapshot of a phase an `add` call admitted
 * @returns The definition, carrying the phase's effective `bail` policy
 *
 * @example
 * ```ts
 * phaseSnapshotToDefinition({ id: 'test', name: 'Test', status: 'pending', bail: true, tasks: [] }).bail // true
 * ```
 */
export function phaseSnapshotToDefinition(snapshot: PhaseSnapshot): PhaseDefinition {
	return {
		id: snapshot.id,
		name: snapshot.name,
		...(snapshot.description === undefined ? {} : { description: snapshot.description }),
		tasks: snapshot.tasks.map(taskSnapshotToDefinition),
		...(snapshot.concurrency === undefined ? {} : { concurrency: snapshot.concurrency }),
		bail: snapshot.bail,
	}
}

/**
 * Projects a {@link TaskSnapshot} to the {@link TaskDefinition} that rebuilds it through the
 * `taskDefinitionToSnapshot` function, the `definition` field of a journaled task `add` entry.
 *
 * @param snapshot - The snapshot of a task an `add` call admitted
 * @returns The definition
 *
 * @example
 * ```ts
 * taskSnapshotToDefinition({ id: 'lint', name: 'Lint', status: 'pending', metadata: {}, attempts: 0 }) // { id: 'lint', name: 'Lint' }
 * ```
 */
export function taskSnapshotToDefinition(snapshot: TaskSnapshot): TaskDefinition {
	return {
		id: snapshot.id,
		name: snapshot.name,
		...(snapshot.description === undefined ? {} : { description: snapshot.description }),
		...(snapshot.behavior === undefined ? {} : { behavior: snapshot.behavior }),
		...(snapshot.retries === undefined ? {} : { retries: snapshot.retries }),
		...(snapshot.timeout === undefined ? {} : { timeout: snapshot.timeout }),
	}
}

/**
 * Checks whether the run `timeout` parameter and every bound of a node that can still run are in
 * range, the `valid` axis the `RUN_ADMISSIONS` table reads.
 *
 * @remarks
 * A millisecond bound is an integer from 1 through the `limit` value; a task `retries` field is a
 * non-negative safe integer; a phase `concurrency` field is a positive safe integer. An omitted
 * bound is in range. Terminal phases and tasks are not read.
 *
 * @param snapshot - The snapshot of the tree the run would enter
 * @param timeout - The run deadline in milliseconds, or the `undefined` value for none
 * @param limit - The largest millisecond bound the timer substrate admits, the `MAX_TIMEOUT_MS`
 * constant
 * @returns True if every read bound is in range; false otherwise
 *
 * @example
 * ```ts
 * // RELEASE_DEFINITION: a workflow definition whose bounds are all in range
 * matchesRunBounds(createWorkflow(RELEASE_DEFINITION).snapshot(), 0, MAX_TIMEOUT_MS) // false
 * ```
 */
export function matchesRunBounds(
	snapshot: WorkflowSnapshot,
	timeout: number | undefined,
	limit: number,
): boolean {
	const phases = snapshot.phases.filter((phase) => !matchesTerminal(phase.status))
	const tasks = phases
		.flatMap((phase) => phase.tasks)
		.filter((task) => !matchesTerminal(task.status))
	const durations = [timeout, ...tasks.map((task) => task.timeout)]
	return (
		durations.every(
			(duration) =>
				duration === undefined || (isSafeInteger(duration) && duration >= 1 && duration <= limit),
		) &&
		tasks.every(
			(task) => task.retries === undefined || (isSafeInteger(task.retries) && task.retries >= 0),
		) &&
		phases.every(
			(phase) =>
				phase.concurrency === undefined ||
				(isSafeInteger(phase.concurrency) && phase.concurrency >= 1),
		)
	)
}

/**
 * Checks whether a task that consumed `attempts` parameter launches can launch again, the
 * `retryable` flag the `ATTEMPT_SETTLEMENTS` table reads.
 *
 * @param attempts - The launches the task already consumed
 * @param retries - The extra attempts after the first, or the `undefined` value for none
 * @returns True if the `attempts` count is below the `retries` count plus 1; false otherwise
 *
 * @example
 * ```ts
 * matchesRetryable(2, 2) // true
 * matchesRetryable(3, 2) // false
 * ```
 */
export function matchesRetryable(attempts: number, retries: number | undefined): boolean {
	return attempts < (retries ?? 0) + 1
}

/**
 * Computes the event that settles a `pending` task no attempt holds when its run or phase ends:
 * the `stop` event under a stopped workflow or phase, else the `skip` event.
 *
 * @param workflowStatus - The workflow status when the task is settled
 * @param phaseStatus - The status of the task's phase when the task is settled
 * @returns The `stop` event or the `skip` event
 *
 * @example
 * ```ts
 * computeSweepEvent('stopped', 'running') // 'stop'
 * computeSweepEvent('running', 'completed') // 'skip'
 * ```
 */
export function computeSweepEvent(
	workflowStatus: LifecycleStatus,
	phaseStatus: LifecycleStatus,
): Extract<LifecycleEvent, 'stop' | 'skip'> {
	return workflowStatus === 'stopped' || phaseStatus === 'stopped' ? 'stop' : 'skip'
}

/**
 * Computes the journal path of one task: its phase id, then its own id.
 *
 * @param task - The task whose path to compute
 * @returns The two-segment path
 *
 * @example
 * ```ts
 * computeTaskPath({ id: 'compile', phase: { id: 'build' } }) // ['build', 'compile']
 * ```
 */
export function computeTaskPath(task: {
	readonly id: string
	readonly phase: { readonly id: string }
}): readonly [string, string] {
	return [task.phase.id, task.id]
}

/**
 * Computes the journal path of one phase or task: a phase id alone, or a task's phase id and then
 * its own id.
 *
 * @param node - The phase or the task whose path to compute
 * @returns The one-segment path of a phase or the two-segment path of a task
 *
 * @example
 * ```ts
 * // BUILD_PHASE: a live phase whose id is `build` and that holds the `compile` task
 * computeNodePath(BUILD_PHASE) // ['build']
 * computeNodePath(BUILD_PHASE.task('compile')) // ['build', 'compile']
 * ```
 */
export function computeNodePath(
	node: PhaseInterface | TaskInterface,
): readonly [string] | readonly [string, string] {
	return 'tasks' in node ? [node.id] : computeTaskPath(node)
}

/**
 * Collects the tasks of a list of phases, in phase order and then task order.
 *
 * @param phases - The phases whose tasks to collect
 * @returns The tasks
 *
 * @example
 * ```ts
 * // RELEASE_TREE: a live workflow tree whose `build` phase holds `compile` and whose `ship` phase holds `upload`
 * collectTasks(RELEASE_TREE.phases.phases()).map((task) => task.id) // ['compile', 'upload']
 * ```
 */
export function collectTasks(phases: readonly PhaseInterface[]): readonly TaskInterface[] {
	return phases.flatMap((phase) => phase.tasks.tasks())
}

/**
 * Checks whether a journal event is a structural edit: an `add`, `remove`, `move`, or `update`
 * event, which replays through the entity that owns the edit rather than through the fold.
 *
 * @param event - The journal event to check
 * @returns True if the `event` parameter is a structural edit; false otherwise
 *
 * @example
 * ```ts
 * matchesStructural('move') // true
 * matchesStructural('start') // false
 * ```
 */
export function matchesStructural(event: WorkflowEntryEvent): boolean {
	return event === 'add' || event === 'remove' || event === 'move' || event === 'update'
}

/**
 * Computes where a recovered run's replay begins: the base snapshot and the journal entries to
 * fold over it.
 *
 * @remarks
 * A snapshot cache is the base at its own `sequence` field, and every loaded entry replays over
 * it. Without a cache, an opening `execute` entry at sequence 0 carries the base snapshot, and the
 * entries after it replay.
 *
 * @param cached - The run's snapshot cache, or the `undefined` value when it holds none
 * @param entries - The journal entries past the cache's sequence, or the whole journal without a
 * cache
 * @returns The base snapshot beside the entries to replay, or the `undefined` value when no cache
 * and no opening entry exist
 *
 * @example
 * ```ts
 * // OPENING_ENTRY: the opening `execute` entry of a run, at sequence 0
 * computeReplayBase(undefined, [OPENING_ENTRY])?.[1] // []
 * computeReplayBase(undefined, []) // undefined
 * ```
 */
export function computeReplayBase(
	cached: WorkflowSnapshot | undefined,
	entries: readonly WorkflowEntry[],
): readonly [WorkflowSnapshot, readonly WorkflowEntry[]] | undefined {
	if (cached !== undefined) return [cached, entries]
	const [opening, ...rest] = entries
	if (opening?.event !== 'execute' || opening.sequence !== 0 || opening.snapshot === undefined) {
		return undefined
	}
	return [{ ...opening.snapshot, sequence: 0 }, rest]
}

/**
 * Admits the value a task handler returned as the task's plain JSON result.
 *
 * @param value - The value the handler returned or resolved
 * @param task - The id of the task whose handler returned the value
 * @param ordinal - The one-based attempt whose handler returned the value
 * @returns The value, or a `MUTATION` {@link WorkflowError} failure naming the task and the
 * attempt when the value is not plain JSON data
 *
 * @example
 * ```ts
 * admitHandlerValue({ artifact: 'build.tar' }, 'compile', 1).success // true
 * admitHandlerValue(() => 'build.tar', 'compile', 1).success // false
 * ```
 */
export function admitHandlerValue(
	value: unknown,
	task: string,
	ordinal: number,
): Result<JSONValue, WorkflowError> {
	if (isJSONValue(value)) return success(value)
	return failure(
		new WorkflowError(
			`Handler of task ${preview(task)} returned ${preview(value)} on attempt ${ordinal}, which is not plain JSON data; return a JSON value (null, a boolean, a finite number, a string, an array, or a plain record)`,
			{ code: 'MUTATION', context: { task, attempt: ordinal } },
		),
	)
}

/**
 * Returns the promise a successful synchronous call produced, or a promise rejected with the error
 * a failed call threw, so a synchronous throw and a rejection reach one handler.
 *
 * @typeParam T - The value the promise resolves to
 * @param result - The outcome of the synchronous call, as the `attempt` function of the
 * `@orkestrel/contract` package reports it
 * @returns The produced promise, or a rejected promise carrying the thrown error
 *
 * @example
 * ```ts
 * await rejectFailure(attempt(() => Promise.resolve(7))) // 7
 * ```
 */
export function rejectFailure<T>(result: Result<Promise<T>, unknown>): Promise<T> {
	return result.success ? result.value : Promise.reject(result.error)
}

/**
 * Builds the option fields a workflow tree resolves from its construction options: the `on` and
 * `error` emitter fields, the `bail` policy, the per-phase `phases` bags, and the `silence` window.
 *
 * @remarks
 * A hook or a handler carries no checkable signature beyond callability, and the tree admits each
 * nested `phases` bag itself, so those fields check the outer shape only.
 *
 * @param silence - The guard a `silence` window passes, the `is` method of the `silenceContract`
 * function
 * @returns The five optional option fields
 *
 * @example
 * ```ts
 * resolveOptionFields({ bail: true }, buildWorkflowOptionFields(silenceContract.is)).bail // true
 * ```
 */
export function buildWorkflowOptionFields(silence: Guard<number>) {
	return {
		on: optionalOption(isEmitterHooks<WorkflowEventMap>),
		bail: optionalOption(isBoolean),
		error: optionalOption(isEmitterErrorHandler),
		phases: optionalOption((value): value is Readonly<Record<string, PhaseOptions>> =>
			isRecord(value),
		),
		silence: optionalOption(silence),
	}
}
