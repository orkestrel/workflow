import type { Expression } from '@orkestrel/reason'
import {
	buildRuleError,
	computeSubjectKey,
	findSubjectAnswer,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
} from '@src/core'
import { createAtom, createCompound, createRule } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

describe('computeSubjectKey', () => {
	it('serializes the entries in sorted key order', () => {
		expect(computeSubjectKey({ from: 'pending', event: 'start', retryable: true })).toBe(
			'[["event","start"],["from","pending"],["retryable",true]]',
		)
	})

	it('returns one key for subjects written in another key order', () => {
		expect([
			computeSubjectKey({ retryable: false, from: 'running', event: 'fail' }),
			computeSubjectKey({ event: 'fail', retryable: false, from: 'running' }),
		]).toStrictEqual([
			'[["event","fail"],["from","running"],["retryable",false]]',
			'[["event","fail"],["from","running"],["retryable",false]]',
		])
	})

	it('returns another key for a changed, an extra, or a missing field', () => {
		expect([
			computeSubjectKey({ aborted: true }),
			computeSubjectKey({ aborted: 'true' }),
			computeSubjectKey({ aborted: 1 }),
			computeSubjectKey({ aborted: true, expired: false }),
			computeSubjectKey({}),
		]).toStrictEqual([
			'[["aborted",true]]',
			'[["aborted","true"]]',
			'[["aborted",1]]',
			'[["aborted",true],["expired",false]]',
			'[]',
		])
	})

	it('returns one key for a `-0` value and a `0` value', () => {
		expect([computeSubjectKey({ budget: -0 }), computeSubjectKey({ budget: 0 })]).toStrictEqual([
			'[["budget",0]]',
			'[["budget",0]]',
		])
	})

	it.for<[string, unknown]>([
		['an `undefined` value', undefined],
		['a `NaN` value', Number.NaN],
		['an infinite value', Number.POSITIVE_INFINITY],
		['a `null` value', null],
		['a function', () => undefined],
		['a symbol', Symbol('aborted')],
		['a bigint value', 1n],
		['a nested object', { reason: 'timeout' }],
		['an array', [true]],
	])('throws an `INVARIANT` error naming a field holding %s', ([, value]) => {
		expect(() => computeSubjectKey({ aborted: true, extra: value })).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				context: { fields: ['extra'] },
			}),
		)
	})

	it('throws an `INVARIANT` error carrying the read error for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable({ aborted: true }, {})
		revocable.revoke()
		const failure = new Error('unreadable')
		const throwing = Object.defineProperty({ aborted: true }, 'expired', {
			enumerable: true,
			get: () => {
				throw failure
			},
		})
		expect(() => computeSubjectKey(revocable.proxy)).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				cause: expect.any(TypeError),
			}),
		)
		expect(() => computeSubjectKey(throwing)).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'INVARIANT', cause: failure }),
		)
	})
})

describe('findSubjectAnswer', () => {
	const answers = new Map([['[["aborted",true]]', 'stop']])

	it('returns the answer the subject key maps to', () => {
		expect(findSubjectAnswer(answers, { aborted: true }, 'settle')).toBe('stop')
	})

	it.for<[string, unknown]>([
		['a subject outside the answers', { aborted: false }],
		['a subject that is a string', '[["aborted",true]]'],
		['a `null` subject', null],
	])('throws an `INVARIANT` error naming the method and %s', ([, subject]) => {
		expect(() => findSubjectAnswer(answers, subject, 'settle')).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Lifecycle settle has no answer for the subject',
				context: { method: 'settle', subject },
			}),
		)
		expect(() => findSubjectAnswer(answers, subject, 'settle')).toThrow(
			expect.not.objectContaining({ cause: expect.anything() }),
		)
	})

	it('throws an `INVARIANT` error for a number and a `null` subject even when the empty subject has an answer', () => {
		const empty = new Map([['[]', 'none']])
		expect(findSubjectAnswer(empty, {}, 'derive')).toBe('none')
		expect(() => findSubjectAnswer(empty, 7, 'derive')).toThrow(
			expect.objectContaining({ code: 'INVARIANT', context: { method: 'derive', subject: 7 } }),
		)
		expect(() => findSubjectAnswer(empty, null, 'derive')).toThrow(
			expect.objectContaining({ code: 'INVARIANT', context: { method: 'derive', subject: null } }),
		)
	})

	it('throws an `INVARIANT` error carrying the key refusal for a subject with an `undefined` field', () => {
		const subject = { aborted: true, extra: undefined }
		expect(() => findSubjectAnswer(answers, subject, 'settle')).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				context: { method: 'settle', subject },
				cause: expect.objectContaining({
					name: 'WorkflowError',
					code: 'INVARIANT',
					context: { fields: ['extra'] },
				}),
			}),
		)
	})
})

