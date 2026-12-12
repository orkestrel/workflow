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
import { isReasonHolder } from './validators.js'
import {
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
	readonly #transitions: ReadonlyArray<
		readonly [readonly string[], ReadonlyMap<string, TransitionResult>]
	>
	readonly #derivations: ReadonlyArray<
		readonly [readonly string[], ReadonlyMap<string, DerivationResult>]
	>
	readonly #admissions: ReadonlyArray<
		readonly [readonly string[], ReadonlyMap<string, AdmissionResult>]
	>
	readonly #settlements: ReadonlyArray<
		readonly [readonly string[], ReadonlyMap<string, SettlementResult>]
	>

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

	// Refuses through the `findSubjectAnswer` function over no answers, so a refusal carries the sorted key's cause.
	#find<TResult>(
		tables: ReadonlyArray<readonly [readonly string[], ReadonlyMap<string, TResult>]>,
		subject: unknown,
		method: string,
	): TResult {
		const answer = isObject(subject) ? this.#match(tables, subject) : undefined
		return answer ?? findSubjectAnswer(new Map<string, TResult>(), subject, method)
	}

	// Answers nothing when a read throws; the refusal path reads the subject again for the cause.
	#match<TResult>(
		tables: ReadonlyArray<readonly [readonly string[], ReadonlyMap<string, TResult>]>,
		subject: object,
	): TResult | undefined {
		try {
			const keys = Object.keys(subject)
			for (const [fields, answers] of tables) {
				const key = this.#key(fields, keys, subject)
				if (key !== undefined) return answers.get(key)
			}
			return undefined
		} catch {
			return undefined
		}
	}

	// Keys only a subject whose own enumerable fields are the table's fields, checked before any read.
	#key(fields: readonly string[], keys: readonly string[], subject: object): string | undefined {
		if (fields.length !== keys.length) return undefined
		for (const field of fields) {
			if (!keys.includes(field)) return undefined
		}
		return this.#frame(fields, subject, 0)
	}

	// Tags each value by type and prefixes its text with its length, so no string reads as another field.
	#frame(fields: readonly string[], subject: object, index: number): string | undefined {
		const field = fields.at(index)
		if (field === undefined) return ''
		const value: unknown = INTRINSICS.reflect.read(subject, field)
		const tag =
			typeof value === 'boolean'
				? 'b'
				: typeof value === 'string'
					? 's'
					: Number.isFinite(value)
						? 'n'
						: undefined
		if (tag === undefined) return undefined
		const rest = this.#frame(fields, subject, index + 1)
		const text = String(value)
		return rest === undefined ? undefined : `${tag}${text.length}:${text}${rest}`
	}

	// Fails closed unless exactly one rule is met, so a gap or an overlap in a table never answers.
	#evaluate<TResult>(
		reason: ReasonInterface,
		definition: LogicalDefinition,
		subjects: ReadonlyArray<
			TransitionSubject | PhasePresence | WorkflowPresence | AdmissionSubject | SettlementSubject
		>,
		project: (rule: Rule) => TResult,
	): ReadonlyArray<readonly [readonly string[], ReadonlyMap<string, TResult>]> {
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
		// Each distinct field set of the catalog is one table shape, as the presence levels are.
		const shapes = new Set(subjects.map((subject) => Object.keys(subject).toSorted().join(',')))
		return [...shapes].map((shape): readonly [readonly string[], ReadonlyMap<string, TResult>] => {
			const fields = shape.split(',')
			return [
				fields,
				new Map(
					evaluations.flatMap((evaluation): Array<[string, TResult]> => {
						const key = this.#key(fields, Object.keys(evaluation.subject), evaluation.subject)
						return key === undefined || evaluation.answer === undefined
							? []
							: [[key, evaluation.answer]]
					}),
				),
			]
		})
	}
}
