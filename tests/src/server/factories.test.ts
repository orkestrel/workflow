import type { FlowPacerInterface } from '@src/core'
import { createNodePacer, NodePacer } from '@src/server'
import { describe, expect, it } from 'vitest'

describe('createNodePacer', () => {
	it('returns a pacer interface backed by the Node face', async () => {
		const pacer: FlowPacerInterface = createNodePacer()
		expect(pacer).toBeInstanceOf(NodePacer)
		await expect(pacer.yield()).resolves.toBeUndefined()
		await expect(pacer.delay(5)).resolves.toBeUndefined()
	})

	it('rejects the `delay` method with the exact reason when the signal is already aborted', async () => {
		const pacer = createNodePacer()
		const controller = new AbortController()
		const reason = new Error('cancelled')
		controller.abort(reason)
		await expect(pacer.delay(20, { signal: controller.signal })).rejects.toBe(reason)
	})

	it('resolves the `yield` method after a rejected `delay` call on the same pacer', async () => {
		const pacer = createNodePacer()
		const controller = new AbortController()
		controller.abort(new Error('cancelled'))
		await expect(pacer.delay(20, { signal: controller.signal })).rejects.toBeInstanceOf(Error)
		await expect(pacer.yield()).resolves.toBeUndefined()
	})

	it('returns independent instances whose aborts do not cross', async () => {
		const first = createNodePacer()
		const second = createNodePacer()
		const controller = new AbortController()
		const reason = new Error('only the first')
		const pendingSecond = second.delay(20)
		const pendingFirst = first.delay(20, { signal: controller.signal })
		controller.abort(reason)
		await expect(pendingFirst).rejects.toBe(reason)
		await expect(pendingSecond).resolves.toBeUndefined()
		await expect(first.yield()).resolves.toBeUndefined()
	})
})
