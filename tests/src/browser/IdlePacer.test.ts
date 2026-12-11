import type { FlowPacerPriority } from '@src/core'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { IdlePacer } from '@src/browser'
import { afterEach, describe, expect, it } from 'vitest'

// IdlePacer runs in real Chromium. A host global is replaced only by a wrapper that delegates to
// the real primitive and reads what the face asked of it; `afterEach` restores each original.

describe('IdlePacer', () => {
	const originals = createRecorder<readonly [string, unknown]>()

	afterEach(() => {
		for (const [name, value] of originals.calls) {
			Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
		}
	})

	it('exposes the idle callback pair in this Chromium', () => {
		expect(typeof Reflect.get(globalThis, 'requestIdleCallback')).toBe('function')
		expect(typeof Reflect.get(globalThis, 'cancelIdleCallback')).toBe('function')
	})

	describe('yield', () => {
		it('resumes as a host turn after an already queued microtask', async () => {
			const order = createRecorder<readonly [string]>()
			const pending = new IdlePacer().yield().then(() => order.handler('yield'))
			expect(order.count).toBe(0)
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('requests one idle callback from the host', async () => {
			const requests = createRecorder<readonly unknown[]>()
			const request = Reflect.get(globalThis, 'requestIdleCallback')
			originals.handler('requestIdleCallback', request)
			Object.defineProperty(globalThis, 'requestIdleCallback', {
				value: (callback: () => void) => {
					requests.handler(callback)
					return Reflect.apply(request, globalThis, [callback])
				},
				configurable: true,
				writable: true,
			})
			await new IdlePacer().yield()
			expect(requests.count).toBe(1)
		})

		it.each(['user', 'normal', 'background'] satisfies readonly FlowPacerPriority[])(
			'resolves under the %s priority as if none were given',
			async (priority) => {
				const rests = createRecorder<readonly unknown[]>()
				const request = Reflect.get(globalThis, 'requestIdleCallback')
				originals.handler('requestIdleCallback', request)
				Object.defineProperty(globalThis, 'requestIdleCallback', {
					value: (callback: () => void, ...rest: readonly unknown[]) => {
						rests.handler(...rest)
						return Reflect.apply(request, globalThis, [callback])
					},
					configurable: true,
					writable: true,
				})
				await expect(new IdlePacer().yield({ priority })).resolves.toBeUndefined()
				expect(rests.calls).toEqual([[]])
			},
		)

		it('rejects a call whose signal is already aborted with the exact reason and requests no callback', async () => {
			const requests = createRecorder<readonly unknown[]>()
			const request = Reflect.get(globalThis, 'requestIdleCallback')
			originals.handler('requestIdleCallback', request)
			Object.defineProperty(globalThis, 'requestIdleCallback', {
				value: (callback: () => void) => {
					requests.handler(callback)
					return Reflect.apply(request, globalThis, [callback])
				},
				configurable: true,
				writable: true,
			})
			const controller = new AbortController()
			const reason = new Error('aborted before the call')
			controller.abort(reason)
			await expect(new IdlePacer().yield({ signal: controller.signal })).rejects.toBe(reason)
			expect(requests.count).toBe(0)
		})

		it('rejects a pending call with the exact reason and cancels its idle callback', async () => {
			const handles = createRecorder<readonly [number]>()
			const cancels = createRecorder<readonly [number]>()
			const fired = createRecorder<readonly [string]>()
			const request = Reflect.get(globalThis, 'requestIdleCallback')
			const cancel = Reflect.get(globalThis, 'cancelIdleCallback')
			originals.handler('requestIdleCallback', request)
			originals.handler('cancelIdleCallback', cancel)
			Object.defineProperty(globalThis, 'requestIdleCallback', {
				value: (callback: () => void) => {
					const handle: number = Reflect.apply(request, globalThis, [
						() => {
							fired.handler('callback')
							callback()
						},
					])
					handles.handler(handle)
					return handle
				},
				configurable: true,
				writable: true,
			})
			Object.defineProperty(globalThis, 'cancelIdleCallback', {
				value: (handle: number) => {
					cancels.handler(handle)
					return Reflect.apply(cancel, globalThis, [handle])
				},
				configurable: true,
				writable: true,
			})
			const controller = new AbortController()
			const reason = { code: 'CANCELLED' }
			const pending = new IdlePacer().yield({ signal: controller.signal })
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			expect(cancels.calls).toEqual(handles.calls)
			expect(cancels.count).toBe(1)
			// delay-control: a timer past an idle period bounds a late callback from an uncancelled request
			await waitForDelay(50)
			expect(fired.count).toBe(0)
		})

		it('rejects with the platform abort error on a bare abort', async () => {
			const controller = new AbortController()
			controller.abort()
			await expect(new IdlePacer().yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it.each(['requestIdleCallback', 'cancelIdleCallback'])(
			'resumes through a macrotask when `%s` is absent',
			async (name) => {
				originals.handler(name, Reflect.get(globalThis, name))
				Object.defineProperty(globalThis, name, {
					value: undefined,
					configurable: true,
					writable: true,
				})
				const order = createRecorder<readonly [string]>()
				const pending = new IdlePacer().yield().then(() => order.handler('yield'))
				queueMicrotask(() => order.handler('microtask'))
				await pending
				expect(order.calls).toEqual([['microtask'], ['yield']])
			},
		)

		it('requests no idle callback when only `cancelIdleCallback` is absent', async () => {
			const requests = createRecorder<readonly unknown[]>()
			const request = Reflect.get(globalThis, 'requestIdleCallback')
			originals.handler('requestIdleCallback', request)
			originals.handler('cancelIdleCallback', Reflect.get(globalThis, 'cancelIdleCallback'))
			Object.defineProperty(globalThis, 'requestIdleCallback', {
				value: (callback: () => void) => {
					requests.handler(callback)
					return Reflect.apply(request, globalThis, [callback])
				},
				configurable: true,
				writable: true,
			})
			Object.defineProperty(globalThis, 'cancelIdleCallback', {
				value: undefined,
				configurable: true,
				writable: true,
			})
			await new IdlePacer().yield()
			expect(requests.count).toBe(0)
		})

		it('rejects with the exact reason when the idle callback pair is absent', async () => {
			originals.handler('requestIdleCallback', Reflect.get(globalThis, 'requestIdleCallback'))
			Object.defineProperty(globalThis, 'requestIdleCallback', {
				value: undefined,
				configurable: true,
				writable: true,
			})
			const controller = new AbortController()
			const reason = new Error('fallback abort')
			const pending = new IdlePacer().yield({ signal: controller.signal })
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
		})
	})

	describe('delay', () => {
		it('resumes after a shorter timer armed in the same turn', async () => {
			const order = createRecorder<readonly [string]>()
			const pending = new IdlePacer().delay(20).then(() => order.handler('delay'))
			// delay-control: a shorter real timer separates the ordering from the delay
			await waitForDelay(5).then(() => order.handler('timer'))
			await pending
			expect(order.calls).toEqual([['timer'], ['delay']])
		})

		it('rejects a pending call with the exact reason and never resolves after its deadline', async () => {
			const controller = new AbortController()
			const reason = new Error('aborted before the deadline')
			const settled = createRecorder<readonly [string]>()
			const pending = new IdlePacer().delay(20, { signal: controller.signal })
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
		const pacer = new IdlePacer()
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
