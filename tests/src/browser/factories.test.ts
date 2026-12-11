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
	] satisfies ReadonlyArray<
		readonly [string, () => FlowPacerInterface, new () => FlowPacerInterface]
	>)('returns a working pacer interface from the `%s` function', async (_name, create, face) => {
		const pacer: FlowPacerInterface = create()
		expect(pacer).toBeInstanceOf(face)
		await expect(pacer.yield()).resolves.toBeUndefined()
		await expect(pacer.delay(5)).resolves.toBeUndefined()
	})

	it.each([
		['createBrowserPacer', createBrowserPacer],
		['createFramePacer', createFramePacer],
		['createIdlePacer', createIdlePacer],
	] satisfies ReadonlyArray<readonly [string, () => FlowPacerInterface]>)(
		'returns independent instances from the `%s` function whose aborts do not cross',
		async (_name, create) => {
			const first = create()
			const second = create()
			const controller = new AbortController()
			const reason = new Error('only the first')
			const pendingSecond = second.yield()
			const pendingFirst = first.yield({ signal: controller.signal })
			controller.abort(reason)
			await expect(pendingFirst).rejects.toBe(reason)
			await expect(pendingSecond).resolves.toBeUndefined()
			await expect(first.yield()).resolves.toBeUndefined()
		},
	)
})
