import type { FlowPacerInterface } from '@src/core'
import {
	BrowserPacer,
	createBrowserPacer,
	createFramePacer,
	createIdlePacer,
	FramePacer,
	IdlePacer,
} from '@src/browser'
import { describe, expect, it } from 'vitest'

describe('browser pacer factories', () => {
	it.each([
		['createBrowserPacer', createBrowserPacer, BrowserPacer],
		['createFramePacer', createFramePacer, FramePacer],
		['createIdlePacer', createIdlePacer, IdlePacer],
	] satisfies readonly (readonly [
		string,
		() => FlowPacerInterface,
		new () => FlowPacerInterface,
	])[])('returns a working pacer interface from %s', async (_name, create, face) => {
		const pacer: FlowPacerInterface = create()
		expect(pacer).toBeInstanceOf(face)
		await expect(pacer.yield()).resolves.toBeUndefined()
		await expect(pacer.delay(5)).resolves.toBeUndefined()
	})

	it.each([createBrowserPacer, createFramePacer, createIdlePacer])(
		'returns independent instances whose aborts do not cross',
		async (create) => {
			const first = create()
			const second = create()
			const controller = new AbortController()
			const reason = new Error('only the first')
			controller.abort(reason)
			await expect(first.yield({ signal: controller.signal })).rejects.toBe(reason)
			await expect(second.yield()).resolves.toBeUndefined()
			await expect(first.yield()).resolves.toBeUndefined()
		},
	)
})
