import type {
	AdmissionResult,
	DerivationResult,
	SettlementResult,
	TransitionResult,
} from './types.js'
import type { Rule } from '@orkestrel/reason'
import { attempt, INTRINSICS, isObject } from '@orkestrel/contract'
import { extractConclusions } from '@orkestrel/reason'
import {
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	TASK_FAILURE_ORIGINS,
	WORKFLOW_ERROR_CODES,
} from './constants.js'
import { WorkflowError } from './errors.js'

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
 * Reads the conclusion's `to` status and its `accepted` answer, a `yes` value or a `no` value.
 *
 * @param rule - A rule concluding the `to` and `accepted` fields
 * @returns The frozen answer, carrying the rule's `id` field
 * @throws Thrown when the conclusion names no status, no `accepted` answer, or another key, as an
 * `INVARIANT` {@link WorkflowError}
 *
 * @example
 * ```ts
 * ruleToTransition(TASK_TRANSITIONS.rules[0]) // { accepted: true, to: 'running', rule: 'taskLifecycle-1' }
 * ```
 */
export function ruleToTransition(rule: Rule): TransitionResult {
	const conclusions = extractConclusions(rule.conclusion)
	const to = LIFECYCLE_STATUSES.find((status) => status === conclusions.to)
	const accepted = conclusions.accepted
	if (
		to === undefined ||
		(accepted !== 'yes' && accepted !== 'no') ||
		Object.keys(conclusions).length !== 2
	) {
		throw buildRuleError(rule, conclusions, 'transition')
	}
	return Object.freeze({ accepted: accepted === 'yes', to, rule: rule.id })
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
 * Reads the conclusion's `admitted` and `stopped` answers, each a `yes` value or a `no` value. A
 * refused run carries the `code` field it rejects with and never stops; an admitted run carries
 * no `code` field.
 *
 * @param rule - A rule concluding the `admitted` and `stopped` fields, and on a refusal the
 * `code` field
 * @returns The frozen answer, carrying the rule's `id` field
 * @throws Thrown when the conclusion breaks that shape, as an `INVARIANT` {@link WorkflowError}
 *
 * @example
 * ```ts
 * ruleToAdmission(RUN_ADMISSIONS.rules[4]) // { admitted: false, stopped: false, code: 'SCHEDULE', rule: 'runAdmission-5' }
 * ```
 */
export function ruleToAdmission(rule: Rule): AdmissionResult {
	const conclusions = extractConclusions(rule.conclusion)
	const code = WORKFLOW_ERROR_CODES.find((value) => value === conclusions.code)
	const admitted = conclusions.admitted
	const stopped = conclusions.stopped
	if (
		admitted === 'yes' &&
		(stopped === 'yes' || stopped === 'no') &&
		Object.keys(conclusions).length === 2
	) {
		return Object.freeze({ admitted: true, stopped: stopped === 'yes', rule: rule.id })
	}
	if (
		admitted === 'no' &&
		stopped === 'no' &&
		code !== undefined &&
		Object.keys(conclusions).length === 3
	) {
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
