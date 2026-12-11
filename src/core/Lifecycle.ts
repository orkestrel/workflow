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
import {
	INTRINSICS,
	isFunction,
	isObject,
	optionalOption,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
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
import {
	computeSubjectKey,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
} from './helpers.js'

/**
 * Answers every workflow decision from the four lifecycle tables, settled once at construction.
 *
 * @remarks
 * Construction evaluates `TASK_TRANSITIONS`, `STATUS_DERIVATIONS`, `RUN_ADMISSIONS`, and
 * `ATTEMPT_SETTLEMENTS` through a logical reasoner over each table's subject domain and keeps the
 * one answer each subject meets. It throws an `INVARIANT` {@link WorkflowError} when a result is
 * not a success, when a subject meets other than one rule, or when the engine throws, carrying
 * the refusals under `context.faults` or the thrown error as `cause`. It borrows
 * `options.reason` and destroys only the engine it built. Each method then answers by lookup and
 * throws an `INVARIANT` {@link WorkflowError} for a subject outside its domain.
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
			{
				reason: optionalOption(
					(value): value is ReasonInterface =>
						isObject(value) && isFunction(INTRINSICS.reflect.read(value, 'reason')),
				),
			} satisfies OptionFieldsFor<LifecycleOptions>,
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
			this.#transitions = this.#settle(
				reason,
				TASK_TRANSITIONS,
				TRANSITION_SUBJECTS,
				ruleToTransition,
			)
			this.#derivations = this.#settle(
				reason,
				STATUS_DERIVATIONS,
				PRESENCE_SUBJECTS,
				ruleToDerivation,
			)
			this.#admissions = this.#settle(reason, RUN_ADMISSIONS, ADMISSION_SUBJECTS, ruleToAdmission)
			this.#settlements = this.#settle(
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
		return this.#find(this.#transitions, subject, 'transition')
	}

	derive(presence: PhasePresence | WorkflowPresence): DerivationResult {
		return this.#find(this.#derivations, presence, 'derive')
	}

	admit(subject: AdmissionSubject): AdmissionResult {
		return this.#find(this.#admissions, subject, 'admit')
	}

	settle(subject: SettlementSubject): SettlementResult {
		return this.#find(this.#settlements, subject, 'settle')
	}

	// Evaluates every subject once and keys each by the answer of the one rule it meets.
	#settle<TResult>(
		reason: ReasonInterface,
		definition: LogicalDefinition,
		subjects: ReadonlyArray<
			TransitionSubject | PhasePresence | WorkflowPresence | AdmissionSubject | SettlementSubject
		>,
		project: (rule: Rule) => TResult,
	): ReadonlyMap<string, TResult> {
		const answers = new Map(definition.rules.map((rule) => [rule.id, project(rule)]))
		const reads = subjects.map((subject) => {
			const result = reason.reason({ ...subject }, definition)
			const met =
				result.reasoning === 'logical'
					? result.rules.filter((rule) => rule.state === 'met').map((rule) => rule.id)
					: []
			const answer =
				met.length === 1
					? met.map((id) => answers.get(id)).find((value) => value !== undefined)
					: undefined
			return { subject, result, met, answer }
		})
		const faults = reads.filter((read) => !read.result.success || read.answer === undefined)
		if (faults.length > 0) {
			throw new WorkflowError(
				`Table ${definition.id} did not settle on ${faults.length} of ${subjects.length} subjects`,
				{
					code: 'INVARIANT',
					context: {
						definition: definition.id,
						faults: faults.map((read) => ({
							subject: read.subject,
							met: read.met,
							refusals: read.result.refusals,
							faults: read.result.faults,
						})),
					},
				},
			)
		}
		return new Map(
			reads.flatMap((read): Array<[string, TResult]> =>
				read.answer === undefined ? [] : [[computeSubjectKey(read.subject), read.answer]],
			),
		)
	}

	// Answers one subject by lookup, refusing a subject outside the settled domain.
	#find<TResult>(answers: ReadonlyMap<string, TResult>, subject: unknown, method: string): TResult {
		const answer = isObject(subject) ? answers.get(computeSubjectKey(subject)) : undefined
		if (answer === undefined) {
			throw new WorkflowError(`Lifecycle ${method} has no answer for the subject`, {
				code: 'INVARIANT',
				context: { method, subject },
			})
		}
		return answer
	}
}
