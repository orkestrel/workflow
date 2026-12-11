import type { FlowPacerPriority } from '@src/core'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { BrowserPacer, POST_TASK_PRIORITY } from '@src/browser'
import { afterEach, describe, expect, it } from 'vitest'

// BrowserPacer runs in real Chromium. A host global is replaced only by a wrapper that delegates
// to the real primitive and reads what the face asked of it; `afterEach` restores each original.

describe('BrowserPacer', () => {
	const originals = createRecorder<readonly [string, unknown]>()

	afterEach(() => {
		for (const [name, value] of originals.calls) {
			Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
		}
	})

	it('exposes the prioritized task scheduling API in this Chromium', () => {
		const candidate: unknown = Reflect.get(globalThis, 'scheduler')
		expect(typeof Reflect.get(Object(candidate), 'postTask')).toBe('function')
	})

	describe('yield', () => {
		it('resumes as a host turn after an already queued microtask', async () => {
			const pacer = new BrowserPacer()
			const order = createRecorder<readonly [string]>()
			const pending = pacer.yield().then(() => order.handler('yield'))
			expect(order.count).toBe(0)
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('posts one task through the host scheduler', async () => {
			const posts = createRecorder<readonly [string | undefined]>()
			const scheduler = Reflect.get(globalThis, 'scheduler')
			const postTask = Reflect.get(scheduler, 'postTask')
			originals.handler('scheduler', scheduler)
			Object.defineProperty(globalThis, 'scheduler', {
				value: {
					postTask: (callback: () => void, options: { readonly priority?: string }) => {
						posts.handler(options.priority)
						return Reflect.apply(postTask, scheduler, [callback, options])
					},
				},
				configurable: true,
				writable: true,
			})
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
				const posts = createRecorder<readonly [string | undefined]>()
				const scheduler = Reflect.get(globalThis, 'scheduler')
				const postTask = Reflect.get(scheduler, 'postTask')
				originals.handler('scheduler', scheduler)
				Object.defineProperty(globalThis, 'scheduler', {
					value: {
						postTask: (callback: () => void, options: { readonly priority?: string }) => {
							posts.handler(options.priority)
							return Reflect.apply(postTask, scheduler, [callback, options])
						},
					},
					configurable: true,
					writable: true,
				})
				await new BrowserPacer().yield({ priority })
				expect(posts.calls).toEqual([[expected]])
				expect(POST_TASK_PRIORITY[priority]).toBe(expected)
			},
		)

		it('posts the normal priority when none is given', async () => {
			const posts = createRecorder<readonly [string | undefined]>()
			const scheduler = Reflect.get(globalThis, 'scheduler')
			const postTask = Reflect.get(scheduler, 'postTask')
			originals.handler('scheduler', scheduler)
			Object.defineProperty(globalThis, 'scheduler', {
				value: {
					postTask: (callback: () => void, options: { readonly priority?: string }) => {
						posts.handler(options.priority)
						return Reflect.apply(postTask, scheduler, [callback, options])
					},
				},
				configurable: true,
				writable: true,
			})
			await new BrowserPacer().yield()
			expect(posts.calls).toEqual([['user-visible']])
		})

		it('rejects a call whose signal is already aborted with the exact reason and posts no task', async () => {
			const posts = createRecorder<readonly unknown[]>()
			const scheduler = Reflect.get(globalThis, 'scheduler')
			const postTask = Reflect.get(scheduler, 'postTask')
			originals.handler('scheduler', scheduler)
			Object.defineProperty(globalThis, 'scheduler', {
				value: {
					postTask: (callback: () => void, options: unknown) => {
						posts.handler(options)
						return Reflect.apply(postTask, scheduler, [callback, options])
					},
				},
				configurable: true,
				writable: true,
			})
			const controller = new AbortController()
			const reason = new Error('aborted before the call')
			controller.abort(reason)
			await expect(new BrowserPacer().yield({ signal: controller.signal })).rejects.toBe(reason)
			expect(posts.count).toBe(0)
		})

		it('rejects a pending call with the exact reason and aborts its posted task', async () => {
			const signals = createRecorder<readonly [AbortSignal]>()
			const scheduler = Reflect.get(globalThis, 'scheduler')
			const postTask = Reflect.get(scheduler, 'postTask')
			originals.handler('scheduler', scheduler)
			Object.defineProperty(globalThis, 'scheduler', {
				value: {
					postTask: (callback: () => void, options: { readonly signal: AbortSignal }) => {
						signals.handler(options.signal)
						return Reflect.apply(postTask, scheduler, [callback, options])
					},
				},
				configurable: true,
				writable: true,
			})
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
			originals.handler('scheduler', Reflect.get(globalThis, 'scheduler'))
			Object.defineProperty(globalThis, 'scheduler', {
				value: { postTask: () => Promise.reject(failure) },
				configurable: true,
				writable: true,
			})
			await expect(new BrowserPacer().yield()).rejects.toBe(failure)
		})

		it('rejects with the platform abort error on a bare abort', async () => {
			const controller = new AbortController()
			controller.abort()
			await expect(new BrowserPacer().yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it('settles once when the abort lands before the posted task', async () => {
			const settled = createRecorder<readonly [string]>()
			const controller = new AbortController()
			const pending = new BrowserPacer().yield({ signal: controller.signal }).then(
				() => settled.handler('resolved'),
				() => settled.handler('rejected'),
			)
			controller.abort(new Error('cut'))
			await pending
			// delay-control: a timer armed after the abort bounds a late resolution from the cancelled task
			await waitForDelay(20)
			expect(settled.calls).toEqual([['rejected']])
		})

		it('resumes through a macrotask when the host scheduler is absent', async () => {
			originals.handler('scheduler', Reflect.get(globalThis, 'scheduler'))
			Object.defineProperty(globalThis, 'scheduler', {
				value: undefined,
				configurable: true,
				writable: true,
			})
			const order = createRecorder<readonly [string]>()
			const pending = new BrowserPacer().yield().then(() => order.handler('yield'))
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('resumes through a macrotask when the host scheduler lacks `postTask`', async () => {
			originals.handler('scheduler', Reflect.get(globalThis, 'scheduler'))
			Object.defineProperty(globalThis, 'scheduler', {
				value: {},
				configurable: true,
				writable: true,
			})
			await expect(new BrowserPacer().yield({ priority: 'user' })).resolves.toBeUndefined()
		})

		it('rejects with the exact reason when the host scheduler is absent', async () => {
			originals.handler('scheduler', Reflect.get(globalThis, 'scheduler'))
			Object.defineProperty(globalThis, 'scheduler', {
				value: undefined,
				configurable: true,
				writable: true,
			})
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
			// delay-control: a shorter real timer separates the ordering from the delay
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

		it('rejects a pending call with the exact reason and never resolves after its deadline', async () => {
			const controller = new AbortController()
			const reason = new Error('aborted before the deadline')
			const settled = createRecorder<readonly [string]>()
			const pending = new BrowserPacer().delay(20, { signal: controller.signal })
			pending.then(
				() => settled.handler('resolved'),
				() => settled.handler('rejected'),
			)
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			// delay-control: a timer past the original deadline bounds a late resolution from an uncleared timer
			await waitForDelay(30)
			expect(settled.calls).toEqual([['rejected']])
		})
	})

	it('never calls the listener methods of a caller signal', async () => {
		const pacer = new BrowserPacer()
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
})
