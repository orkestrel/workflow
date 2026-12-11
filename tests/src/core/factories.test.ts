import { createLifecycle, Lifecycle, TASK_TRANSITIONS } from '@src/core'
import { createLogicalReasoner, createReason, isReasonError } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

describe('createLifecycle', () => {
	it('returns a settled `Lifecycle` instance answering every decision', () => {
		const lifecycle = createLifecycle()
		expect(lifecycle).toBeInstanceOf(Lifecycle)
		expect([
			lifecycle.transition({ from: 'pending', event: 'start', retryable: true }),
			lifecycle.derive({
				level: 'phase',
				started: true,
				open: false,
				failed: false,
				stopped: false,
				completed: true,
			}),
			lifecycle.admit({ tree: 'ready', valid: true, claim: 'claimed', aborted: false }),
			lifecycle.settle({ aborted: false, expired: true, rejected: false, retryable: false }),
		]).toStrictEqual([
			{ accepted: true, to: 'running', rule: 'taskLifecycle-1' },
			{ status: 'completed', rule: 'statusDerivation-5' },
			{ admitted: true, stopped: false, rule: 'runAdmission-10' },
			{ event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' },
		])
	})

	it('settles through a borrowed engine and leaves it usable', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()] })
		const lifecycle = createLifecycle({ reason })
		expect(
			lifecycle.transition({ from: 'running', event: 'start', retryable: false }),
		).toStrictEqual({ accepted: false, to: 'running', rule: 'taskLifecycle-7' })
		expect(
			reason.reason({ from: 'pending', event: 'start', retryable: true }, TASK_TRANSITIONS).success,
		).toBe(true)
		reason.destroy()
	})

	it('throws an `INVARIANT` error with the engine error as cause when the borrowed engine is destroyed', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()] })
		reason.destroy()
		expect(() => createLifecycle({ reason })).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				cause: expect.toSatisfy(
					(cause: unknown) => isReasonError(cause) && cause.code === 'DESTROYED',
				),
			}),
		)
	})

	it('throws an `INVARIANT` error for an option it does not know', () => {
		expect(() => Reflect.apply(createLifecycle, undefined, [{ tables: [] }])).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'INVARIANT' }),
		)
	})
})
