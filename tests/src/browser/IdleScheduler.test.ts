import type { SchedulerPriority } from '@src/core'
import { IdleScheduler } from '@src/browser'
import { describe, expect, it } from 'vitest'
import { waitForDelay } from '@orkestrel/test'
import { instrumentSignal, WorkflowObservation } from '../../setup.js'

// IdleScheduler — the idle-time browser cooperative-yield backend, run in REAL headless
// Chromium where `requestIdleCallback` exists, so `yield` exercises the NATIVE idle path here
// (do not fake a browser API the browser has). The `setTimeout(0)` fallback (for
// engines without rIC, for example Safari) is covered by the guard logic in `#idleCallback` + this note —
// we never fake away the native API to force it. abort cancels the pending idle callback and
// rejects with the verbatim `signal.reason`.

describe('IdleScheduler', () => {
	it('exposes requestIdleCallback in this Chromium (the native path is under test)', () => {
		expect(typeof Reflect.get(globalThis, 'requestIdleCallback')).toBe('function')
		expect(typeof Reflect.get(globalThis, 'cancelIdleCallback')).toBe('function')
	})

	describe('yield', () => {
		it('resolves — the real requestIdleCallback fires, after the current task', async () => {
			const scheduler = new IdleScheduler()
			const resumed = new WorkflowObservation(false)

			const pending = scheduler.yield().then(() => {
				resumed.value = true
			})
			expect(resumed.value).toBe(false) // not synchronously

			await pending
			expect(resumed.value).toBe(true)
		})

		it('accepts every priority (a no-op) and resolves the same', async () => {
			const scheduler = new IdleScheduler()
			const priorities: readonly SchedulerPriority[] = ['user', 'normal', 'background']

			for (const priority of priorities) {
				await expect(scheduler.yield({ priority })).resolves.toBeUndefined()
			}
		})

		it('rejects with the reason when the signal is already aborted, scheduling nothing', async () => {
			const scheduler = new IdleScheduler()
			const controller = new AbortController()
			const reason = new Error('pre-aborted')
			controller.abort(reason)

			await expect(scheduler.yield({ signal: controller.signal })).rejects.toBe(reason)
		})

		it('cancels the idle callback and rejects with the reason verbatim when aborted while pending', async () => {
			const scheduler = new IdleScheduler()
			const controller = new AbortController()
			const reason = { code: 'CANCELLED' }
			const resolved = new WorkflowObservation(false)

			const pending = scheduler.yield({ signal: controller.signal })
			pending.then(
				() => (resolved.value = true),
				() => {},
			)
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)

			await waitForDelay(50)
			expect(resolved.value).toBe(false)
		})

		it('rejects with the platform AbortError DOMException on a bare abort', async () => {
			const scheduler = new IdleScheduler()
			const controller = new AbortController()
			controller.abort()

			await expect(scheduler.yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it('leaves caller-owned listener methods untouched after a completed yield', async () => {
			const scheduler = new IdleScheduler()
			const controller = new AbortController()
			const { added, removed } = instrumentSignal(controller.signal)

			await scheduler.yield({ signal: controller.signal })
			expect(added.count).toBe(0)
			expect(removed.count).toBe(0)
		})
	})

	describe('delay', () => {
		it('resolves after at least ms (real timing)', async () => {
			const scheduler = new IdleScheduler()
			const start = performance.now()
			await scheduler.delay(20)
			expect(performance.now() - start).toBeGreaterThanOrEqual(15)
		})

		it('rejects with the reason and skips the timer when aborted before the deadline', async () => {
			const scheduler = new IdleScheduler()
			const controller = new AbortController()
			const reason = new Error('aborted before deadline')
			const resolved = new WorkflowObservation(false)

			const pending = scheduler.delay(40, { signal: controller.signal })
			pending.then(
				() => (resolved.value = true),
				() => {},
			)
			controller.abort(reason)
			await expect(pending).rejects.toBe(reason)

			await waitForDelay(50)
			expect(resolved.value).toBe(false)
		})

		it('leaves caller-owned listener methods untouched after a completed delay', async () => {
			const scheduler = new IdleScheduler()
			const controller = new AbortController()
			const { added, removed } = instrumentSignal(controller.signal)

			await scheduler.delay(5, { signal: controller.signal })
			expect(added.count).toBe(0)
			expect(removed.count).toBe(0)
		})
	})
})
