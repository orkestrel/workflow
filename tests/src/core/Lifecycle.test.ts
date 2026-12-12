import type {
	AdmissionSubject,
	PhasePresence,
	SettlementSubject,
	TransitionSubject,
	WorkflowPresence,
} from '@src/core'
import type { LogicalDefinition, Rule } from '@orkestrel/reason'
import {
	ADMISSION_SUBJECTS,
	ATTEMPT_SETTLEMENTS,
	BOOLEAN_VALUES,
	computeSubjectKey,
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	Lifecycle,
	PRESENCE_SUBJECTS,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
	RUN_ADMISSIONS,
	SETTLEMENT_SUBJECTS,
	STATUS_DERIVATIONS,
	TASK_TRANSITIONS,
	TRANSITION_SUBJECTS,
} from '@src/core'
import { createQualificationDefinition, createQualifier, createRuling } from '@orkestrel/qualifier'
import {
	createAtom,
	createCompound,
	createLogicalDefinition,
	createLogicalReasoner,
	createReason,
	createRule,
	extractConclusions,
	isLogicalDefinition,
	isReasonError,
	matchesFrozenTree,
} from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'
import { createSubstitutedReason } from '../../setup.js'

describe('Lifecycle', () => {
	describe('definitions', () => {
		it('lists the four settled tables in decision order', () => {
			const lifecycle = new Lifecycle()
			expect(lifecycle.definitions).toStrictEqual([
				TASK_TRANSITIONS,
				STATUS_DERIVATIONS,
				RUN_ADMISSIONS,
				ATTEMPT_SETTLEMENTS,
			])
			expect(lifecycle.definitions.map((definition) => definition.id)).toStrictEqual([
				'taskLifecycle',
				'statusDerivation',
				'runAdmission',
				'attemptSettlement',
			])
		})

		it('holds each table as a deeply frozen tree', () => {
			const lifecycle = new Lifecycle()
			expect(Object.isFrozen(lifecycle.definitions)).toBe(true)
			expect(
				lifecycle.definitions.map((definition) => matchesFrozenTree(definition)),
			).toStrictEqual([true, true, true, true])
		})

		it('holds tables the `isLogicalDefinition` guard admits', () => {
			expect(
				[TASK_TRANSITIONS, STATUS_DERIVATIONS, RUN_ADMISSIONS, ATTEMPT_SETTLEMENTS].map(
					isLogicalDefinition,
				),
			).toStrictEqual([true, true, true, true])
		})

		it('holds tables the logical reasoner validates without errors or warnings', () => {
			const logical = createLogicalReasoner()
			const reason = createReason({ reasoners: [createLogicalReasoner()] })
			const { definitions } = new Lifecycle()
			expect(definitions.map((definition) => logical.validate(definition))).toStrictEqual([
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
			])
			expect(definitions.map((definition) => reason.validate(definition))).toStrictEqual([
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
			])
			reason.destroy()
		})

		it('concludes no `yes`, `no`, `true`, or `false` string and no `false` value in any rule', () => {
			const { definitions } = new Lifecycle()
			const concluded = definitions.flatMap((definition) =>
				definition.rules.flatMap((rule) =>
					Object.entries(extractConclusions(rule.conclusion)).map(([key, value]) => ({
						rule: rule.id,
						key,
						value,
					})),
				),
			)
			const offending = concluded.filter(
				({ value }) =>
					value === false ||
					value === 'yes' ||
					value === 'no' ||
					value === 'true' ||
					value === 'false',
			)
			expect(concluded).not.toHaveLength(0)
			expect(offending).toStrictEqual([])
			expect(
				[
					...new Set(concluded.filter(({ value }) => value === true).map(({ key }) => key)),
				].toSorted(),
			).toStrictEqual(['accepted', 'admitted', 'dispatched', 'refused', 'stopped'])
		})
	})

	describe('flags', () => {
		const transitionFlags = new Map(
			TASK_TRANSITIONS.rules.map((rule) => [rule.id, extractConclusions(rule.conclusion)]),
		)
		const admissionFlags = new Map(
			RUN_ADMISSIONS.rules.map((rule) => [rule.id, extractConclusions(rule.conclusion)]),
		)

		it('concludes the `accepted` flag only for an accepting rule and the `refused` flag only for a refusing rule', () => {
			const lifecycle = new Lifecycle()
			const accepting = lifecycle.transition({ from: 'pending', event: 'start', retryable: true })
			const refusing = lifecycle.transition({ from: 'failed', event: 'start', retryable: true })
			expect([accepting, refusing]).toStrictEqual([
				{ accepted: true, to: 'running', rule: 'taskLifecycle-1' },
				{ accepted: false, to: 'failed', rule: 'taskLifecycle-17' },
			])
			expect(transitionFlags.get(accepting.rule)).toStrictEqual({
				to: 'running',
				accepted: true,
			})
			expect(transitionFlags.get(refusing.rule)).toStrictEqual({
				to: 'failed',
				refused: true,
			})
		})

		it('concludes the `admitted`, `refused`, `stopped`, and `dispatched` flags one rule at a time', () => {
			const lifecycle = new Lifecycle()
			const refusing = lifecycle.admit({
				tree: 'ready',
				valid: true,
				claim: 'lost',
				aborted: false,
			})
			const stopping = lifecycle.admit({
				tree: 'ready',
				valid: true,
				claim: 'unknown',
				aborted: false,
			})
			const dispatching = lifecycle.admit({
				tree: 'ready',
				valid: true,
				claim: 'claimed',
				aborted: false,
			})
			expect([refusing, stopping, dispatching]).toStrictEqual([
				{ admitted: false, stopped: false, code: 'CLAIM', rule: 'runAdmission-7' },
				{ admitted: true, stopped: true, rule: 'runAdmission-8' },
				{ admitted: true, stopped: false, rule: 'runAdmission-10' },
			])
			expect(admissionFlags.get(refusing.rule)).toStrictEqual({
				refused: true,
				code: 'CLAIM',
			})
			expect(admissionFlags.get(stopping.rule)).toStrictEqual({
				admitted: true,
				stopped: true,
			})
			expect(admissionFlags.get(dispatching.rule)).toStrictEqual({
				admitted: true,
				dispatched: true,
			})
		})

		it.for<[string, Readonly<Record<string, unknown>>, string]>([
			['accepting', { from: 'pending', event: 'start', retryable: true }, 'acceptedRead'],
			['refusing', { from: 'failed', event: 'start', retryable: true }, 'refusedRead'],
		])(
			'projects the unfired complementary flag of an %s transition as `false` for a later `@orkestrel/qualifier` pass',
			([, subject, ruleId]) => {
				const readers = createLogicalDefinition('readers', 'Readers', [
					createRule(
						'acceptedRead',
						[
							createAtom(['qualification', 'taskLifecycle', 'accepted'], 'equals', true),
							createAtom(['qualification', 'taskLifecycle', 'refused'], 'equals', false),
						],
						createAtom('reading', 'equals', 'accepting'),
					),
					createRule(
						'refusedRead',
						[
							createAtom(['qualification', 'taskLifecycle', 'refused'], 'equals', true),
							createAtom(['qualification', 'taskLifecycle', 'accepted'], 'equals', false),
						],
						createAtom('reading', 'equals', 'refusing'),
					),
				])
				const definition = createQualificationDefinition(
					'flagReaders',
					'Flag readers',
					[TASK_TRANSITIONS, readers],
					{
						rulings: [
							createRuling('acceptedRead', 'readers', 'acceptedRead', 'condition'),
							createRuling('refusedRead', 'readers', 'refusedRead', 'condition'),
						],
					},
				)
				const qualifier = createQualifier()
				const result = qualifier.qualify(subject, definition)
				expect(result.success).toBe(true)
				expect([result.refusals, result.faults]).toStrictEqual([[], []])
				expect(
					result.findings
						.filter((finding) => finding.state === 'met')
						.map((finding) => finding.rule),
				).toStrictEqual([ruleId])
				qualifier.destroy()
			},
		)
	})

	describe('transition', () => {
		it('accepts a start on a pending task whatever its retry budget', () => {
			const lifecycle = new Lifecycle()
			expect(
				[true, false].map((retryable) =>
					lifecycle.transition({ from: 'pending', event: 'start', retryable }),
				),
			).toStrictEqual([
				{ accepted: true, to: 'running', rule: 'taskLifecycle-1' },
				{ accepted: true, to: 'running', rule: 'taskLifecycle-1' },
			])
		})

		it('accepts a retry within the budget and refuses one after it is spent', () => {
			const lifecycle = new Lifecycle()
			expect(
				[true, false].map((retryable) =>
					lifecycle.transition({ from: 'running', event: 'start', retryable }),
				),
			).toStrictEqual([
				{ accepted: true, to: 'running', rule: 'taskLifecycle-6' },
				{ accepted: false, to: 'running', rule: 'taskLifecycle-7' },
			])
		})

		it('refuses a settling event on a pending task and keeps it pending', () => {
			const lifecycle = new Lifecycle()
			expect(
				(['complete', 'fail'] as const).map((event) =>
					lifecycle.transition({ from: 'pending', event, retryable: true }),
				),
			).toStrictEqual([
				{ accepted: false, to: 'pending', rule: 'taskLifecycle-2' },
				{ accepted: false, to: 'pending', rule: 'taskLifecycle-3' },
			])
		})

		it('ends a pending task on the `skip` and `stop` events without running it', () => {
			const lifecycle = new Lifecycle()
			expect(
				(['skip', 'stop'] as const).map((event) =>
					lifecycle.transition({ from: 'pending', event, retryable: false }),
				),
			).toStrictEqual([
				{ accepted: true, to: 'skipped', rule: 'taskLifecycle-4' },
				{ accepted: true, to: 'stopped', rule: 'taskLifecycle-5' },
			])
		})

		it('settles a running task on each ending event', () => {
			const lifecycle = new Lifecycle()
			expect(
				(['complete', 'fail', 'skip', 'stop'] as const).map((event) =>
					lifecycle.transition({ from: 'running', event, retryable: false }),
				),
			).toStrictEqual([
				{ accepted: true, to: 'completed', rule: 'taskLifecycle-8' },
				{ accepted: true, to: 'failed', rule: 'taskLifecycle-9' },
				{ accepted: true, to: 'skipped', rule: 'taskLifecycle-10' },
				{ accepted: true, to: 'stopped', rule: 'taskLifecycle-11' },
			])
		})

		it('refuses every event on a terminal task and keeps its status', () => {
			const lifecycle = new Lifecycle()
			const terminal = LIFECYCLE_STATUSES.filter(
				(status) => status !== 'pending' && status !== 'running',
			)
			expect(terminal).toContain('completed')
			expect(
				terminal.flatMap((from) =>
					LIFECYCLE_EVENTS.flatMap((event) =>
						BOOLEAN_VALUES.map((retryable) => {
							const answer = lifecycle.transition({ from, event, retryable })
							return [answer.accepted, answer.to]
						}),
					),
				),
			).toStrictEqual(
				terminal.flatMap((from) =>
					LIFECYCLE_EVENTS.flatMap(() => BOOLEAN_VALUES.map(() => [false, from])),
				),
			)
		})

		it('returns equal frozen answers for subjects written in another key order', () => {
			const lifecycle = new Lifecycle()
			const first = lifecycle.transition({ from: 'running', event: 'stop', retryable: true })
			const second = lifecycle.transition({ retryable: true, event: 'stop', from: 'running' })
			expect(second).toStrictEqual(first)
			expect(Object.isFrozen(first)).toBe(true)
		})

		it.for<[string, unknown]>([
			['a `paused` `from` value', { from: 'paused', event: 'start', retryable: true }],
			['a string `retryable` value', { from: 'pending', event: 'start', retryable: 'yes' }],
			['a subject with no `retryable` field', { from: 'pending', event: 'start' }],
			[
				'a subject with an extra `origin` field',
				{ from: 'pending', event: 'start', retryable: true, origin: 'handler' },
			],
			[
				'a subject with an extra `undefined` field',
				{ from: 'pending', event: 'start', retryable: true, extra: undefined },
			],
			['a `NaN` `retryable` value', { from: 'pending', event: 'start', retryable: Number.NaN }],
			['a `null` subject', null],
			['a string subject', 'pending'],
		])('throws an `INVARIANT` error naming the method for %s', ([, subject]) => {
			const lifecycle = new Lifecycle()
			expect(() => Reflect.apply(lifecycle.transition, lifecycle, [subject])).toThrow(
				expect.objectContaining({
					name: 'WorkflowError',
					code: 'INVARIANT',
					context: { method: 'transition', subject },
				}),
			)
		})
	})

	describe('derive', () => {
		it('derives the `pending` status for a phase whose tasks never started', () => {
			const lifecycle = new Lifecycle()
			expect(
				lifecycle.derive({
					level: 'phase',
					started: false,
					open: true,
					failed: true,
					stopped: true,
					completed: true,
				}),
			).toStrictEqual({ status: 'pending', rule: 'statusDerivation-1' })
		})

		it('derives the `running` status for a started phase with an open task even after a failure', () => {
			expect(
				new Lifecycle().derive({
					level: 'phase',
					started: true,
					open: true,
					failed: true,
					stopped: false,
					completed: false,
				}),
			).toStrictEqual({ status: 'running', rule: 'statusDerivation-2' })
		})

		it('ranks the `failed`, `stopped`, `completed`, and `skipped` statuses in that order for a closed phase', () => {
			const lifecycle = new Lifecycle()
			expect(
				[
					{ failed: true, stopped: true, completed: true },
					{ failed: false, stopped: true, completed: true },
					{ failed: false, stopped: false, completed: true },
					{ failed: false, stopped: false, completed: false },
				].map((flags) =>
					lifecycle.derive({ level: 'phase', started: true, open: false, ...flags }),
				),
			).toStrictEqual([
				{ status: 'failed', rule: 'statusDerivation-3' },
				{ status: 'stopped', rule: 'statusDerivation-4' },
				{ status: 'completed', rule: 'statusDerivation-5' },
				{ status: 'skipped', rule: 'statusDerivation-6' },
			])
		})

		it('derives the `failed` status for a halted workflow whatever its other flags', () => {
			const lifecycle = new Lifecycle()
			const halted = PRESENCE_SUBJECTS.filter(
				(presence) => presence.level === 'workflow' && presence.halted,
			)
			expect(halted).not.toHaveLength(0)
			expect(halted.map((presence) => lifecycle.derive(presence))).toStrictEqual(
				halted.map(() => ({ status: 'failed', rule: 'statusDerivation-7' })),
			)
		})

		it('derives each workflow status when no phase halted', () => {
			const lifecycle = new Lifecycle()
			expect(
				[
					{ started: false, open: true, stopped: true, completed: true },
					{ started: true, open: true, stopped: true, completed: true },
					{ started: true, open: false, stopped: true, completed: true },
					{ started: true, open: false, stopped: false, completed: true },
					{ started: true, open: false, stopped: false, completed: false },
				].map((flags) => lifecycle.derive({ level: 'workflow', halted: false, ...flags })),
			).toStrictEqual([
				{ status: 'pending', rule: 'statusDerivation-8' },
				{ status: 'running', rule: 'statusDerivation-9' },
				{ status: 'stopped', rule: 'statusDerivation-10' },
				{ status: 'completed', rule: 'statusDerivation-11' },
				{ status: 'skipped', rule: 'statusDerivation-12' },
			])
		})

		it.for<[string, unknown]>([
			[
				'a phase presence with a `halted` field',
				{
					level: 'phase',
					halted: false,
					started: true,
					open: true,
					failed: false,
					stopped: false,
					completed: false,
				},
			],
			[
				'a workflow presence with no `halted` field',
				{ level: 'workflow', started: true, open: true, stopped: false, completed: false },
			],
			[
				'a presence at the `task` level',
				{ level: 'task', started: true, open: true, stopped: false, completed: false },
			],
		])('throws an `INVARIANT` error naming the method for %s', ([, presence]) => {
			const lifecycle = new Lifecycle()
			expect(() => Reflect.apply(lifecycle.derive, lifecycle, [presence])).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: { method: 'derive', subject: presence },
				}),
			)
		})
	})

	describe('admit', () => {
		it('refuses an unready tree with the `TRANSITION` code before reading its bounds or claim', () => {
			const lifecycle = new Lifecycle()
			const ruleByTree = new Map([
				['unresolved', 'runAdmission-1'],
				['running', 'runAdmission-2'],
				['terminal', 'runAdmission-3'],
				['destroyed', 'runAdmission-4'],
			])
			const unready = ADMISSION_SUBJECTS.filter((subject) => ruleByTree.has(subject.tree))
			expect(unready).not.toHaveLength(0)
			expect(unready.map((subject) => lifecycle.admit(subject))).toStrictEqual(
				unready.map((subject) => ({
					admitted: false,
					stopped: false,
					code: 'TRANSITION',
					rule: ruleByTree.get(subject.tree),
				})),
			)
		})

		it.for<[string, unknown]>([
			['a subject with no `aborted` field', { tree: 'ready', valid: true, claim: 'claimed' }],
			[
				'a subject with an unknown `tree` value',
				{ tree: 'sealed', valid: true, claim: 'claimed', aborted: false },
			],
			[
				'a subject with an `undefined` `aborted` field',
				{ tree: 'ready', valid: true, claim: 'claimed', aborted: undefined },
			],
			['a `null` subject', null],
		])('throws an `INVARIANT` error naming the method for %s', ([, subject]) => {
			const lifecycle = new Lifecycle()
			expect(() => Reflect.apply(lifecycle.admit, lifecycle, [subject])).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: { method: 'admit', subject },
				}),
			)
		})

		it('refuses an empty tree and a bound out of range with the `SCHEDULE` code', () => {
			const lifecycle = new Lifecycle()
			expect([
				lifecycle.admit({ tree: 'empty', valid: true, claim: 'claimed', aborted: false }),
				lifecycle.admit({ tree: 'ready', valid: false, claim: 'lost', aborted: false }),
			]).toStrictEqual([
				{ admitted: false, stopped: false, code: 'SCHEDULE', rule: 'runAdmission-5' },
				{ admitted: false, stopped: false, code: 'SCHEDULE', rule: 'runAdmission-6' },
			])
		})

		it('refuses a lost claim with the `CLAIM` code', () => {
			expect(
				new Lifecycle().admit({ tree: 'ready', valid: true, claim: 'lost', aborted: false }),
			).toStrictEqual({ admitted: false, stopped: false, code: 'CLAIM', rule: 'runAdmission-7' })
		})

		it('admits and stops a run on an unknown claim or an abort before dispatch', () => {
			const lifecycle = new Lifecycle()
			expect([
				lifecycle.admit({ tree: 'ready', valid: true, claim: 'unknown', aborted: false }),
				lifecycle.admit({ tree: 'ready', valid: true, claim: 'unknown', aborted: true }),
				lifecycle.admit({ tree: 'ready', valid: true, claim: 'claimed', aborted: true }),
			]).toStrictEqual([
				{ admitted: true, stopped: true, rule: 'runAdmission-8' },
				{ admitted: true, stopped: true, rule: 'runAdmission-8' },
				{ admitted: true, stopped: true, rule: 'runAdmission-9' },
			])
		})

		it('admits a claimed ready run that dispatches and carries no code', () => {
			const answer = new Lifecycle().admit({
				tree: 'ready',
				valid: true,
				claim: 'claimed',
				aborted: false,
			})
			expect(answer).toStrictEqual({ admitted: true, stopped: false, rule: 'runAdmission-10' })
			expect('code' in answer).toBe(false)
		})
	})

	describe('settle', () => {
		it('stops an aborted attempt ahead of an expiry and a rejection', () => {
			const lifecycle = new Lifecycle()
			const aborted = SETTLEMENT_SUBJECTS.filter((subject) => subject.aborted)
			expect(aborted).not.toHaveLength(0)
			expect(aborted.map((subject) => lifecycle.settle(subject))).toStrictEqual(
				aborted.map(() => ({ event: 'stop', rule: 'attemptSettlement-1' })),
			)
		})

		it('retries an expired attempt within the budget and fails it with the timeout origin after', () => {
			const lifecycle = new Lifecycle()
			expect(
				[true, false].map((retryable) =>
					lifecycle.settle({ aborted: false, expired: true, rejected: true, retryable }),
				),
			).toStrictEqual([
				{ event: 'start', rule: 'attemptSettlement-2' },
				{ event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' },
			])
		})

		it('retries a rejected attempt within the budget and fails it with the handler origin after', () => {
			const lifecycle = new Lifecycle()
			expect(
				[true, false].map((retryable) =>
					lifecycle.settle({ aborted: false, expired: false, rejected: true, retryable }),
				),
			).toStrictEqual([
				{ event: 'start', rule: 'attemptSettlement-4' },
				{ event: 'fail', origin: 'handler', rule: 'attemptSettlement-5' },
			])
		})

		it('completes an attempt that ended without abort, expiry, or rejection', () => {
			const lifecycle = new Lifecycle()
			const answers = [true, false].map((retryable) =>
				lifecycle.settle({ aborted: false, expired: false, rejected: false, retryable }),
			)
			expect(answers).toStrictEqual([
				{ event: 'complete', rule: 'attemptSettlement-6' },
				{ event: 'complete', rule: 'attemptSettlement-6' },
			])
			expect(answers.map((answer) => 'origin' in answer)).toStrictEqual([false, false])
		})

		it('throws an `INVARIANT` error naming the method for a settlement subject missing a flag', () => {
			const lifecycle = new Lifecycle()
			const subject = { aborted: false, expired: false, rejected: false }
			expect(() => Reflect.apply(lifecycle.settle, lifecycle, [subject])).toThrow(
				expect.objectContaining({ code: 'INVARIANT', context: { method: 'settle', subject } }),
			)
		})
	})

	describe('lookup', () => {
		const failure = new Error('unreadable')

		it.for<
			[
				string,
				LogicalDefinition,
				ReadonlyArray<
					| TransitionSubject
					| PhasePresence
					| WorkflowPresence
					| AdmissionSubject
					| SettlementSubject
				>,
				(rule: Rule) => unknown,
				(lifecycle: Lifecycle, subject: unknown) => unknown,
			]
		>([
			[
				'transition',
				TASK_TRANSITIONS,
				TRANSITION_SUBJECTS,
				ruleToTransition,
				(lifecycle, subject) => Reflect.apply(lifecycle.transition, lifecycle, [subject]),
			],
			[
				'derive',
				STATUS_DERIVATIONS,
				PRESENCE_SUBJECTS,
				ruleToDerivation,
				(lifecycle, subject) => Reflect.apply(lifecycle.derive, lifecycle, [subject]),
			],
			[
				'admit',
				RUN_ADMISSIONS,
				ADMISSION_SUBJECTS,
				ruleToAdmission,
				(lifecycle, subject) => Reflect.apply(lifecycle.admit, lifecycle, [subject]),
			],
			[
				'settle',
				ATTEMPT_SETTLEMENTS,
				SETTLEMENT_SUBJECTS,
				ruleToSettlement,
				(lifecycle, subject) => Reflect.apply(lifecycle.settle, lifecycle, [subject]),
			],
		])(
			'answers every `%s` catalog subject in its declared and reversed key order as a sorted-key oracle answers it',
			([, definition, subjects, project, call]) => {
				const reason = createReason({ reasoners: [createLogicalReasoner()], bail: false })
				const projected = new Map(definition.rules.map((rule) => [rule.id, project(rule)]))
				const oracle = new Map(
					subjects.map((subject) => {
						const result = reason.reason({ ...subject }, definition)
						const met =
							result.reasoning === 'logical'
								? result.rules.filter((rule) => rule.state === 'met').map((rule) => rule.id)
								: []
						return [
							computeSubjectKey(subject),
							met.length === 1
								? met.map((id) => projected.get(id)).find((answer) => answer !== undefined)
								: undefined,
						]
					}),
				)
				reason.destroy()
				const lifecycle = new Lifecycle()
				const orders = subjects.flatMap((subject) => [
					subject,
					Object.fromEntries(Object.entries({ ...subject }).toReversed()),
				])
				expect(oracle.size).toBe(subjects.length)
				expect([...oracle.values()].filter((answer) => answer === undefined)).toStrictEqual([])
				expect(orders.map((subject) => Object.keys(subject))).not.toStrictEqual(
					subjects.flatMap((subject) => [Object.keys(subject), Object.keys(subject)]),
				)
				expect(orders.map((subject) => call(lifecycle, subject))).toStrictEqual(
					orders.map((subject) => oracle.get(computeSubjectKey(subject))),
				)
			},
		)

		it.for<[string, string, string, unknown, unknown]>(
			[
				{
					name: '`transition`',
					method: 'transition',
					base: { from: 'pending', event: 'start', retryable: true },
					flag: 'retryable',
					text: ['from'],
				},
				{
					name: '`derive` on a phase presence',
					method: 'derive',
					base: {
						level: 'phase',
						started: true,
						open: false,
						failed: true,
						stopped: false,
						completed: false,
					},
					flag: 'started',
					text: ['level'],
				},
				{
					name: '`derive` on a workflow presence',
					method: 'derive',
					base: {
						level: 'workflow',
						halted: false,
						started: true,
						open: false,
						stopped: false,
						completed: true,
					},
					flag: 'halted',
					text: ['level'],
				},
				{
					name: '`admit`',
					method: 'admit',
					base: { tree: 'ready', valid: true, claim: 'claimed', aborted: false },
					flag: 'valid',
					text: ['tree'],
				},
				{
					name: '`settle`',
					method: 'settle',
					base: { aborted: false, expired: true, rejected: false, retryable: false },
					flag: 'retryable',
					text: [],
				},
			].flatMap(
				({ name, method, base, flag, text }): Array<[string, string, string, unknown, unknown]> => {
					const rest = Object.fromEntries(Object.entries(base).filter(([key]) => key !== flag))
					const unflat = expect.objectContaining({
						cause: expect.objectContaining({
							name: 'WorkflowError',
							code: 'INVARIANT',
							message: 'Subject fields hold no boolean, string, or finite number',
							context: { fields: [flag] },
						}),
					})
					const none = expect.not.objectContaining({ cause: expect.anything() })
					return [
						[name, 'a missing field', method, rest, none],
						[name, 'an extra field', method, { ...base, extra: true }, none],
						[
							name,
							"a boolean field written as the string 'true'",
							method,
							{ ...base, [flag]: 'true' },
							none,
						],
						...text.map((field): [string, string, string, unknown, unknown] => [
							name,
							'a string field written as the boolean `true`',
							method,
							{ ...base, [field]: true },
							none,
						]),
						[name, 'a `NaN` value', method, { ...base, [flag]: Number.NaN }, unflat],
						[name, 'a function value', method, { ...base, [flag]: Boolean }, unflat],
						[name, 'a `null` value', method, { ...base, [flag]: null }, unflat],
						[
							name,
							'a field set only on the prototype',
							method,
							Object.assign(Object.create({ [flag]: true }), rest),
							none,
						],
						[
							name,
							'a field set only on the prototype beside an extra own field',
							method,
							Object.assign(Object.create({ [flag]: true }), rest, { extra: true }),
							none,
						],
						[
							name,
							'a non-enumerable own field',
							method,
							Object.defineProperty({ ...rest }, flag, { value: true, enumerable: false }),
							none,
						],
						[
							name,
							'a non-enumerable own field beside an extra own field',
							method,
							Object.defineProperty({ ...rest, extra: true }, flag, {
								value: true,
								enumerable: false,
							}),
							none,
						],
						[
							name,
							'a getter that throws',
							method,
							Object.defineProperty({ ...rest }, flag, {
								enumerable: true,
								get: () => {
									throw failure
								},
							}),
							expect.objectContaining({
								cause: expect.objectContaining({
									name: 'WorkflowError',
									code: 'INVARIANT',
									message: 'Subject fields cannot be read',
									cause: failure,
								}),
							}),
						],
						[name, 'a non-object subject', method, JSON.stringify(base), none],
					]
				},
			),
		)('throws the sorted-key `INVARIANT` error from %s for %s', ([, , method, subject, cause]) => {
			const lifecycle = new Lifecycle()
			expect(() => Reflect.apply(Reflect.get(lifecycle, method), lifecycle, [subject])).toThrow(
				expect.objectContaining({
					name: 'WorkflowError',
					code: 'INVARIANT',
					message: `Lifecycle ${method} has no answer for the subject`,
					context: { method, subject },
				}),
			)
			expect(() => Reflect.apply(Reflect.get(lifecycle, method), lifecycle, [subject])).toThrow(
				cause,
			)
		})

		it.for<[string, unknown, PhasePresence | WorkflowPresence]>([
			[
				'a phase presence whose `level` value names the workflow level',
				{
					level: 'workflow',
					started: true,
					open: false,
					failed: true,
					stopped: false,
					completed: false,
				},
				{
					level: 'phase',
					started: true,
					open: false,
					failed: true,
					stopped: false,
					completed: false,
				},
			],
			[
				'a workflow presence whose `level` value names the phase level',
				{
					level: 'phase',
					halted: false,
					started: true,
					open: false,
					stopped: false,
					completed: true,
				},
				{
					level: 'workflow',
					halted: false,
					started: true,
					open: false,
					stopped: false,
					completed: true,
				},
			],
		])(
			'throws the sorted-key `INVARIANT` error from `derive` for %s and answers its catalog twin',
			([, subject, twin]) => {
				const lifecycle = new Lifecycle()
				expect(PRESENCE_SUBJECTS).toContainEqual(twin)
				expect(lifecycle.derive(twin)).toHaveProperty('status')
				expect(() => Reflect.apply(lifecycle.derive, lifecycle, [subject])).toThrow(
					expect.objectContaining({
						name: 'WorkflowError',
						code: 'INVARIANT',
						message: 'Lifecycle derive has no answer for the subject',
						context: { method: 'derive', subject },
					}),
				)
				expect(() => Reflect.apply(lifecycle.derive, lifecycle, [subject])).toThrow(
					expect.not.objectContaining({ cause: expect.anything() }),
				)
			},
		)

		it.for<[string, unknown, TransitionSubject]>([
			[
				'an empty `event` value beside a `from` value that carries the rest of the `start` value',
				{ from: 'tartspending', event: '', retryable: true },
				{ from: 'pending', event: 'start', retryable: true },
			],
			[
				'an `event` value that carries the opening letter of the `stopped` value',
				{ from: 'topped', event: 'stops', retryable: false },
				{ from: 'stopped', event: 'stop', retryable: false },
			],
		])(
			'throws the sorted-key `INVARIANT` error from `transition` for %s and answers the catalog subject it splits',
			([, subject, twin]) => {
				const lifecycle = new Lifecycle()
				expect(TRANSITION_SUBJECTS).toContainEqual(twin)
				expect(lifecycle.transition(twin)).toHaveProperty('rule')
				expect(() => Reflect.apply(lifecycle.transition, lifecycle, [subject])).toThrow(
					expect.objectContaining({
						name: 'WorkflowError',
						code: 'INVARIANT',
						message: 'Lifecycle transition has no answer for the subject',
						context: { method: 'transition', subject },
					}),
				)
				expect(() => Reflect.apply(lifecycle.transition, lifecycle, [subject])).toThrow(
					expect.not.objectContaining({ cause: expect.anything() }),
				)
			},
		)
	})

	describe('constructor', () => {
		it('throws an `INVARIANT` error listing each subject a planted overlapping rule makes ambiguous', () => {
			const planted = createLogicalDefinition(TASK_TRANSITIONS.id, TASK_TRANSITIONS.name, [
				...TASK_TRANSITIONS.rules,
				createRule(
					'planted',
					[createAtom('from', 'equals', 'pending')],
					createCompound('and', [
						createAtom('to', 'equals', 'running'),
						createAtom('accepted', 'equals', true),
					]),
				),
			])
			const reason = createSubstitutedReason(TASK_TRANSITIONS.id, planted)
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: {
						definition: 'taskLifecycle',
						faults: TRANSITION_SUBJECTS.filter((subject) => subject.from === 'pending').map(
							(subject) => expect.objectContaining({ subject }),
						),
					},
				}),
			)
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					context: expect.objectContaining({
						faults: expect.arrayContaining([
							{
								subject: { from: 'pending', event: 'start', retryable: true },
								met: ['taskLifecycle-1', 'planted'],
								refusals: [],
								faults: [],
							},
							{
								subject: { from: 'pending', event: 'complete', retryable: true },
								met: ['taskLifecycle-2', 'planted'],
								refusals: [{ cause: 'conflict', rule: 'planted', key: 'to', actual: 'running' }],
								faults: [],
							},
						]),
					}),
				}),
			)
			reason.destroy()
		})

		it('throws an `INVARIANT` error naming each subject a planted `refused` rule makes ambiguous beside an `accepted` rule', () => {
			const planted = createLogicalDefinition(TASK_TRANSITIONS.id, TASK_TRANSITIONS.name, [
				...TASK_TRANSITIONS.rules,
				createRule(
					'planted',
					[createAtom('from', 'equals', 'pending'), createAtom('event', 'equals', 'start')],
					createCompound('and', [
						createAtom('to', 'equals', 'running'),
						createAtom('refused', 'equals', true),
					]),
				),
			])
			const reason = createSubstitutedReason(TASK_TRANSITIONS.id, planted)
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: {
						definition: 'taskLifecycle',
						faults: TRANSITION_SUBJECTS.filter(
							(subject) => subject.from === 'pending' && subject.event === 'start',
						).map((subject) =>
							expect.objectContaining({
								subject,
								met: ['taskLifecycle-1', 'planted'],
								refusals: [],
							}),
						),
					},
				}),
			)
			reason.destroy()
		})

		it('throws an `INVARIANT` error naming each subject a dropped rule leaves unanswered', () => {
			const dropped = createLogicalDefinition(
				ATTEMPT_SETTLEMENTS.id,
				ATTEMPT_SETTLEMENTS.name,
				ATTEMPT_SETTLEMENTS.rules.filter((rule) => rule.id !== 'attemptSettlement-6'),
			)
			const reason = createSubstitutedReason(ATTEMPT_SETTLEMENTS.id, dropped)
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: {
						definition: 'attemptSettlement',
						faults: [
							{
								subject: { aborted: false, expired: false, rejected: false, retryable: true },
								met: [],
								refusals: [],
								faults: [],
							},
							{
								subject: { aborted: false, expired: false, rejected: false, retryable: false },
								met: [],
								refusals: [],
								faults: [],
							},
						],
					},
				}),
			)
			reason.destroy()
		})

		it('throws an `INVARIANT` error naming each subject whose result refuses beside its one met rule', () => {
			const unsupplied = createLogicalDefinition(ATTEMPT_SETTLEMENTS.id, ATTEMPT_SETTLEMENTS.name, [
				...ATTEMPT_SETTLEMENTS.rules,
				createRule(
					'unsupplied',
					[createAtom('budget', 'equals', 3)],
					createAtom('verdict', 'equals', 'none'),
				),
			])
			const reason = createSubstitutedReason(ATTEMPT_SETTLEMENTS.id, unsupplied)
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: {
						definition: 'attemptSettlement',
						faults: SETTLEMENT_SUBJECTS.map((subject) => expect.objectContaining({ subject })),
					},
				}),
			)
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					context: expect.objectContaining({
						faults: expect.arrayContaining([
							{
								subject: { aborted: true, expired: false, rejected: false, retryable: true },
								met: ['attemptSettlement-1'],
								refusals: [],
								faults: [{ reason: 'missing', path: 'budget', expected: 'number' }],
							},
						]),
					}),
				}),
			)
			reason.destroy()
		})

		it('throws an `INVARIANT` error with the engine error as cause when no logical reasoner is registered', () => {
			const reason = createReason({ reasoners: [] })
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					name: 'WorkflowError',
					code: 'INVARIANT',
					cause: expect.toSatisfy(
						(cause: unknown) => isReasonError(cause) && cause.code === 'MISSING',
					),
				}),
			)
			reason.destroy()
		})

		it('throws an `INVARIANT` error when the borrowed engine is already destroyed', () => {
			const reason = createReason({ reasoners: [createLogicalReasoner()] })
			reason.destroy()
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					cause: expect.toSatisfy(
						(cause: unknown) => isReasonError(cause) && cause.code === 'DESTROYED',
					),
				}),
			)
		})

		it('throws an `INVARIANT` error carrying the fault for a malformed or unknown option', () => {
			const reason = createReason({ reasoners: [createLogicalReasoner()] })
			expect(() => Reflect.construct(Lifecycle, [{ reason: 42 }])).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: { fault: expect.objectContaining({ reason: 'invalid', key: 'reason' }) },
				}),
			)
			expect(() => Reflect.construct(Lifecycle, [{ engine: reason }])).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: { fault: expect.objectContaining({ reason: 'unknown', key: 'engine' }) },
				}),
			)
			reason.destroy()
		})

		it('leaves a borrowed engine registered and usable after it settles and after it fails', () => {
			const reason = createReason({ reasoners: [createLogicalReasoner()] })
			const lifecycle = new Lifecycle({ reason })
			expect(lifecycle.transition({ from: 'pending', event: 'start', retryable: true }).to).toBe(
				'running',
			)
			expect(reason.reasoners().map((reasoner) => reasoner.id)).toStrictEqual(['logical'])
			expect(
				reason.reason({ from: 'pending', event: 'start', retryable: true }, TASK_TRANSITIONS)
					.success,
			).toBe(true)
			const failing = createSubstitutedReason(
				TASK_TRANSITIONS.id,
				createLogicalDefinition(TASK_TRANSITIONS.id, 'Never met', [
					createRule(
						'never',
						[createAtom('none', 'equals', true)],
						createAtom('x', 'equals', true),
					),
				]),
			)
			expect(() => new Lifecycle({ reason: failing })).toThrow(
				expect.objectContaining({ code: 'INVARIANT' }),
			)
			expect(failing.reasoners().map((reasoner) => reasoner.id)).toStrictEqual(['substituted'])
			expect(failing.validate(TASK_TRANSITIONS).valid).toBe(true)
			reason.destroy()
			failing.destroy()
		})
	})
})
