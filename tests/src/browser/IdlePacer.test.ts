import { isFunction } from '@orkestrel/contract'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { IdlePacer } from '@src/browser'
import { afterEach, describe, expect, it } from 'vitest'
import { PACER_PRIORITIES, recordSignalListeners } from '../../setup.js'
import { HostGlobals } from '../../setupBrowser.js'

describe('IdlePacer', () => {
	const globals = new HostGlobals()

	afterEach(() => {
		globals.restore()
	})

	it('exposes the idle callback pair in this Chromium', () => {
		expect(typeof Reflect.get(globalThis, 'requestIdleCallback')).toBe('function')
		expect(typeof Reflect.get(globalThis, 'cancelIdleCallback')).toBe('function')
	})

	describe('yield', () => {
		it('resumes on a host turn after a microtask queued after the call', async () => {
			const order = createRecorder<readonly [string]>()
			const pending = new IdlePacer().yield().then(() => order.handler('yield'))
			expect(order.count).toBe(0)
			queueMicrotask(() => order.handler('microtask'))
			await pending
			expect(order.calls).toEqual([['microtask'], ['yield']])
		})

		it('requests one idle callback from the host', async () => {
			const requests = createRecorder<readonly [unknown]>()
			globals.wrap('requestIdleCallback', (proceed, args) => {
				requests.handler(args)
				return proceed(args)
			})
			await new IdlePacer().yield()
			expect(requests.count).toBe(1)
		})

		it.each(PACER_PRIORITIES)(
			'resolves to `undefined` under the %s priority and passes the host no extra argument',
			async (priority) => {
				const extras = createRecorder<readonly [readonly unknown[]]>()
				globals.wrap('requestIdleCallback', (proceed, args) => {
					extras.handler(args.slice(1))
					return proceed(args)
				})
				await expect(new IdlePacer().yield({ priority })).resolves.toBeUndefined()
				expect(extras.calls).toEqual([[[]]])
			},
		)

		it('rejects a call whose signal is already aborted with the exact reason and requests no callback', async () => {
			const requests = createRecorder<readonly [unknown]>()
			globals.wrap('requestIdleCallback', (proceed, args) => {
				requests.handler(args)
				return proceed(args)
			})
			const controller = new AbortController()
			const reason = new Error('aborted before the call')
			controller.abort(reason)
			await expect(new IdlePacer().yield({ signal: controller.signal })).rejects.toBe(reason)
			expect(requests.count).toBe(0)
		})

		it('rejects a pending call with the exact reason and clears its idle callback', async () => {
			const handles = createRecorder<readonly [unknown]>()
			const clears = createRecorder<readonly [unknown]>()
			const fired = createRecorder<readonly [string]>()
			globals.wrap('requestIdleCallback', (proceed, args) => {
				const [callback] = args
				if (!isFunction(callback)) throw new TypeError('expected a callback')
				const handle = proceed([
					() => {
						fired.handler('callback')
						callback()
					},
				])
				handles.handler(handle)
				return handle
			})
			globals.wrap('cancelIdleCallback', (proceed, args) => {
				clears.handler(args[0])
				return proceed(args)
			})
			const controller = new AbortController()
			const reason = { code: 'CANCELLED' }
			const pending = new IdlePacer().yield({ signal: controller.signal })
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)
			expect(clears.calls).toEqual(handles.calls)
			expect(clears.count).toBe(1)
			// delay-control: an idle request that the host kept would fire within this bound and record a callback
			await waitForDelay(50)
			expect(fired.count).toBe(0)
		})

		it('rejects with a `DOMException` on a bare abort', async () => {
			const controller = new AbortController()
			controller.abort()
			await expect(new IdlePacer().yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it.each(['requestIdleCallback', 'cancelIdleCallback'])(
			'resumes through a zero-delay timer when the `%s` function is absent',
			async (name) => {
				globals.remove(name)
				const timers = createRecorder<readonly [unknown]>()
				globals.wrap('setTimeout', (proceed, args) => {
					timers.handler(args[1])
					return proceed(args)
				})
				const order = createRecorder<readonly [string]>()
				const pending = new IdlePacer().yield().then(() => order.handler('yield'))
				queueMicrotask(() => order.handler('microtask'))
				await pending
				expect(order.calls).toEqual([['microtask'], ['yield']])
				expect(timers.calls).toContainEqual([0])
			},
		)

		it('requests no idle callback when only the `cancelIdleCallback` function is absent', async () => {
			const requests = createRecorder<readonly [unknown]>()
			globals.wrap('requestIdleCallback', (proceed, args) => {
				requests.handler(args)
				return proceed(args)
			})
			globals.remove('cancelIdleCallback')
			await new IdlePacer().yield()
			expect(requests.count).toBe(0)
		})

		it('rejects with the exact reason when the `requestIdleCallback` function is absent', async () => {
			globals.remove('requestIdleCallback')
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
			// delay-control: a shorter real timer fires first, so a delay that ignored its interval would resolve before it and flip the order
			await waitForDelay(5).then(() => order.handler('timer'))
			await pending
			expect(order.calls).toEqual([['timer'], ['delay']])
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
			const pending = new IdlePacer().delay(60_000, { signal: controller.signal })
			controller.abort(reason)
			globals.restore()
			await expect(pending).rejects.toBe(reason)
			const [timer] = issued.calls.filter(([ms]) => ms === 60_000)
			expect(typeof timer?.[1]).toBe('number')
			expect(clears.calls).toContainEqual([timer?.[1]])
		})

		it.each(PACER_PRIORITIES)('resolves to `undefined` under the %s priority', async (priority) => {
			await expect(new IdlePacer().delay(0, { priority })).resolves.toBeUndefined()
		})
	})

	it('never calls the listener methods of a caller signal', async () => {
		const pacer = new IdlePacer()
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
