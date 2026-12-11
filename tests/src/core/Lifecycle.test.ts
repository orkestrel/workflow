import {
	ATTEMPT_SETTLEMENTS,
	Lifecycle,
	RUN_ADMISSIONS,
	STATUS_DERIVATIONS,
	TASK_TRANSITIONS,
} from '@src/core'
import {
	createAtom,
	createCompound,
	createLogicalDefinition,
	createLogicalReasoner,
	createReason,
	createRule,
	isReasonError,
	matchesFrozenTree,
} from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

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

		it('holds tables the logical reasoner validates without errors or warnings', () => {
			const reasoner = createLogicalReasoner()
			expect(
				new Lifecycle().definitions.map((definition) => reasoner.validate(definition)),
			).toStrictEqual([
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
				{ valid: true, errors: [], warnings: [] },
			])
		})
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

		it('ends a pending task on skip and stop without running it', () => {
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
			expect(
				(['completed', 'failed', 'skipped', 'stopped'] as const).map((from) =>
					(['start', 'complete', 'fail', 'skip', 'stop'] as const).flatMap((event) =>
						[true, false].map((retryable) => {
							const answer = lifecycle.transition({ from, event, retryable })
							return [answer.accepted, answer.to]
						}),
					),
				),
			).toStrictEqual(
				(['completed', 'failed', 'skipped', 'stopped'] as const).map((from) =>
					Array.from({ length: 10 }, () => [false, from]),
				),
			)
		})

		it('returns one frozen answer for subjects written in another key order', () => {
			const lifecycle = new Lifecycle()
			const first = lifecycle.transition({ from: 'running', event: 'stop', retryable: true })
			const second = lifecycle.transition({ retryable: true, event: 'stop', from: 'running' })
			expect(second).toBe(first)
			expect(Object.isFrozen(first)).toBe(true)
		})

		it.for<unknown>([
			{ from: 'paused', event: 'start', retryable: true },
			{ from: 'pending', event: 'start', retryable: 'yes' },
			{ from: 'pending', event: 'start' },
			{ from: 'pending', event: 'start', retryable: true, origin: 'handler' },
			null,
			'pending',
		])('refuses the subject %j with an INVARIANT error naming the method', (subject) => {
			const door: { transition(subject: unknown): unknown } = new Lifecycle()
			expect(() => door.transition(subject)).toThrow(
				expect.objectContaining({
					name: 'WorkflowError',
					code: 'INVARIANT',
					context: { method: 'transition', subject },
				}),
			)
		})
	})

	describe('derive', () => {
		it('derives pending for a phase whose tasks never started', () => {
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

		it('derives running for a started phase with an open task even after a failure', () => {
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

		it('ranks failed over stopped over completed over skipped for a closed phase', () => {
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

		it('derives failed for a halted workflow whatever its other flags', () => {
			const lifecycle = new Lifecycle()
			expect(
				[true, false].map((open) =>
					lifecycle.derive({
						level: 'workflow',
						halted: true,
						started: open,
						open,
						stopped: false,
						completed: false,
					}),
				),
			).toStrictEqual([
				{ status: 'failed', rule: 'statusDerivation-7' },
				{ status: 'failed', rule: 'statusDerivation-7' },
			])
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

		it.for<unknown>([
			{
				level: 'phase',
				halted: false,
				started: true,
				open: true,
				failed: false,
				stopped: false,
				completed: false,
			},
			{ level: 'workflow', started: true, open: true, stopped: false, completed: false },
			{ level: 'task', started: true, open: true, stopped: false, completed: false },
		])('refuses the presence %j that matches neither level', (presence) => {
			const door: { derive(presence: unknown): unknown } = new Lifecycle()
			expect(() => door.derive(presence)).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: { method: 'derive', subject: presence },
				}),
			)
		})
	})

	describe('admit', () => {
		it('refuses an unready tree with the TRANSITION code before reading its bounds or claim', () => {
			const lifecycle = new Lifecycle()
			expect(
				(['unresolved', 'running', 'terminal', 'destroyed'] as const).map((tree) =>
					lifecycle.admit({ tree, valid: false, claim: 'lost', aborted: true }),
				),
			).toStrictEqual([
				{ admitted: false, stopped: false, code: 'TRANSITION', rule: 'runAdmission-1' },
				{ admitted: false, stopped: false, code: 'TRANSITION', rule: 'runAdmission-2' },
				{ admitted: false, stopped: false, code: 'TRANSITION', rule: 'runAdmission-3' },
				{ admitted: false, stopped: false, code: 'TRANSITION', rule: 'runAdmission-4' },
			])
		})

		it('refuses an empty tree and a bound out of range with the SCHEDULE code', () => {
			const lifecycle = new Lifecycle()
			expect([
				lifecycle.admit({ tree: 'empty', valid: true, claim: 'claimed', aborted: false }),
				lifecycle.admit({ tree: 'ready', valid: false, claim: 'lost', aborted: false }),
			]).toStrictEqual([
				{ admitted: false, stopped: false, code: 'SCHEDULE', rule: 'runAdmission-5' },
				{ admitted: false, stopped: false, code: 'SCHEDULE', rule: 'runAdmission-6' },
			])
		})

		it('refuses a lost claim with the CLAIM code', () => {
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
			expect(
				[true, false].map((retryable) =>
					lifecycle.settle({ aborted: true, expired: true, rejected: true, retryable }),
				),
			).toStrictEqual([
				{ event: 'stop', rule: 'attemptSettlement-1' },
				{ event: 'stop', rule: 'attemptSettlement-1' },
			])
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

		it('refuses a settlement subject missing a flag', () => {
			const door: { settle(subject: unknown): unknown } = new Lifecycle()
			const subject = { aborted: false, expired: false, rejected: false }
			expect(() => door.settle(subject)).toThrow(
				expect.objectContaining({ code: 'INVARIANT', context: { method: 'settle', subject } }),
			)
		})
	})

	describe('constructor', () => {
		it('throws an INVARIANT error listing each subject a planted overlapping rule makes ambiguous', () => {
			const logical = createLogicalReasoner()
			const planted = createLogicalDefinition(TASK_TRANSITIONS.id, TASK_TRANSITIONS.name, [
				...TASK_TRANSITIONS.rules,
				createRule(
					'planted',
					[createAtom('from', 'equals', 'pending')],
					createCompound('and', [
						createAtom('to', 'equals', 'running'),
						createAtom('decision', 'equals', 'accepted'),
					]),
				),
			])
			const reason = createReason({
				reasoners: [
					{
						id: 'planted',
						reasoning: 'logical',
						supports: (definition) => logical.supports(definition),
						validate: (definition) => logical.validate(definition),
						reason: (subject, definition) =>
							logical.reason(subject, definition.id === TASK_TRANSITIONS.id ? planted : definition),
					},
				],
				bail: false,
			})
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: {
						definition: 'taskLifecycle',
						faults: expect.toSatisfy(
							(faults: unknown) => Array.isArray(faults) && faults.length === 10,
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
								refusals: [
									{ cause: 'conflict', rule: 'planted', key: 'to', actual: 'running' },
									{ cause: 'conflict', rule: 'planted', key: 'decision', actual: 'accepted' },
								],
								faults: [],
							},
						]),
					}),
				}),
			)
			reason.destroy()
		})

		it('throws an INVARIANT error naming each subject a dropped rule leaves unanswered', () => {
			const logical = createLogicalReasoner()
			const dropped = createLogicalDefinition(
				ATTEMPT_SETTLEMENTS.id,
				ATTEMPT_SETTLEMENTS.name,
				ATTEMPT_SETTLEMENTS.rules.filter((rule) => rule.id !== 'attemptSettlement-6'),
			)
			const reason = createReason({
				reasoners: [
					{
						id: 'dropped',
						reasoning: 'logical',
						supports: (definition) => logical.supports(definition),
						validate: (definition) => logical.validate(definition),
						reason: (subject, definition) =>
							logical.reason(
								subject,
								definition.id === ATTEMPT_SETTLEMENTS.id ? dropped : definition,
							),
					},
				],
				bail: false,
			})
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

		it('throws an INVARIANT error naming each subject whose result refuses beside its one met rule', () => {
			const logical = createLogicalReasoner()
			const unread = createLogicalDefinition(ATTEMPT_SETTLEMENTS.id, ATTEMPT_SETTLEMENTS.name, [
				...ATTEMPT_SETTLEMENTS.rules,
				createRule(
					'unread',
					[createAtom('budget', 'equals', 3)],
					createAtom('verdict', 'equals', 'none'),
				),
			])
			const reason = createReason({
				reasoners: [
					{
						id: 'unread',
						reasoning: 'logical',
						supports: (definition) => logical.supports(definition),
						validate: (definition) => logical.validate(definition),
						reason: (subject, definition) =>
							logical.reason(
								subject,
								definition.id === ATTEMPT_SETTLEMENTS.id ? unread : definition,
							),
					},
				],
				bail: false,
			})
			expect(() => new Lifecycle({ reason })).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: {
						definition: 'attemptSettlement',
						faults: expect.toSatisfy(
							(faults: unknown) => Array.isArray(faults) && faults.length === 16,
						),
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

		it('throws an INVARIANT error with the engine error as cause when no logical reasoner is registered', () => {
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

		it('throws an INVARIANT error when the borrowed engine is already destroyed', () => {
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

		it('refuses a malformed or unknown option with an INVARIANT error carrying the fault', () => {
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
			expect(reason.reasoners()).toHaveLength(1)
			expect(
				reason.reason({ from: 'pending', event: 'start', retryable: true }, TASK_TRANSITIONS)
					.success,
			).toBe(true)
			const logical = createLogicalReasoner()
			const failing = createReason({
				reasoners: [
					{
						id: 'failing',
						reasoning: 'logical',
						supports: (definition) => logical.supports(definition),
						validate: (definition) => logical.validate(definition),
						reason: (subject, definition) =>
							logical.reason(
								subject,
								createLogicalDefinition(definition.id, 'Empty', [
									createRule(
										'never',
										[createAtom('none', 'equals', true)],
										createAtom('x', 'equals', true),
									),
								]),
							),
					},
				],
				bail: false,
			})
			expect(() => new Lifecycle({ reason: failing })).toThrow(
				expect.objectContaining({ code: 'INVARIANT' }),
			)
			expect(failing.reasoners()).toHaveLength(1)
			expect(failing.validate(TASK_TRANSITIONS).valid).toBe(true)
			reason.destroy()
			failing.destroy()
		})
	})
})
