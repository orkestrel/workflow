import type { SchedulerPriority } from '@src/core'
import { BrowserScheduler } from '@src/browser'
import { describe, expect, it } from 'vitest'
import { waitForDelay } from '@orkestrel/test'
import { instrumentSignal, WorkflowObservation } from '../../setup.js'

// BrowserScheduler — the browser-native cooperative-yield backend, run in REAL headless
// Chromium (do not mock a browser API the browser has). Chromium ships the
// Prioritized Task Scheduling API (`scheduler.postTask`), so `yield` exercises the NATIVE
// postTask path here; the `setTimeout(0)` fallback is covered by the guard logic + a note
// (we never fake away the native API). Abort fidelity is the load-bearing property — the
// reject value must be the caller's `signal.reason` VERBATIM, and the posted task cancelled.
// rAF/rIC/postTask are driven by the real engine, so timing uses real callbacks, not fake
// timers.

describe('BrowserScheduler', () => {
	it('exposes the Prioritized Task Scheduling API in this Chromium (the native path is under test)', () => {
		// A quick check that the native branch — not the fallback — is what these tests cover.
		const candidate: unknown = Reflect.get(globalThis, 'scheduler')
		const post =
			candidate !== null && typeof candidate === 'object'
				? Reflect.get(candidate, 'postTask')
				: undefined
		expect(typeof post).toBe('function')
	})

	describe('yield', () => {
		it('resolves — the real postTask callback fires and the continuation runs after the current task', async () => {
			const scheduler = new BrowserScheduler()
			const resumed = new WorkflowObservation(false)

			const pending = scheduler.yield().then(() => {
				resumed.value = true
			})
			expect(resumed.value).toBe(false) // not synchronously

			await pending
			expect(resumed.value).toBe(true)
		})

		it('accepts every priority and resolves the same (the postTask priority mapping)', async () => {
			const scheduler = new BrowserScheduler()
			const priorities: readonly SchedulerPriority[] = ['user', 'normal', 'background']

			for (const priority of priorities) {
				await expect(scheduler.yield({ priority })).resolves.toBeUndefined()
			}
		})

		it('rejects with the reason when the signal is already aborted, scheduling no task', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			const reason = new Error('pre-aborted')
			controller.abort(reason)

			await expect(scheduler.yield({ signal: controller.signal })).rejects.toBe(reason)
		})

		it('rejects with the reason when the signal aborts while pending (verbatim, by identity)', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			const reason = { code: 'CANCELLED' }

			const pending = scheduler.yield({ signal: controller.signal })
			controller.abort(reason)

			await expect(pending).rejects.toBe(reason)
		})

		it('rejects with the platform AbortError DOMException on a bare abort', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			controller.abort()

			await expect(scheduler.yield({ signal: controller.signal })).rejects.toBeInstanceOf(
				DOMException,
			)
		})

		it('leaves caller-owned listener methods untouched after a completed yield', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			const { added, removed } = instrumentSignal(controller.signal)

			await scheduler.yield({ signal: controller.signal })
			expect(added.count).toBe(0)
			expect(removed.count).toBe(0)
		})

		it('cancels the task when aborting a pending yield and stays inert thereafter', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			const settled = new WorkflowObservation(0)

			const pending = scheduler.yield({ signal: controller.signal }).then(
				() => (settled.value += 1),
				() => (settled.value += 1),
			)
			controller.abort(new Error('cut'))
			await pending
			expect(settled.value).toBe(1)

			// Wait well past when the (cancelled) task would have run — it settles only once.
			await waitForDelay(20)
			expect(settled.value).toBe(1)
		})
	})

	describe('delay', () => {
		it('resolves after at least ms (real timing)', async () => {
			const scheduler = new BrowserScheduler()
			const start = performance.now()
			await scheduler.delay(20)
			expect(performance.now() - start).toBeGreaterThanOrEqual(15)
		})

		it('rejects immediately with the reason when the signal is already aborted', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			const reason = new Error('pre-aborted delay')
			controller.abort(reason)

			await expect(scheduler.delay(50, { signal: controller.signal })).rejects.toBe(reason)
		})

		it('rejects with the reason and skips the timer when aborted before the deadline', async () => {
			const scheduler = new BrowserScheduler()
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

			// Past the original deadline, the cleared timer never resolves it.
			await waitForDelay(50)
			expect(resolved.value).toBe(false)
		})

		it('leaves caller-owned listener methods untouched after a completed delay', async () => {
			const scheduler = new BrowserScheduler()
			const controller = new AbortController()
			const { added, removed } = instrumentSignal(controller.signal)

			await scheduler.delay(5, { signal: controller.signal })
			expect(added.count).toBe(0)
			expect(removed.count).toBe(0)
		})
	})
})
