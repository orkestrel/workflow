import type { FlowPacerPriority } from '@src/core'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { BrowserPacer, POST_TASK_PRIORITY } from '@src/browser'
import { afterEach, describe, expect, it } from 'vitest'
import { PACER_PRIORITIES, recordSignalListeners } from '../../setup.js'
import { HostGlobals } from '../../setupBrowser.js'

describe('BrowserPacer', () => {
	const globals = new HostGlobals()

	afterEach(() => {
		globals.restore()
	})

	it('exposes the prioritized task scheduling API in this Chromium', () => {
		const candidate: unknown = Reflect.get(globalThis, 'scheduler')
		expect(typeof Reflect.get(Object(candidate), 'postTask')).toBe('function')
	})

	describe('yield', () => {
		it('resumes on a host turn after a microtask queued after the call', async () => {
			const pacer = new BrowserPacer()
			const order = createRecorder<readonly [string]>()
			const pending = pacer.yield().then(() => order.handler('yield'))
			expect(order.count).toBe(0)
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('posts one task through the host scheduler', async () => {
			const posts = createRecorder<readonly [unknown]>()
			globals.wrap(
				'scheduler',
				(proceed, args) => {
					posts.handler(args)
					return proceed(args)
				},
				'postTask',
			)
			await new BrowserPacer().yield()
			expect(posts.count).toBe(1)
		})

		it.each([
			['user', 'user-blocking'],
			['normal', 'user-visible'],
			['background', 'background'],
		] satisfies ReadonlyArray<readonly [FlowPacerPriority, string]>)(
			'posts the %s priority as the %s host priority',
			async (priority, expected) => {
				const posts = createRecorder<readonly [unknown]>()
				globals.wrap(
					'scheduler',
					(proceed, args) => {
						const posted: unknown = Reflect.get(Object(args[1]), 'priority')
						posts.handler(posted)
						return proceed(args)
					},
					'postTask',
				)
				await new BrowserPacer().yield({ priority })
				expect(posts.calls).toEqual([[expected]])
				expect(POST_TASK_PRIORITY[priority]).toBe(expected)
			},
		)

		it('posts the normal priority when none is given', async () => {
			const posts = createRecorder<readonly [unknown]>()
			globals.wrap(
				'scheduler',
				(proceed, args) => {
					const posted: unknown = Reflect.get(Object(args[1]), 'priority')
					posts.handler(posted)
					return proceed(args)
				},
				'postTask',
			)
			await new BrowserPacer().yield()
			expect(posts.calls).toEqual([['user-visible']])
		})

		it('rejects a call whose signal is already aborted with the exact reason and posts no task', async () => {
			const posts = createRecorder<readonly [unknown]>()
			globals.wrap(
				'scheduler',
				(proceed, args) => {
					posts.handler(args)
					return proceed(args)
				},
				'postTask',
			)
			const controller = new AbortController()
			const reason = new Error('aborted before the call')
			controller.abort(reason)
			await expect(new BrowserPacer().yield({ signal: controller.signal })).rejects.toBe(reason)
			expect(posts.count).toBe(0)
		})

		it('rejects a pending call with the exact reason and aborts its posted task', async () => {
			const signals = createRecorder<readonly [AbortSignal]>()
			globals.wrap(
				'scheduler',
				(proceed, args) => {
					const posted: unknown = Reflect.get(Object(args[1]), 'signal')
					if (posted instanceof AbortSignal) signals.handler(posted)
					return proceed(args)
				},
				'postTask',
			)
			const controller = new AbortController()
			const reason = { code: 'CANCELLED' }
			const pending = new BrowserPacer().yield({ signal: controller.signal })
			const [posted] = signals.calls.flat()
			expect(posted?.aborted).toBe(false)
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			expect(posted?.aborted).toBe(true)
			expect(posted).not.toBe(controller.signal)
		})

		it('rejects with the exact host failure when the posted task rejects', async () => {
			const failure = new Error('host refused the task')
			// tests.md line 19: a scripted boundary stub, because the real host never rejects a valid task
			globals.stub('scheduler', { postTask: () => Promise.reject(failure) })
			await expect(new BrowserPacer().yield()).rejects.toBe(failure)
		})

		it('rejects with a `DOMException` on a bare abort', async () => {
			const controller = new AbortController()
			controller.abort()
			await expect(new BrowserPacer().yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it.each([
			['the host scheduler is absent', undefined],
			['the host scheduler lacks the `postTask` method', {}],
		] satisfies ReadonlyArray<readonly [string, unknown]>)(
			'resumes through a zero-delay timer when %s',
			async (_title, scheduler) => {
				globals.stub('scheduler', scheduler)
				const timers = createRecorder<readonly [unknown]>()
				globals.wrap('setTimeout', (proceed, args) => {
					timers.handler(args[1])
					return proceed(args)
				})
				const order = createRecorder<readonly [string]>()
				const pending = new BrowserPacer().yield().then(() => order.handler('yield'))
				queueMicrotask(() => order.handler('microtask'))
				await pending
				expect(order.calls).toEqual([['microtask'], ['yield']])
				expect(timers.calls).toContainEqual([0])
			},
		)

		it('rejects with the exact reason when the host scheduler is absent', async () => {
			globals.remove('scheduler')
			const controller = new AbortController()
			const reason = new Error('fallback abort')
			const pending = new BrowserPacer().yield({ signal: controller.signal })
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
		})
	})

	describe('delay', () => {
		it('resumes after a shorter timer armed in the same turn', async () => {
			const order = createRecorder<readonly [string]>()
			const pending = new BrowserPacer().delay(20).then(() => order.handler('delay'))
			// delay-control: a shorter real timer fires first, so a delay that ignored its interval would resolve before it and flip the order
			await waitForDelay(5).then(() => order.handler('timer'))
			await pending
			expect(order.calls).toEqual([['timer'], ['delay']])
		})

		it('rejects a call whose signal is already aborted with the exact reason', async () => {
			const controller = new AbortController()
			const reason = new Error('aborted before the delay')
			controller.abort(reason)
			await expect(new BrowserPacer().delay(50, { signal: controller.signal })).rejects.toBe(reason)
		})

		it('rejects a pending call with the exact reason and clears the timer the host issued', async () => {
			const issued = createRecorder<readonly [unknown, unknown]>()
			const clears = createRecorder<readonly [unknown]>()
			globals.wrap('setTimeout', (proceed, args) => {
				const handle = proceed(args)
				issued.handler(args[1], handle)
				return handle
			})
			globals.wrap('clearTimeout', (proceed, args) => {
				clears.handler(args[0])
				return proceed(args)
			})
			const controller = new AbortController()
			const reason = new Error('aborted before the deadline')
			const pending = new BrowserPacer().delay(60_000, { signal: controller.signal })
			controller.abort(reason)
			globals.restore()
			await expect(pending).rejects.toBe(reason)
			const [timer] = issued.calls.filter(([ms]) => ms === 60_000)
			expect(typeof timer?.[1]).toBe('number')
			expect(clears.calls).toContainEqual([timer?.[1]])
		})

		it.each(PACER_PRIORITIES)('resolves to `undefined` under the %s priority', async (priority) => {
			await expect(new BrowserPacer().delay(0, { priority })).resolves.toBeUndefined()
		})
	})

	it('never calls the listener methods of a caller signal', async () => {
		const pacer = new BrowserPacer()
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
