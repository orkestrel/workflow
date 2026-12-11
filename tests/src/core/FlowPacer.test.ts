import type { FlowPacerPriority } from '@src/core'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { FlowPacer, isWorkflowError } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('FlowPacer', () => {
	describe('yield', () => {
		it('resolves after the current task rather than inside it', async () => {
			const pacer = new FlowPacer()
			const resumed = createRecorder<readonly []>()
			const pending = pacer.yield().then(resumed.handler)
			expect(resumed.count).toBe(0)
			await pending
			expect(resumed.count).toBe(1)
		})

		it('resumes as a macrotask after an already queued microtask', async () => {
			const pacer = new FlowPacer()
			const order = createRecorder<readonly [string]>()
			const pending = pacer.yield().then(() => order.handler('yield'))
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('rejects a call whose signal is already aborted with the exact reason', async () => {
			const pacer = new FlowPacer()
			const controller = new AbortController()
			const reason = new Error('aborted before the call')
			controller.abort(reason)
			await expect(pacer.yield({ signal: controller.signal })).rejects.toBe(reason)
		})

		it('rejects a pending call with the exact reason before the host turn ends', async () => {
			const pacer = new FlowPacer()
			const controller = new AbortController()
			const reason = { code: 'STOPPED' }
			const pending = pacer.yield({ signal: controller.signal })
			controller.abort(reason)
			const outcome = await Promise.race([
				pending.then(
					() => 'resolved',
					(error: unknown) => error,
				),
				waitForDelay(50).then(() => 'late'),
			])
			expect(outcome).toBe(reason)
		})

		it.each(['user', 'normal', 'background'] satisfies readonly FlowPacerPriority[])(
			'resolves under the %s priority',
			async (priority) => {
				await expect(new FlowPacer().yield({ priority })).resolves.toBeUndefined()
			},
		)
	})

	describe('delay', () => {
		it('waits at least its requested interval before resolving', async () => {
			const pacer = new FlowPacer()
			const start = performance.now()
			await pacer.delay(20)
			expect(performance.now() - start).toBeGreaterThanOrEqual(19)
		})

		it('rejects before the deadline and never settles again after it passes', async () => {
			const pacer = new FlowPacer()
			const controller = new AbortController()
			const reason = new Error('aborted before the deadline')
			const settled = createRecorder<readonly [string]>()
			const pending = pacer.delay(40, { signal: controller.signal })
			const observed = pending.then(
				() => settled.handler('resolved'),
				() => settled.handler('rejected'),
			)
			await waitForDelay(10)
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			await observed
			await waitForDelay(40)
			expect(settled.calls).toEqual([['rejected']])
		})

		it('resolves concurrent delays in deadline order rather than call order', async () => {
			const pacer = new FlowPacer()
			const order = createRecorder<readonly [number]>()
			await Promise.all([30, 10, 20].map((ms) => pacer.delay(ms).then(() => order.handler(ms))))
			expect(order.calls).toEqual([[10], [20], [30]])
		})

		it('rejects every delay sharing one signal with the same reason', async () => {
			const pacer = new FlowPacer()
			const controller = new AbortController()
			const reason = 'shared reason'
			const pending = [5_000, 6_000, 7_000].map((ms) =>
				pacer.delay(ms, { signal: controller.signal }).catch((error: unknown) => error),
			)
			controller.abort(reason)
			await expect(Promise.all(pending)).resolves.toEqual([reason, reason, reason])
		})
	})

	it.each([
		['yield', [{ signal: {} }]],
		['delay', [5, { signal: 'aborted' }]],
	])(
		'rejects a malformed signal passed to %s with a `SCHEDULE` error instead of throwing',
		async (method, args) => {
			const pacer = new FlowPacer()
			const call: unknown = Reflect.apply(Reflect.get(pacer, method), pacer, args)
			if (!(call instanceof Promise)) throw new Error('expected a pending promise')
			const error: unknown = await call.catch((caught: unknown) => caught)
			expect(isWorkflowError(error)).toBe(true)
			expect(error).toMatchObject({ code: 'SCHEDULE' })
		},
	)
})
