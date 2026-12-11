import type { FlowPacerInterface } from '@src/core'
import { waitForDelay } from '@orkestrel/test'
import { createNodePacer, NodePacer } from '@src/server'
import { describe, expect, it } from 'vitest'

describe('createNodePacer', () => {
	it('returns a pacer interface backed by the Node face', async () => {
		const pacer: FlowPacerInterface = createNodePacer()
		expect(pacer).toBeInstanceOf(NodePacer)
		await expect(pacer.yield()).resolves.toBeUndefined()
		await expect(pacer.delay(5)).resolves.toBeUndefined()
	})

	it('rejects delay with the exact reason when the signal is already aborted', async () => {
		const pacer = createNodePacer()
		const controller = new AbortController()
		const reason = new Error('cancelled')
		controller.abort(reason)
		await expect(pacer.delay(20, { signal: controller.signal })).rejects.toBe(reason)
		await waitForDelay(0)
		await expect(pacer.yield()).resolves.toBeUndefined()
	})

	it('returns independent instances whose aborts do not cross', async () => {
		const first = createNodePacer()
		const second = createNodePacer()
		const controller = new AbortController()
		const reason = new Error('only the first')
		controller.abort(reason)
		await expect(first.delay(20, { signal: controller.signal })).rejects.toBe(reason)
		await expect(second.yield()).resolves.toBeUndefined()
		await expect(second.delay(5)).resolves.toBeUndefined()
		await expect(first.yield()).resolves.toBeUndefined()
	})
})
