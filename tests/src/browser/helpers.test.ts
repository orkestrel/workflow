import { createRecorder } from '@orkestrel/test'
import { readHostPair } from '@src/browser'
import { afterEach, describe, expect, it } from 'vitest'
import { HostGlobals } from '../../setupBrowser.js'

describe('readHostPair', () => {
	const globals = new HostGlobals()

	afterEach(() => {
		globals.restore()
	})

	it('reads both named functions and passes the callback and the handle through on the global', () => {
		const requests = createRecorder<readonly [unknown, unknown]>()
		const clears = createRecorder<readonly [unknown, unknown]>()
		globals.stub('FIXTURE_REQUEST', function (this: unknown, callback: unknown) {
			requests.handler(this, callback)
			return 41
		})
		globals.stub('FIXTURE_CLEAR', function (this: unknown, handle: unknown) {
			clears.handler(this, handle)
		})
		const pair = readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')
		const callback = createRecorder<readonly []>().handler
		expect(pair?.request(callback)).toBe(41)
		pair?.clear(41)
		expect(requests.calls).toStrictEqual([[globalThis, callback]])
		expect(requests.calls[0]?.[1]).toBe(callback)
		expect(clears.calls).toStrictEqual([[globalThis, 41]])
	})

	it('returns the handle as a number when the host returns a numeric string', () => {
		globals.stub('FIXTURE_REQUEST', () => '42')
		globals.stub('FIXTURE_CLEAR', () => undefined)
		const handle = readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')?.request(() => undefined)
		expect(handle).toBe(42)
	})

	it('returns nothing from the `clear` method even when the host function returns a value', () => {
		globals.stub('FIXTURE_REQUEST', () => 1)
		globals.stub('FIXTURE_CLEAR', () => 'cleared')
		expect(readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')?.clear(1)).toBeUndefined()
	})

	it.each([
		['only the request function is absent', undefined, Math.abs],
		['only the clear function is absent', Math.abs, undefined],
		['neither function is present', undefined, undefined],
		['the request member is not a function', 'request', Math.abs],
		['the clear member is not a function', Math.abs, { clear: true }],
	] satisfies ReadonlyArray<readonly [string, unknown, unknown]>)(
		'returns `undefined` when %s',
		(_title, request, clear) => {
			globals.stub('FIXTURE_REQUEST', request)
			globals.stub('FIXTURE_CLEAR', clear)
			expect(readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')).toBeUndefined()
		},
	)

	it('returns `undefined` for names the global does not hold', () => {
		expect(readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')).toBeUndefined()
	})

	it('reads the global members at each call rather than once', () => {
		globals.stub('FIXTURE_REQUEST', () => 1)
		globals.stub('FIXTURE_CLEAR', () => undefined)
		expect(readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')).toBeDefined()
		globals.remove('FIXTURE_CLEAR')
		expect(readHostPair('FIXTURE_REQUEST', 'FIXTURE_CLEAR')).toBeUndefined()
	})
})
