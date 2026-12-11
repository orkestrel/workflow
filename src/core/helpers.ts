import type {
	AdmissionResult,
	DerivationResult,
	SettlementResult,
	TransitionResult,
} from './types.js'
import type { Rule } from '@orkestrel/reason'
import { extractConclusions } from '@orkestrel/reason'
import {
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	TASK_FAILURE_ORIGINS,
	WORKFLOW_ERROR_CODES,
} from './constants.js'
import { WorkflowError } from './errors.js'

/**
 * Computes the lookup key of one lifecycle subject from its own enumerable fields.
 *
 * @remarks
 * Fields serialize in sorted key order, so two subjects with equal fields share one key whatever
 * order their properties were written in. A field of another type yields another key.
 *
 * @param subject - A transition, presence, admission, or settlement subject
 * @returns The subject's fields as JSON text in sorted key order
 *
 * @example
 * ```ts
 * computeSubjectKey({ from: 'pending', event: 'start', retryable: true })
 * // '{"event":"start","from":"pending","retryable":true}'
 * ```
 */
export function computeSubjectKey(subject: object): string {
	return JSON.stringify(subject, Object.keys(subject).toSorted())
}

/**
 * Projects a `TASK_TRANSITIONS` rule into the {@link TransitionResult} it answers.
 *
 * @remarks
 * Reads the conclusion's `to` status and its `decision`, `accepted` or `refused`.
 *
 * @param rule - A rule concluding `to` and `decision`
 * @returns The frozen answer, carrying the rule's `id`
 * @throws Thrown when the conclusion names no status, no decision, or another key, as an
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
	const decision = conclusions.decision
	if (
		to === undefined ||
		(decision !== 'accepted' && decision !== 'refused') ||
		Object.keys(conclusions).length !== 2
	) {
		throw new WorkflowError(`Rule ${rule.id} concludes no transition`, {
			code: 'INVARIANT',
			context: { rule: rule.id, conclusions },
		})
	}
	return Object.freeze({ accepted: decision === 'accepted', to, rule: rule.id })
}

/**
 * Projects a `STATUS_DERIVATIONS` rule into the {@link DerivationResult} it answers.
 *
 * @param rule - A rule concluding `status`
 * @returns The frozen answer, carrying the rule's `id`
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
		throw new WorkflowError(`Rule ${rule.id} concludes no status`, {
			code: 'INVARIANT',
			context: { rule: rule.id, conclusions },
		})
	}
	return Object.freeze({ status, rule: rule.id })
}

/**
 * Projects a `RUN_ADMISSIONS` rule into the {@link AdmissionResult} it answers.
 *
 * @remarks
 * Reads the conclusion's `admitted` and `stopped` answers, `yes` or `no`. A refused run carries
 * the `code` it rejects with and never stops; an admitted run carries no `code`.
 *
 * @param rule - A rule concluding `admitted`, `stopped`, and on a refusal `code`
 * @returns The frozen answer, carrying the rule's `id`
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
	throw new WorkflowError(`Rule ${rule.id} concludes no admission`, {
		code: 'INVARIANT',
		context: { rule: rule.id, conclusions },
	})
}

/**
 * Projects an `ATTEMPT_SETTLEMENTS` rule into the {@link SettlementResult} it answers.
 *
 * @remarks
 * Reads the conclusion's `event`; a `fail` also carries its `origin`, and no other event does.
 *
 * @param rule - A rule concluding `event`, and on a `fail` also `origin`
 * @returns The frozen answer, carrying the rule's `id`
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
	throw new WorkflowError(`Rule ${rule.id} concludes no settlement`, {
		code: 'INVARIANT',
		context: { rule: rule.id, conclusions },
	})
}
