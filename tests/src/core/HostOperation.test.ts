import { createAbort } from '@orkestrel/abort'
import { createRecorder, waitForAbort, waitForDelay } from '@orkestrel/test'
import { HostOperation, isWorkflowError } from '@src/core'
import { describe, expect, it } from 'vitest'
import { recordSignalListeners } from '../../setup.js'

describe('HostOperation', () => {
	it('resolves after a synchronous completion and calls the returned abort closure one time', async () => {
		const aborts = createRecorder<readonly []>()
		const operation = new HostOperation((complete) => {
			complete()
			return aborts.handler
		})
		await expect(operation.promise).resolves.toBeUndefined()
		expect(aborts.count).toBe(1)
	})

	it('resolves after an asynchronous completion without calling the abort closure', async () => {
		const gate = createAbort()
		const aborts = createRecorder<readonly []>()
		const operation = new HostOperation((complete) => {
			void waitForAbort(gate.signal).then(complete)
			return aborts.handler
		})
		gate.abort()
		await expect(operation.promise).resolves.toBeUndefined()
		expect(aborts.count).toBe(0)
	})

	it('rejects with the exact failure value and calls the abort closure', async () => {
		const reason = { code: 'HOST' }
		const gate = createAbort()
		const aborts = createRecorder<readonly []>()
		const operation = new HostOperation((_complete, fail) => {
			void waitForAbort(gate.signal).then(() => fail(reason))
			return aborts.handler
		})
		gate.abort()
		await expect(operation.promise).rejects.toBe(reason)
		expect(aborts.count).toBe(1)
	})

	it('rejects with the exact error a throwing start function raises', async () => {
		const error = new Error('arming failed')
		const operation = new HostOperation(() => {
			throw error
		})
		await expect(operation.promise).rejects.toBe(error)
	})

	it('keeps the first settlement when a failure and an abort follow a completion', async () => {
		const controller = new AbortController()
		const aborts = createRecorder<readonly []>()
		const operation = new HostOperation(
			(complete, fail) => {
				complete()
				fail(new Error('late failure'))
				return aborts.handler
			},
			{ signal: controller.signal },
		)
		controller.abort('late abort')
		await expect(operation.promise).resolves.toBeUndefined()
		// delay-control: no event marks a skipped abort-closure call, and one host turn flushes a late one
		await waitForDelay(0)
		expect(aborts.count).toBe(1)
	})

	it('keeps the first failure when a completion follows it', async () => {
		const first = new Error('first failure')
		const operation = new HostOperation((complete, fail) => {
			fail(first)
			complete()
			fail(new Error('second failure'))
			return () => undefined
		})
		await expect(operation.promise).rejects.toBe(first)
	})

	it('rejects with the exact caller reason and arms nothing when the signal is already aborted', async () => {
		const controller = new AbortController()
		const reason = new Error('aborted before arming')
		controller.abort(reason)
		const starts = createRecorder<readonly []>()
		const operation = new HostOperation(
			() => {
				starts.handler()
				return () => undefined
			},
			{ signal: controller.signal },
		)
		await expect(operation.promise).rejects.toBe(reason)
		expect(starts.count).toBe(0)
	})

	it('rejects with the exact caller reason and calls the abort closure when the signal aborts mid-operation', async () => {
		const controller = new AbortController()
		const reason = { command: 'stop' }
		const aborts = createRecorder<readonly []>()
		const operation = new HostOperation(() => aborts.handler, { signal: controller.signal })
		controller.abort(reason)
		await expect(operation.promise).rejects.toBe(reason)
		expect(aborts.count).toBe(1)
	})

	it('keeps the caller reason when the abort closure throws', async () => {
		const controller = new AbortController()
		const operation = new HostOperation(
			() => () => {
				throw new Error('abort closure failed')
			},
			{ signal: controller.signal },
		)
		controller.abort('caller reason')
		await expect(operation.promise).rejects.toBe('caller reason')
	})

	it('keeps the completion when the abort closure throws after a synchronous completion', async () => {
		const operation = new HostOperation((complete) => {
			complete()
			return () => {
				throw new Error('abort closure failed')
			}
		})
		await expect(operation.promise).resolves.toBeUndefined()
	})

	it.each([
		['a plain object signal', { signal: {} }],
		['a string signal', { signal: 'aborted' }],
		['an unknown key', { priority: 'user' }],
		['a non-object bag', 7],
	])('rejects %s with a `SCHEDULE` error before arming host work', async (_label, options) => {
		const starts = createRecorder<readonly []>()
		const operation: unknown = Reflect.construct(HostOperation, [
			() => {
				starts.handler()
				return () => undefined
			},
			options,
		])
		if (!(operation instanceof HostOperation)) throw new Error('expected a HostOperation instance')
		const error: unknown = await operation.promise.catch((caught: unknown) => caught)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'SCHEDULE', context: { door: 'new HostOperation' } })
		expect(starts.count).toBe(0)
	})

	it('rejects a signal that passes the guard but cannot be linked with a `SCHEDULE` error carrying the link failure', async () => {
		const controller = new AbortController()
		Object.setPrototypeOf(controller.signal, null)
		const starts = createRecorder<readonly []>()
		const operation = new HostOperation(
			() => {
				starts.handler()
				return () => undefined
			},
			{ signal: controller.signal },
		)
		const error: unknown = await operation.promise.catch((caught: unknown) => caught)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'SCHEDULE', context: { door: 'new HostOperation' } })
		expect(Reflect.get(Object(error), 'cause')).toBeInstanceOf(Error)
		expect(starts.count).toBe(0)
	})

	it('never calls the listener methods of a caller signal', async () => {
		const completing = new AbortController()
		const aborting = new AbortController()
		const registrations = recordSignalListeners([completing.signal, aborting.signal])
		const completion = new HostOperation(
			(complete) => {
				complete()
				return () => undefined
			},
			{ signal: completing.signal },
		)
		const abortion = new HostOperation(() => () => undefined, { signal: aborting.signal })
		aborting.abort('caller reason')
		await expect(completion.promise).resolves.toBeUndefined()
		await expect(abortion.promise).rejects.toBe('caller reason')
		expect(registrations.count).toBe(0)
	})

	it('accepts an absent bag and an absent signal', async () => {
		const operations = [
			new HostOperation((complete) => {
				complete()
				return () => undefined
			}),
			new HostOperation((complete) => {
				complete()
				return () => undefined
			}, {}),
		]
		await expect(Promise.all(operations.map((operation) => operation.promise))).resolves.toEqual([
			undefined,
			undefined,
		])
	})
})