describe('buildRuleError', () => {
	it('builds an `INVARIANT` error naming the rule, the answer, and the conclusions', () => {
		const error = buildRuleError(
			createRule('bad', [createAtom('from', 'equals', 'pending')], createAtom('to', 'equals', 'x')),
			{ to: 'x' },
			'transition',
		)
		expect(error).toEqual(
			expect.objectContaining({
				name: 'WorkflowError',
				message: 'Rule bad concludes no transition',
				code: 'INVARIANT',
				context: { rule: 'bad', conclusions: { to: 'x' } },
			}),
		)
		expect(error).toBeInstanceOf(Error)
	})
})

describe('ruleToTransition', () => {
	it('projects a `yes` and a `no` accepted answer into frozen answers', () => {
		const accepted = ruleToTransition(
			createRule(
				'accepted',
				[createAtom('from', 'equals', 'pending')],
				createCompound('and', [
					createAtom('to', 'equals', 'running'),
					createAtom('accepted', 'equals', 'yes'),
				]),
			),
		)
		const refused = ruleToTransition(
			createRule(
				'refused',
				[createAtom('from', 'equals', 'failed')],
				createCompound('and', [
					createAtom('to', 'equals', 'failed'),
					createAtom('accepted', 'equals', 'no'),
				]),
			),
		)
		expect([accepted, refused]).toStrictEqual([
			{ accepted: true, to: 'running', rule: 'accepted' },
			{ accepted: false, to: 'failed', rule: 'refused' },
		])
		expect([Object.isFrozen(accepted), Object.isFrozen(refused)]).toStrictEqual([true, true])
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['no accepted answer', createAtom('to', 'equals', 'running'), { to: 'running' }],
		[
			'an unknown status',
			createCompound('and', [
				createAtom('to', 'equals', 'paused'),
				createAtom('accepted', 'equals', 'yes'),
			]),
			{ to: 'paused', accepted: 'yes' },
		],
		[
			'an unknown accepted answer',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('accepted', 'equals', 'refused'),
			]),
			{ to: 'running', accepted: 'refused' },
		],
		[
			'an extra key',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('accepted', 'equals', 'yes'),
				createAtom('origin', 'equals', 'handler'),
			]),
			{ to: 'running', accepted: 'yes', origin: 'handler' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToTransition(createRule('bad', [createAtom('from', 'equals', 'pending')], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no transition',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('ruleToDerivation', () => {
	it('projects a status conclusion into a frozen answer', () => {
		const answer = ruleToDerivation(
			createRule(
				'phase',
				[createAtom('level', 'equals', 'phase')],
				createAtom('status', 'equals', 'skipped'),
			),
		)
		expect(answer).toStrictEqual({ status: 'skipped', rule: 'phase' })
		expect(Object.isFrozen(answer)).toBe(true)
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['an unknown status', createAtom('status', 'equals', 'paused'), { status: 'paused' }],
		['another key', createAtom('to', 'equals', 'running'), { to: 'running' }],
		[
			'an extra key',
			createCompound('and', [
				createAtom('status', 'equals', 'running'),
				createAtom('level', 'equals', 'phase'),
			]),
			{ status: 'running', level: 'phase' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToDerivation(createRule('bad', [createAtom('level', 'equals', 'phase')], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no status',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('ruleToAdmission', () => {
	it('projects a refusal, a stop, and a dispatch into frozen answers', () => {
		const answers = [
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'yes'),
			]),
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'no'),
			]),
		].map((conclusion, index) =>
			ruleToAdmission(
				createRule(`rule${index}`, [createAtom('tree', 'equals', 'ready')], conclusion),
			),
		)
		expect(answers).toStrictEqual([
			{ admitted: false, stopped: false, code: 'CLAIM', rule: 'rule0' },
			{ admitted: true, stopped: true, rule: 'rule1' },
			{ admitted: true, stopped: false, rule: 'rule2' },
		])
		expect(answers.map((answer) => Object.isFrozen(answer))).toStrictEqual([true, true, true])
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		[
			'a refusal with no code',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'no'),
			]),
			{ admitted: 'no', stopped: 'no' },
		],
		[
			'a refusal that stops',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'yes'),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			{ admitted: 'no', stopped: 'yes', code: 'CLAIM' },
		],
		[
			'an admission with a code',
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			{ admitted: 'yes', stopped: 'no', code: 'CLAIM' },
		],
		[
			'an unknown code',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'LOST'),
			]),
			{ admitted: 'no', stopped: 'no', code: 'LOST' },
		],
		[
			'an unknown answer',
			createCompound('and', [
				createAtom('admitted', 'equals', 'maybe'),
				createAtom('stopped', 'equals', 'no'),
			]),
			{ admitted: 'maybe', stopped: 'no' },
		],
		[
			'an unknown answer on a refusal',
			createCompound('and', [
				createAtom('admitted', 'equals', 'maybe'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			{ admitted: 'maybe', stopped: 'no', code: 'CLAIM' },
		],
		[
			'an unknown stop answer',
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'maybe'),
			]),
			{ admitted: 'yes', stopped: 'maybe' },
		],
		[
			'an extra key',
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('event', 'equals', 'start'),
			]),
			{ admitted: 'yes', stopped: 'no', event: 'start' },
		],
		[
			'a refusal with an extra key',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'CLAIM'),
				createAtom('event', 'equals', 'start'),
			]),
			{ admitted: 'no', stopped: 'no', code: 'CLAIM', event: 'start' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToAdmission(createRule('bad', [createAtom('tree', 'equals', 'ready')], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no admission',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('ruleToSettlement', () => {
	it('projects an event and a failure with its origin into frozen answers', () => {
		const answers = [
			createAtom('event', 'equals', 'start'),
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'handler'),
			]),
		].map((conclusion, index) =>
			ruleToSettlement(
				createRule(`rule${index}`, [createAtom('aborted', 'equals', false)], conclusion),
			),
		)
		expect(answers).toStrictEqual([
			{ event: 'start', rule: 'rule0' },
			{ event: 'fail', origin: 'handler', rule: 'rule1' },
		])
		expect(answers.map((answer) => Object.isFrozen(answer))).toStrictEqual([true, true])
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['a failure with no origin', createAtom('event', 'equals', 'fail'), { event: 'fail' }],
		[
			'an origin on another event',
			createCompound('and', [
				createAtom('event', 'equals', 'start'),
				createAtom('origin', 'equals', 'handler'),
			]),
			{ event: 'start', origin: 'handler' },
		],
		[
			'an unknown origin',
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'crash'),
			]),
			{ event: 'fail', origin: 'crash' },
		],
		['an unknown event', createAtom('event', 'equals', 'retry'), { event: 'retry' }],
		[
			'an extra key',
			createCompound('and', [
				createAtom('event', 'equals', 'stop'),
				createAtom('status', 'equals', 'stopped'),
			]),
			{ event: 'stop', status: 'stopped' },
		],
		[
			'a failure with an extra key',
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'handler'),
				createAtom('status', 'equals', 'failed'),
			]),
			{ event: 'fail', origin: 'handler', status: 'failed' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToSettlement(createRule('bad', [createAtom('aborted', 'equals', false)], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no settlement',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})
