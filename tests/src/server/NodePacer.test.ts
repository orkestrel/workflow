import type { FlowPacerPriority } from '@src/core'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { NodePacer } from '@src/server'
import { describe, expect, it } from 'vitest'

const PRIORITIES = ['user', 'normal', 'background'] satisfies readonly FlowPacerPriority[]

describe('NodePacer', () => {
	describe('yield', () => {
		it('resumes as a host turn after an already queued microtask', async () => {
			const pacer = new NodePacer()
			const order = createRecorder<readonly [string]>()
			const pending = pacer.yield().then(() => order.handler('yield'))
			expect(order.count).toBe(0)
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('resumes after a pending immediate and before a later timer', async () => {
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
			const before = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate')
			const pending = pacer.yield({ signal: controller.signal })
			const during = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate')
			await expect(pending).rejects.toBe(reason)
			expect(during).toHaveLength(before.length)
		})

		it('rejects a pending call with the exact reason and clears its immediate', async () => {
			const pacer = new NodePacer()
			const controller = new AbortController()
			const reason = { code: 'STOPPED' }
			const before = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate')
			const pending = pacer.yield({ signal: controller.signal })
			const armed = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate')
			controller.abort(reason)
			const cleared = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate')
			await expect(pending).rejects.toBe(reason)
			expect(armed).toHaveLength(before.length + 1)
			expect(cleared).toHaveLength(before.length)
		})

		it('settles a pending call once when the abort lands before the immediate', async () => {
			const pacer = new NodePacer()
			const controller = new AbortController()
			const settled = createRecorder<readonly ['resolved' | 'rejected']>()
			const pending = pacer.yield({ signal: controller.signal }).then(
				() => settled.handler('resolved'),
				() => settled.handler('rejected'),
			)
			controller.abort(new Error('cut'))
			await pending
			// delay-control: a timer armed after the abort bounds a late resolution from the cleared immediate
			await waitForDelay(5)
			expect(settled.calls).toEqual([['rejected']])
		})

		it.each(PRIORITIES)(
			'resolves under the %s priority as if none were given',
			async (priority) => {
				await expect(new NodePacer().yield({ priority })).resolves.toBeUndefined()
			},
		)

		it('rejects with the platform abort error on a bare abort', async () => {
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
			// delay-control: a shorter real timer separates the ordering from the delay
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

		it('rejects a pending call with the exact reason and never settles again after its deadline', async () => {
			const pacer = new NodePacer()
			const controller = new AbortController()
			const reason = new Error('aborted before the deadline')
			const settled = createRecorder<readonly ['resolved' | 'rejected']>()
			const pending = pacer.delay(20, { signal: controller.signal }).then(
				() => settled.handler('resolved'),
				(error: unknown) => {
					settled.handler('rejected')
					return error
				},
			)
			controller.abort(reason)
			await expect(pending).resolves.toBe(reason)
			// delay-control: a timer past the original deadline bounds a late resolution from an uncleared timer
			await waitForDelay(30)
			expect(settled.calls).toEqual([['rejected']])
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

		it.each(PRIORITIES)(
			'resolves under the %s priority as if none were given',
			async (priority) => {
				await expect(new NodePacer().delay(0, { priority })).resolves.toBeUndefined()
			},
		)

		it('rejects under a priority together with an abort', async () => {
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
		const listens = createRecorder<readonly unknown[]>()
		const completed = new AbortController()
		const aborted = new AbortController()
		for (const signal of [completed.signal, aborted.signal]) {
			Object.defineProperty(signal, 'addEventListener', { value: listens.handler })
			Object.defineProperty(signal, 'removeEventListener', { value: listens.handler })
		}
		await pacer.yield({ signal: completed.signal })
		await pacer.delay(5, { signal: completed.signal })
		const pending = pacer.yield({ signal: aborted.signal })
		aborted.abort('caller reason')
		await expect(pending).rejects.toBe('caller reason')
		expect(listens.count).toBe(0)
	})

	it('rejects a malformed signal with a `SCHEDULE` error instead of throwing', async () => {
		const call: unknown = Reflect.apply(Reflect.get(new NodePacer(), 'yield'), new NodePacer(), [
			{ signal: {} },
		])
		if (!(call instanceof Promise)) throw new Error('expected a pending promise')
		const error: unknown = await call.catch((caught: unknown) => caught)
		expect(error).toMatchObject({ code: 'SCHEDULE' })
	})
})
