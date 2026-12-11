import { createRecorder, waitForDelay } from '@orkestrel/test'
import { NodePacer } from '@src/server'
import { describe, expect, it } from 'vitest'
import { PACER_PRIORITIES, recordSignalListeners } from '../../setup.js'

describe('NodePacer', () => {
	describe('yield', () => {
		it('resumes on a host turn after a microtask queued after the call', async () => {
			const pacer = new NodePacer()
			const order = createRecorder<readonly [string]>()
			const pending = pacer.yield().then(() => order.handler('yield'))
			expect(order.count).toBe(0)
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('resumes after an immediate that was pending before the call', async () => {
			const pacer = new NodePacer()
			const order = createRecorder<readonly [string]>()
			setImmediate(() => order.handler('immediate'))
			await pacer.yield().then(() => order.handler('yield'))
			expect(order.calls).toEqual([['immediate'], ['yield']])
		})

		it('rejects a call whose signal is already aborted with the exact reason and arms no immediate', async () => {
			const pacer = new NodePacer()
			const controller = new AbortController()
			const reason = new Error('aborted before the call')
			controller.abort(reason)
			const initialImmediates = process
				.getActiveResourcesInfo()
				.filter((kind) => kind === 'Immediate')
			const pending = pacer.yield({ signal: controller.signal })
			const callImmediates = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate')
			await expect(pending).rejects.toBe(reason)
			expect(callImmediates).toHaveLength(initialImmediates.length)
		})

		it('rejects a pending call with the exact reason and clears its immediate', async () => {
			const pacer = new NodePacer()
			const controller = new AbortController()
			const reason = { code: 'STOPPED' }
			const initialImmediates = process
				.getActiveResourcesInfo()
				.filter((kind) => kind === 'Immediate')
			const pending = pacer.yield({ signal: controller.signal })
			const armedImmediates = process
				.getActiveResourcesInfo()
				.filter((kind) => kind === 'Immediate')
			controller.abort(reason)
			const clearedImmediates = process
				.getActiveResourcesInfo()
				.filter((kind) => kind === 'Immediate')
			await expect(pending).rejects.toBe(reason)
			expect(armedImmediates).toHaveLength(initialImmediates.length + 1)
			expect(clearedImmediates).toHaveLength(initialImmediates.length)
		})

		it.each(PACER_PRIORITIES)('resolves to `undefined` under the %s priority', async (priority) => {
			await expect(new NodePacer().yield({ priority })).resolves.toBeUndefined()
		})

		it('rejects with a `DOMException` instance on a bare abort', async () => {
			const controller = new AbortController()
			controller.abort()
			await expect(new NodePacer().yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it('rejects with a string reason verbatim', async () => {
			const controller = new AbortController()
			controller.abort('stop')
			await expect(new NodePacer().yield({ signal: controller.signal })).rejects.toBe('stop')
		})
	})

	describe('delay', () => {
		it('resumes after a shorter timer armed in the same turn', async () => {
			const pacer = new NodePacer()
			const order = createRecorder<readonly [string]>()
			const pending = pacer.delay(20).then(() => order.handler('delay'))
			// delay-control: a shorter real timer fires first, so a delay that ignored its interval would resolve before it and flip the order
			await waitForDelay(5).then(() => order.handler('timer'))
			await pending
			expect(order.calls).toEqual([['timer'], ['delay']])
		})

		it('rejects a call whose signal is already aborted with the exact reason', async () => {
			const controller = new AbortController()
			const reason = new Error('aborted before the delay')
			controller.abort(reason)
			await expect(new NodePacer().delay(20, { signal: controller.signal })).rejects.toBe(reason)
		})

		it('rejects a pending call with the exact reason and clears its timer', async () => {
			const pacer = new NodePacer()
			const controller = new AbortController()
			const reason = new Error('aborted before the deadline')
			const initialTimeouts = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
			const pending = pacer.delay(20, { signal: controller.signal })
			const armedTimeouts = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
			controller.abort(reason)
			const clearedTimeouts = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
			await expect(pending).rejects.toBe(reason)
			expect(armedTimeouts).toHaveLength(initialTimeouts.length + 1)
			expect(clearedTimeouts).toHaveLength(initialTimeouts.length)
		})

		it('rejects an object reason verbatim', async () => {
			const controller = new AbortController()
			const reason = { code: 'CANCELLED', detail: { at: 1 } }
			const pending = new NodePacer().delay(20, { signal: controller.signal })
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
		})

		it('resolves concurrent delays in deadline order rather than call order', async () => {
			const pacer = new NodePacer()
			const order = createRecorder<readonly [number]>()
			await Promise.all([30, 10, 20].map((ms) => pacer.delay(ms).then(() => order.handler(ms))))
			expect(order.calls).toEqual([[10], [20], [30]])
		})

		it.each([0, -0, -100, Number.NaN])(
			'resumes on a later host turn for the out-of-range value %s',
			async (value) => {
				const order = createRecorder<readonly [string]>()
				const pending = new NodePacer().delay(value).then(() => order.handler('delay'))
				expect(order.count).toBe(0)
				await pending
				expect(order.calls).toEqual([['delay']])
			},
		)

		it.each(PACER_PRIORITIES)('resolves to `undefined` under the %s priority', async (priority) => {
			await expect(new NodePacer().delay(0, { priority })).resolves.toBeUndefined()
		})

		it('rejects with the exact reason under a priority together with an abort', async () => {
			const controller = new AbortController()
			const reason = new Error('priority abort')
			const pending = new NodePacer().delay(20, {
				priority: 'background',
				signal: controller.signal,
			})
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
		})
	})

	it('never calls the listener methods of a caller signal', async () => {
		const pacer = new NodePacer()
		const completing = new AbortController()
		const aborting = new AbortController()
		const registrations = recordSignalListeners([completing.signal, aborting.signal])
		await pacer.yield({ signal: completing.signal })
		await pacer.delay(5, { signal: completing.signal })
		const pending = pacer.yield({ signal: aborting.signal })
		aborting.abort('caller reason')
		await expect(pending).rejects.toBe('caller reason')
		expect(registrations.count).toBe(0)
	})
})
