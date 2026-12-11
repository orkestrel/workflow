import { createLifecycle, Lifecycle, TASK_TRANSITIONS } from '@src/core'
import {
	createFlowPacer,
	createFlowRunner,
	createHostDelay,
	createHostOperation,
	FlowPacer,
	FlowRunner,
	HostOperation,
} from '@src/core'
import { createLogicalReasoner, createReason, isReasonError } from '@orkestrel/reason'
import { createRecorder, waitForDelay } from '@orkestrel/test'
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

// === Generic substrate

describe('createFlowRunner', () => {
	it('returns a `FlowRunner` instance that runs its inputs', async () => {
		const runner = createFlowRunner<number, number>({
			handler: (controller) => controller.input * 2,
		})
		expect(runner).toBeInstanceOf(FlowRunner)
		await expect(runner.execute([1, 2])).resolves.toEqual([2, 4])
	})

	it('throws a `SCHEDULE` error for an option bag the runner refuses', () => {
		expect(() => Reflect.apply(createFlowRunner, undefined, [{}])).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'SCHEDULE' }),
		)
	})
})

describe('createFlowPacer', () => {
	it('returns a `FlowPacer` instance whose yield resolves', async () => {
		const pacer = createFlowPacer()
		expect(pacer).toBeInstanceOf(FlowPacer)
		await expect(pacer.yield()).resolves.toBeUndefined()
	})

	it('returns a distinct pacer on each call', () => {
		expect(createFlowPacer()).not.toBe(createFlowPacer())
	})
})

describe('createHostOperation', () => {
	it('returns a `HostOperation` instance settled by its start function', async () => {
		const operation = createHostOperation((complete) => {
			complete()
			return () => undefined
		})
		expect(operation).toBeInstanceOf(HostOperation)
		await expect(operation.promise).resolves.toBeUndefined()
	})

	it('rejects with the exact caller reason through the `signal` option', async () => {
		const controller = new AbortController()
		const operation = createHostOperation(() => () => undefined, { signal: controller.signal })
		controller.abort('caller reason')
		await expect(operation.promise).rejects.toBe('caller reason')
	})
})

describe('createHostDelay', () => {
	it('resolves after at least the requested interval', async () => {
		const start = performance.now()
		await createHostDelay(15)
		expect(performance.now() - start).toBeGreaterThanOrEqual(14)
	})

	it('rejects with the exact caller reason and never resolves after the deadline', async () => {
		const controller = new AbortController()
		const settled = createRecorder<readonly [string]>()
		const pending = createHostDelay(30, { signal: controller.signal })
		const observed = pending.then(
			() => settled.handler('resolved'),
			() => settled.handler('rejected'),
		)
		controller.abort('caller reason')
		await expect(pending).rejects.toBe('caller reason')
		await observed
		await waitForDelay(40)
		expect(settled.calls).toEqual([['rejected']])
	})

	it('rejects a malformed `signal` option with a `SCHEDULE` error', async () => {
		const pending: unknown = Reflect.apply(createHostDelay, undefined, [0, { signal: {} }])
		if (!(pending instanceof Promise)) throw new Error('expected a pending promise')
		await expect(pending).rejects.toMatchObject({ name: 'WorkflowError', code: 'SCHEDULE' })
	})
})
