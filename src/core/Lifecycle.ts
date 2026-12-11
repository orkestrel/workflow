import type {
	AdmissionResult,
	AdmissionSubject,
	DerivationResult,
	LifecycleInterface,
	LifecycleOptions,
	PhasePresence,
	SettlementResult,
	SettlementSubject,
	TransitionResult,
	TransitionSubject,
	WorkflowPresence,
} from './types.js'
import type { OptionFieldsFor } from '@orkestrel/contract'
import type { LogicalDefinition, ReasonInterface, Rule } from '@orkestrel/reason'
import { optionalOption, optionFaultToError, resolveOptions } from '@orkestrel/contract'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import {
	ADMISSION_SUBJECTS,
	ATTEMPT_SETTLEMENTS,
	PRESENCE_SUBJECTS,
	RUN_ADMISSIONS,
	SETTLEMENT_SUBJECTS,
	STATUS_DERIVATIONS,
	TASK_TRANSITIONS,
	TRANSITION_SUBJECTS,
} from './constants.js'
import { isWorkflowError, WorkflowError } from './errors.js'
import { isReasonHolder } from './validators.js'
import {
	computeSubjectKey,
	findSubjectAnswer,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
} from './helpers.js'

/**
 * Answers every workflow decision from the four lifecycle tables, evaluated one time at
 * construction.
 *
 * @remarks
 * Construction evaluates the `TASK_TRANSITIONS`, `STATUS_DERIVATIONS`, `RUN_ADMISSIONS`, and
 * `ATTEMPT_SETTLEMENTS` tables through a logical reasoner over each table's subject domain and
 * keeps the one answer each subject meets. The `reason` option is a borrowed engine with a
 * logical reasoner registered, which construction never destroys. Default: an engine
 * construction builds and destroys. Each method then answers by lookup.
 *
 * @param options - The {@link LifecycleOptions} bag
 * @throws Thrown when an option is malformed, when a result is not a success, when a subject
 * meets other than one rule, or when the engine throws, as an `INVARIANT` {@link WorkflowError}
 * carrying the refusals under the `context.faults` field or the thrown error as the `cause`
 * property; each method throws the same error for a subject outside its domain
 *
 * @example
 * ```ts
 * const lifecycle = new Lifecycle()
 * lifecycle.transition({ from: 'running', event: 'start', retryable: false })
 * // { accepted: false, to: 'running', rule: 'taskLifecycle-7' }
 * ```
 */
export class Lifecycle implements LifecycleInterface {
	readonly #definitions: readonly LogicalDefinition[]
	readonly #transitions: ReadonlyMap<string, TransitionResult>
	readonly #derivations: ReadonlyMap<string, DerivationResult>
	readonly #admissions: ReadonlyMap<string, AdmissionResult>
	readonly #settlements: ReadonlyMap<string, SettlementResult>

	constructor(options?: LifecycleOptions) {
		const resolved = resolveOptions(
			options,
			{ reason: optionalOption(isReasonHolder) } satisfies OptionFieldsFor<LifecycleOptions>,
			{
				door: 'Lifecycle',
				refuse: (fault) =>
					new WorkflowError('Lifecycle options are malformed', {
						code: 'INVARIANT',
						cause: optionFaultToError(fault, 'Lifecycle'),
						context: { fault },
					}),
			},
		)
		const reason =
			resolved.reason ?? createReason({ reasoners: [createLogicalReasoner()], bail: false })
		try {
			this.#transitions = this.#evaluate(
				reason,
				TASK_TRANSITIONS,
				TRANSITION_SUBJECTS,
				ruleToTransition,
			)
			this.#derivations = this.#evaluate(
				reason,
				STATUS_DERIVATIONS,
				PRESENCE_SUBJECTS,
				ruleToDerivation,
			)
			this.#admissions = this.#evaluate(reason, RUN_ADMISSIONS, ADMISSION_SUBJECTS, ruleToAdmission)
			this.#settlements = this.#evaluate(
				reason,
				ATTEMPT_SETTLEMENTS,
				SETTLEMENT_SUBJECTS,
				ruleToSettlement,
			)
		} catch (error) {
			throw isWorkflowError(error)
				? error
				: new WorkflowError('Lifecycle tables did not settle', { code: 'INVARIANT', cause: error })
		} finally {
			if (resolved.reason === undefined) reason.destroy()
		}
		this.#definitions = Object.freeze([
			TASK_TRANSITIONS,
			STATUS_DERIVATIONS,
			RUN_ADMISSIONS,
			ATTEMPT_SETTLEMENTS,
		])
	}

	get definitions(): readonly LogicalDefinition[] {
		return this.#definitions
	}

	transition(subject: TransitionSubject): TransitionResult {
		return findSubjectAnswer(this.#transitions, subject, 'transition')
	}

	derive(presence: PhasePresence | WorkflowPresence): DerivationResult {
		return findSubjectAnswer(this.#derivations, presence, 'derive')
	}

	admit(subject: AdmissionSubject): AdmissionResult {
		return findSubjectAnswer(this.#admissions, subject, 'admit')
	}

	settle(subject: SettlementSubject): SettlementResult {
		return findSubjectAnswer(this.#settlements, subject, 'settle')
	}

	// Fails closed unless exactly one rule is met, so a gap or an overlap in a table never answers.
	#evaluate<TResult>(
		reason: ReasonInterface,
		definition: LogicalDefinition,
		subjects: ReadonlyArray<
			TransitionSubject | PhasePresence | WorkflowPresence | AdmissionSubject | SettlementSubject
		>,
		project: (rule: Rule) => TResult,
	): ReadonlyMap<string, TResult> {
		const answersByRule = new Map(definition.rules.map((rule) => [rule.id, project(rule)]))
		const evaluations = subjects.map((subject) => {
			const result = reason.reason({ ...subject }, definition)
			const metRules =
				result.reasoning === 'logical'
					? result.rules.filter((rule) => rule.state === 'met').map((rule) => rule.id)
					: []
			const answer =
				metRules.length === 1
					? metRules.map((id) => answersByRule.get(id)).find((value) => value !== undefined)
					: undefined
			return { subject, result, metRules, answer }
		})
		const faults = evaluations.filter(
			(evaluation) => !evaluation.result.success || evaluation.answer === undefined,
		)
		if (faults.length > 0) {
			throw new WorkflowError(
				`Table ${definition.id} did not settle on ${faults.length} of ${subjects.length} subjects`,
				{
					code: 'INVARIANT',
					context: {
						definition: definition.id,
						faults: faults.map((evaluation) => ({
							subject: evaluation.subject,
							met: evaluation.metRules,
							refusals: evaluation.result.refusals,
							faults: evaluation.result.faults,
						})),
					},
				},
			)
		}
		return new Map(
			evaluations.flatMap((evaluation): Array<[string, TResult]> =>
				evaluation.answer === undefined
					? []
					: [[computeSubjectKey(evaluation.subject), evaluation.answer]],
			),
		)
	}
}
