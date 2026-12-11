import type { Expression } from '@orkestrel/reason'
import {
	computeSubjectKey,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
} from '@src/core'
import { createAtom, createCompound, createRule } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

describe('computeSubjectKey', () => {
	it('serializes the fields in sorted key order', () => {
		expect(computeSubjectKey({ from: 'pending', event: 'start', retryable: true })).toBe(
			'{"event":"start","from":"pending","retryable":true}',
		)
	})

	it('returns one key for subjects written in another key order', () => {
		expect(computeSubjectKey({ retryable: false, from: 'running', event: 'fail' })).toBe(
			computeSubjectKey({ event: 'fail', retryable: false, from: 'running' }),
		)
	})

	it('returns another key for a field of another type or an extra field', () => {
		const key = computeSubjectKey({ aborted: true })
		expect([
			computeSubjectKey({ aborted: 'true' }),
			computeSubjectKey({ aborted: 1 }),
			computeSubjectKey({ aborted: true, expired: false }),
			computeSubjectKey({}),
		]).toStrictEqual([
			'{"aborted":"true"}',
			'{"aborted":1}',
			'{"aborted":true,"expired":false}',
			'{}',
		])
		expect(key).toBe('{"aborted":true}')
	})
})

describe('ruleToTransition', () => {
	it('projects an accepted and a refused conclusion into frozen answers', () => {
		const accepted = ruleToTransition(
			createRule(
				'accepted',
				[createAtom('from', 'equals', 'pending')],
				createCompound('and', [
					createAtom('to', 'equals', 'running'),
					createAtom('decision', 'equals', 'accepted'),
				]),
			),
		)
		const refused = ruleToTransition(
			createRule(
				'refused',
				[createAtom('from', 'equals', 'failed')],
				createCompound('and', [
					createAtom('to', 'equals', 'failed'),
					createAtom('decision', 'equals', 'refused'),
				]),
			),
		)
		expect([accepted, refused]).toStrictEqual([
			{ accepted: true, to: 'running', rule: 'accepted' },
			{ accepted: false, to: 'failed', rule: 'refused' },
		])
		expect([Object.isFrozen(accepted), Object.isFrozen(refused)]).toStrictEqual([true, true])
	})

	it.for<[string, Expression]>([
		['no decision', createAtom('to', 'equals', 'running')],
		[
			'an unknown status',
			createCompound('and', [
				createAtom('to', 'equals', 'paused'),
				createAtom('decision', 'equals', 'accepted'),
			]),
		],
		[
			'an unknown decision',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('decision', 'equals', 'yes'),
			]),
		],
		[
			'an extra key',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('decision', 'equals', 'accepted'),
				createAtom('origin', 'equals', 'handler'),
			]),
		],
	])('throws an INVARIANT error for a conclusion with %s', ([, conclusion]) => {
		expect(() =>
			ruleToTransition(createRule('bad', [createAtom('from', 'equals', 'pending')], conclusion)),
		).toThrow(
			expect.objectContaining({
				code: 'INVARIANT',
				context: expect.objectContaining({ rule: 'bad' }),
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

	it.for<[string, Expression]>([
		['an unknown status', createAtom('status', 'equals', 'paused')],
		['another key', createAtom('to', 'equals', 'running')],
		[
			'an extra key',
			createCompound('and', [
				createAtom('status', 'equals', 'running'),
				createAtom('level', 'equals', 'phase'),
			]),
		],
	])('throws an INVARIANT error for a conclusion with %s', ([, conclusion]) => {
		expect(() =>
			ruleToDerivation(createRule('bad', [createAtom('level', 'equals', 'phase')], conclusion)),
		).toThrow(
			expect.objectContaining({
				code: 'INVARIANT',
				context: expect.objectContaining({ rule: 'bad' }),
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

	it.for<[string, Expression]>([
		[
			'a refusal with no code',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'no'),
			]),
		],
		[
			'a refusal that stops',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'yes'),
				createAtom('code', 'equals', 'CLAIM'),
			]),
		],
		[
			'an admission with a code',
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'CLAIM'),
			]),
		],
		[
			'an unknown code',
			createCompound('and', [
				createAtom('admitted', 'equals', 'no'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('code', 'equals', 'LOST'),
			]),
		],
		[
			'an unknown answer',
			createCompound('and', [
				createAtom('admitted', 'equals', 'maybe'),
				createAtom('stopped', 'equals', 'no'),
			]),
		],
		[
			'an extra key',
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('stopped', 'equals', 'no'),
				createAtom('event', 'equals', 'start'),
			]),
		],
	])('throws an INVARIANT error for a conclusion with %s', ([, conclusion]) => {
		expect(() =>
			ruleToAdmission(createRule('bad', [createAtom('tree', 'equals', 'ready')], conclusion)),
		).toThrow(
			expect.objectContaining({
				code: 'INVARIANT',
				context: expect.objectContaining({ rule: 'bad' }),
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

	it.for<[string, Expression]>([
		['a failure with no origin', createAtom('event', 'equals', 'fail')],
		[
			'an origin on another event',
			createCompound('and', [
				createAtom('event', 'equals', 'start'),
				createAtom('origin', 'equals', 'handler'),
			]),
		],
		[
			'an unknown origin',
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'crash'),
			]),
		],
		['an unknown event', createAtom('event', 'equals', 'retry')],
		[
			'an extra key',
			createCompound('and', [
				createAtom('event', 'equals', 'stop'),
				createAtom('status', 'equals', 'stopped'),
			]),
		],
	])('throws an INVARIANT error for a conclusion with %s', ([, conclusion]) => {
		expect(() =>
			ruleToSettlement(createRule('bad', [createAtom('aborted', 'equals', false)], conclusion)),
		).toThrow(
			expect.objectContaining({
				code: 'INVARIANT',
				context: expect.objectContaining({ rule: 'bad' }),
			}),
		)
	})
})
