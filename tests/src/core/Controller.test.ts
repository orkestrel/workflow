import { describe, expect, it } from 'vitest'
import { createAbort } from '@orkestrel/abort'
import { captureError, createRecorder, waitForDelay } from '@orkestrel/test'
import type { ControllerOptions } from '@src/core'
import { Controller, isWorkflowError } from '@src/core'
import { buildController, rejectWorkflowSpawn } from '../../setup.js'

describe('Controller', () => {
	it('reflects the unit id, input, signal, and aborted state', () => {
		const { controller, id } = buildController<string, number>('payload')
		expect(controller.id).toBe(id)
		expect(controller.input).toBe('payload')
		expect(controller.signal).toBeInstanceOf(AbortSignal)
		expect(controller.aborted).toBe(false)
	})

	it('fires the signal with the reason and flips aborted when aborted', () => {
		const { controller } = buildController<string, number>('payload')
		const reason = new Error('cancelled')
		controller.abort(reason)
		expect(controller.aborted).toBe(true)
		expect(controller.signal.aborted).toBe(true)
		expect(controller.signal.reason).toBe(reason)
	})

	it('resolves wait immediately when the signal is already aborted', async () => {
		const { controller } = buildController<string, number>('payload')
		controller.abort()
		await expect(controller.wait()).resolves.toBeUndefined()
	})

	it('parks wait across delays until abort without timer polling', async () => {
		const { controller } = buildController<string, number>('payload')
		const settled = createRecorder<readonly []>()
		const waiting = controller.wait().then(() => settled.handler())

		// B1 regression: a busy-yield `wait` (setTimeout(0)) would resolve within a
		// macrotask. Park across several real macrotasks and assert it is STILL pending.
		await waitForDelay(0)
		await waitForDelay(5)
		await waitForDelay(5)
		expect(settled.count).toBe(0)
		expect(controller.aborted).toBe(false)

		// Only the abort releases it.
		controller.abort()
		await waiting
		expect(settled.count).toBe(1)
	})

	it('resolves wait the moment a gated abort fires', async () => {
		const { controller } = buildController<string, number>('payload')
		const gate = Promise.withResolvers<void>()
		const settled = createRecorder<readonly []>()
		const waiting = controller.wait().then(() => settled.handler())
		// The abort is wired to the gate — `wait` resolves only once the gate opens.
		void gate.promise.then(() => controller.abort())

		await waitForDelay(5)
		expect(settled.count).toBe(0)

		gate.resolve()
		await waiting
		expect(settled.count).toBe(1)
	})

	it('delegates spawn to the injected callback and returns its promise', async () => {
		const calls = createRecorder<readonly [number]>()
		const { controller } = buildController<number, number>(7, (input) => {
			calls.handler(input)
			return Promise.resolve(input * 2)
		})
		const result = await controller.spawn(21)
		expect(result).toBe(42)
		expect(calls.calls).toEqual([[21]])
	})

	it('parks wait on the exposed signal and resolves when a parent fires', async () => {
		// Faithful to the Runner's real wiring: the Controller's `signal` is the queue
		// attempt's signal, which ANY-combines the unit's own `Abort` with parent signals
		// (the runner-level abort, the per-attempt timeout). `wait()` must park on THAT
		// exposed signal, so a parent firing (here a runner-level abort, the unit's own abort
		// never touched) wakes it. A `wait` that parked on the unit `#abort` instead of the
		// exposed `signal` would hang forever when only the parent aborts.
		const unit = createAbort()
		const parent = createAbort()
		const signal = AbortSignal.any([unit.signal, parent.signal])
		const controller = new Controller<string, number>('payload', {
			id: crypto.randomUUID(),
			abort: unit,
			signal,
			spawn: () => Promise.reject(new Error('no spawn')),
		})
		const settled = createRecorder<readonly []>()
		const waiting = controller.wait().then(() => settled.handler())
		// Park across real macrotasks — neither signal has fired, so it must stay pending.
		await waitForDelay(5)
		expect(settled.count).toBe(0)
		// Fire the PARENT only — the unit's own abort is never called.
		parent.abort(new Error('runner abort'))
		await waiting
		expect(settled.count).toBe(1)
		// The exposed signal aborted; `aborted` (the unit `#abort`) stays false — proof
		// `wait` keyed off the combined `signal`, not the unit's own cancellation.
		expect(controller.signal.aborted).toBe(true)
		expect(controller.aborted).toBe(false)
	})

	it('carries an undefined input through without refusing it', () => {
		const abort = createAbort()
		const controller = new Controller<undefined, number>(undefined, {
			id: 'unit',
			abort,
			signal: abort.signal,
			spawn: () => Promise.resolve(1),
		})
		expect(controller.input).toBeUndefined()
		expect(controller.id).toBe('unit')
	})

	it.for<readonly [string, Readonly<Record<string, unknown>> | undefined]>([
		['no bag', undefined],
		['an empty id', { id: '' }],
		['a non-signal signal', { signal: {} }],
		['a missing abort', { abort: undefined }],
		['a non-function spawn', { spawn: 'no' }],
		['an undeclared key', { extra: true }],
	])('refuses %s with SCHEDULE', ([, override]) => {
		const abort = createAbort()
		const valid = {
			id: 'unit',
			abort,
			signal: abort.signal,
			spawn: rejectWorkflowSpawn,
		}
		const bag = override === undefined ? undefined : { ...valid, ...override }

		const error = captureError(() => Reflect.construct(Controller, ['payload', bag]))

		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it('refuses an empty bag with SCHEDULE', () => {
		const error = captureError(() => Reflect.construct(Controller, ['payload', {}]))

		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it.for<readonly [string, unknown]>([
		['a plain object', {}],
		[
			'a non-callable abort member',
			{ aborted: false, signal: new AbortController().signal, abort: 42 },
		],
		['a missing signal member', { aborted: false, abort: () => {} }],
		['a missing aborted member', { signal: new AbortController().signal, abort: () => {} }],
		['a string', 'no'],
	])('refuses %s as the abort handle with SCHEDULE', ([, handle]) => {
		const abort = createAbort()

		const error = captureError(() =>
			Reflect.construct(Controller, [
				'payload',
				{
					id: 'unit',
					abort: handle,
					signal: abort.signal,
					spawn: rejectWorkflowSpawn,
				},
			]),
		)

		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it('reads each checked bag field once, so a getter cannot swap a value after its check', async () => {
		const unit = createAbort()
		const reads: string[] = []
		const options: ControllerOptions<string, number> = {
			id: 'unit',
			abort: unit,
			signal: unit.signal,
			spawn: rejectWorkflowSpawn,
		}
		// The first read of each field returns the checked value; every later read returns an invalid one.
		Object.defineProperties(
			options,
			Object.fromEntries(
				Object.entries(options).map(([key, value]) => [
					key,
					{
						enumerable: true,
						get: () => {
							reads.push(key)
							return reads.filter((read) => read === key).length === 1 ? value : 'swapped'
						},
					},
				]),
			),
		)

		const controller = new Controller<string, number>('payload', options)

		expect([...reads].sort()).toEqual(['abort', 'id', 'signal', 'spawn'])
		expect(controller.id).toBe('unit')
		expect(controller.signal).toBe(unit.signal)
		controller.abort()
		expect(unit.aborted).toBe(true)
		expect(controller.aborted).toBe(true)
		await expect(controller.spawn('four')).rejects.toThrow('no spawn')
	})

	it('runs the id, abort, signal, and spawn getters strictly once each', () => {
		const unit = createAbort()
		const counts = { id: 0, abort: 0, signal: 0, spawn: 0 }
		const options: ControllerOptions<string, number> = {
			id: 'unit',
			abort: unit,
			signal: unit.signal,
			spawn: rejectWorkflowSpawn,
		}
		Object.defineProperties(options, {
			id: {
				enumerable: true,
				get: () => {
					counts.id += 1
					return 'unit'
				},
			},
			abort: {
				enumerable: true,
				get: () => {
					counts.abort += 1
					return unit
				},
			},
			signal: {
				enumerable: true,
				get: () => {
					counts.signal += 1
					return unit.signal
				},
			},
			spawn: {
				enumerable: true,
				get: () => {
					counts.spawn += 1
					return rejectWorkflowSpawn
				},
			},
		})

		const controller = new Controller<string, number>('payload', options)
		controller.abort()

		expect(counts).toEqual({ id: 1, abort: 1, signal: 1, spawn: 1 })
		expect(controller.id).toBe('unit')
		expect(controller.signal).toBe(unit.signal)
	})

	it.for(['id', 'abort', 'signal', 'spawn'])(
		'turns a throwing %s getter into a SCHEDULE error, never the raw one',
		(key) => {
			const unit = createAbort()
			const fault = new Error('getter exploded')
			const bag = { id: 'unit', abort: unit, signal: unit.signal, spawn: rejectWorkflowSpawn }
			Object.defineProperty(bag, key, {
				enumerable: true,
				get: () => {
					throw fault
				},
			})

			const error = captureError(() => Reflect.construct(Controller, ['payload', bag]))

			expect(error).not.toBe(fault)
			expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
		},
	)

	it('stores the positional input as the same reference, and accepts undefined', () => {
		const input = { nested: { value: 1 } }
		const unit = createAbort()
		const options: ControllerOptions<typeof input | undefined, number> = {
			id: 'unit',
			abort: unit,
			signal: unit.signal,
			spawn: rejectWorkflowSpawn,
		}

		const held = new Controller<typeof input | undefined, number>(input, options)
		const absent = new Controller<typeof input | undefined, number>(undefined, options)

		expect(held.input).toBe(input)
		expect(absent.input).toBeUndefined()
	})

	it('resolves multiple concurrent waits on a single abort', async () => {
		// Defensive: a handler (or composed helpers) may park more than once on the same
		// controller. Each `wait()` registers its own one-shot listener; one abort must
		// release every outstanding wait — none left dangling.
		const { controller } = buildController<string, number>('payload')
		const settled = createRecorder<readonly []>()
		const waits = [
			controller.wait().then(() => settled.handler()),
			controller.wait().then(() => settled.handler()),
			controller.wait().then(() => settled.handler()),
		]
		await waitForDelay(5)
		expect(settled.count).toBe(0)
		controller.abort()
		await Promise.all(waits)
		expect(settled.count).toBe(3)
	})
})
