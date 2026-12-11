import { isReasonHolder } from '@src/core'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

describe('isReasonHolder', () => {
	it('accepts an engine whose `reason` method sits on its prototype', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()] })
		expect(isReasonHolder(reason)).toBe(true)
		reason.destroy()
	})

	it('accepts a plain object and a function carrying a function-valued `reason` member', () => {
		expect([
			isReasonHolder({ reason: () => undefined }),
			isReasonHolder(Object.assign(() => undefined, { reason: () => undefined })),
		]).toStrictEqual([true, true])
	})

	it.for<[string, unknown]>([
		['an `undefined` value', undefined],
		['a `null` value', null],
		['a string', 'reason'],
		['an object without a `reason` member', { validate: () => undefined }],
		['an object whose `reason` member is a string', { reason: 'logical' }],
		['an array carrying a `reason` member', Object.assign([], { reason: () => undefined })],
	])('rejects %s', ([, value]) => {
		expect(isReasonHolder(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable({ reason: () => undefined }, {})
		revocable.revoke()
		const throwing = Object.defineProperty({}, 'reason', {
			get: () => {
				throw new Error('unreadable')
			},
		})
		expect([isReasonHolder(revocable.proxy), isReasonHolder(throwing)]).toStrictEqual([
			false,
			false,
		])
	})
})
