import type { FlowRunnerEventMap } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { attempt } from '@orkestrel/contract'
import { isQueueError, QueueError } from '@orkestrel/queue'
import {
	createRecorder,
	createRecorders,
	waitForAbort,
	waitForCondition,
	waitForDelay,
	waitForEvent,
} from '@orkestrel/test'
import { createFlowRunner, FlowRunner, isWorkflowError } from '@src/core'
import { describe, expect, it } from 'vitest'

const FLOW_EVENTS = ['start', 'launch', 'spawn', 'complete', 'fail', 'finish', 'abort'] as const

describe('FlowRunner', () => {
	it('returns results in declared order even when later inputs finish first', async () => {
		const gate = createAbort()
		const completions = createRecorder<readonly [string]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				if (controller.input === 1) await waitForAbort(gate.signal)
				return controller.input * 10
			},
		})
		runner.emitter.on('complete', completions.handler)
		const run = runner.execute([1, 2, 3])
		await waitForCondition('the two later inputs completed', () => completions.count === 2)
		gate.abort()
		expect(await run).toEqual([10, 20, 30])
	})

	it('resolves an empty `inputs` array to an empty array', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		expect(await runner.execute([])).toEqual([])
	})

	it('runs spawned siblings and orders them after the declared units', async () => {
		const ran = createRecorder<readonly [number]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: (controller) => {
				ran.handler(controller.input)
				if (controller.input < 10) void controller.spawn(controller.input + 100)
				return controller.input
			},
		})
		expect(await runner.execute([1, 2, 3])).toEqual([1, 2, 3, 101, 102, 103])
		expect(ran.calls.map(([input]) => input).toSorted((a, b) => a - b)).toEqual([
			1, 2, 3, 101, 102, 103,
		])
	})

	it('awaits the transitive spawn closure of a nested chain', async () => {
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: (controller) => {
				if (controller.input < 3) void controller.spawn(controller.input + 1)
				return controller.input
			},
		})
		expect(await runner.execute([1])).toEqual([1, 2, 3])
	})

	it('drains a fan-out at concurrency 1 without self-starvation', async () => {
		const ran = createRecorder<readonly [string]>()
		const runner = createFlowRunner<string, string>({
			concurrency: 1,
			handler: (controller) => {
				ran.handler(controller.input)
				if (controller.input === 'parent') void controller.spawn('child')
				return controller.input
			},
		})
		expect(await runner.execute(['parent'])).toEqual(['parent', 'child'])
		expect(ran.calls).toEqual([['parent'], ['child']])
	})

	it('drains a depth 50 spawn chain without an early drain or a hang', async () => {
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			handler: (controller) => {
				if (controller.input < 50) void controller.spawn(controller.input + 1)
				return controller.input
			},
		})
		expect(await runner.execute([0])).toEqual(Array.from({ length: 51 }, (_, index) => index))
		expect(runner.count).toBe(0)
	})

	it('orders results by spawn order rather than completion order', async () => {
		const gates = [1, 2, 3].map(() => Promise.withResolvers<void>())
		const launches = createRecorder<readonly [string]>()
		const completions = createRecorder<readonly [string]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 8,
			handler: async (controller) => {
				if (controller.input === 0) {
					void controller.spawn(1)
					void controller.spawn(2)
					void controller.spawn(3)
					return controller.input
				}
				await gates[controller.input - 1]?.promise
				return controller.input
			},
		})
		runner.emitter.on('launch', launches.handler)
		runner.emitter.on('complete', completions.handler)
		const run = runner.execute([0])
		await waitForCondition('the parent and three children launched', () => launches.count === 4)
		gates[2]?.resolve()
		await waitForCondition(
			'the parent and the third child completed',
			() => completions.count === 2,
		)
		gates[1]?.resolve()
		await waitForCondition('the second child completed', () => completions.count === 3)
		gates[0]?.resolve()
		expect(await run).toEqual([0, 1, 2, 3])
	})

	it('bounds in-flight handlers by the `concurrency` option', async () => {
		const gate = Promise.withResolvers<void>()
		const launches = createRecorder<readonly [string]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 2,
			handler: async (controller) => {
				await gate.promise
				return controller.input
			},
		})
		runner.emitter.on('launch', launches.handler)
		const run = runner.execute([1, 2, 3, 4, 5])
		await waitForCondition('two units launched', () => launches.count === 2)
		// delay-control: no event marks a withheld dispatch, and one host turn flushes the queue
		await waitForDelay(0)
		expect(launches.count).toBe(2)
		gate.resolve()
		expect(await run).toEqual([1, 2, 3, 4, 5])
		expect(new Set(launches.calls.map(([id]) => id)).size).toBe(5)
	})

	it('preserves `undefined` values, falsy values, and object results at their declared index', async () => {
		const palette: readonly unknown[] = [0, '', false, null, undefined, { ok: true }]
		const gate = createAbort()
		const parked = createRecorder<readonly [number]>()
		const runner = createFlowRunner<number, unknown>({
			concurrency: 6,
			handler: async (controller) => {
				if (controller.input % 3 === 0) {
					parked.handler(controller.input)
					await waitForAbort(gate.signal)
				}
				return palette[controller.input % palette.length]
			},
		})
		const inputs = Array.from({ length: 24 }, (_, index) => index)
		const run = runner.execute(inputs)
		await waitForCondition('six parked units fill every slot', () => parked.count === 6)
		gate.abort()
		expect(await run).toEqual(inputs.map((input) => palette[input % palette.length]))
	})

	it('reports the launched and unsettled units through the `count` getter', async () => {
		const gate = Promise.withResolvers<void>()
		const launches = createRecorder<readonly [string]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				await gate.promise
				return controller.input
			},
		})
		runner.emitter.on('launch', launches.handler)
		expect([runner.count, runner.stopped]).toEqual([0, false])
		const run = runner.execute([1, 2, 3])
		await waitForCondition('three units launched', () => launches.count === 3)
		expect(runner.count).toBe(3)
		gate.resolve()
		await run
		expect(runner.count).toBe(0)
	})

	it('applies per-entry retries from the `entries` resolver over the runner default', async () => {
		const runs = createRecorder<readonly [string, number]>()
		const runner = createFlowRunner<string, string>({
			concurrency: 1,
			entries: (input) => (input === 'retry' ? { retries: 2 } : { retries: 0 }),
			handler: (controller) => {
				runs.handler(controller.input, controller.attempt)
				if (controller.input === 'retry' && controller.attempt < 3) throw new Error('flaky')
				if (controller.input === 'once') throw new Error('always')
				return controller.input
			},
		})
		await expect(runner.execute(['retry', 'once'])).rejects.toMatchObject({ message: 'always' })
		expect(runs.calls).toEqual([
			['retry', 1],
			['retry', 2],
			['retry', 3],
			['once', 1],
		])
	})

	it('rejects with the first failure and aborts every in-flight sibling under fail-fast', async () => {
		const failure = new Error('kaboom')
		const observed = createRecorder<readonly [boolean]>()
		const runner = createFlowRunner<string, string>({
			concurrency: 4,
			handler: async (controller) => {
				if (controller.input === 'boom') throw failure
				await waitForAbort(controller.signal)
				observed.handler(controller.aborted)
				return controller.input
			},
		})
		await expect(runner.execute(['a', 'boom', 'b'])).rejects.toBe(failure)
		await waitForCondition('both siblings observed the abort', () => observed.count === 2)
		expect(observed.calls).toEqual([[true], [true]])
		expect([runner.stopped, runner.count]).toEqual([true, 0])
	})

	it('settles with one of the thrown errors when several units fail together', async () => {
		const errors = [new Error('boom-0'), new Error('boom-1'), new Error('boom-2')]
		const failures = createRecorder<readonly [string, unknown]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 8,
			on: { fail: failures.handler },
			handler: (controller) => {
				if (controller.input < 3) throw errors[controller.input]
				return controller.input
			},
		})
		const rejection = await runner.execute([0, 1, 2, 3, 4]).catch((error: unknown) => error)
		expect(errors).toContain(rejection)
		expect(failures.count).toBe(1)
		await waitForCondition('every unit settled', () => runner.count === 0)
	})

	it('aborts siblings spawned before and after a failing spawned unit', async () => {
		const failure = new Error('child failure')
		const aborted = createRecorder<readonly [number]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 16,
			handler: async (controller) => {
				if (controller.input === 0) {
					for (const child of [10, 11, 12, 13, 14]) void controller.spawn(child)
				}
				if (controller.input === 12) throw failure
				await waitForAbort(controller.signal)
				aborted.handler(controller.input)
				return controller.input
			},
		})
		await expect(runner.execute([0])).rejects.toBe(failure)
		await waitForCondition('every sibling observed the abort', () => aborted.count === 5)
		expect(aborted.calls.map(([input]) => input).toSorted((a, b) => a - b)).toEqual([
			0, 10, 11, 13, 14,
		])
	})

	it('aborts a spawned child before it runs when its parent throws at concurrency 1', async () => {
		const failure = new Error('sync boom')
		const ran = createRecorder<readonly [number]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			handler: (controller) => {
				ran.handler(controller.input)
				if (controller.input === 1) {
					void controller.spawn(99)
					throw failure
				}
				return controller.input
			},
		})
		await expect(runner.execute([1])).rejects.toBe(failure)
		await waitForCondition('every launched unit settled', () => runner.count === 0)
		expect(ran.calls).toEqual([[1]])
		expect([runner.stopped, runner.count]).toEqual([true, 0])
	})

	it('rejects with the exact abort reason and fires every unit signal with it', async () => {
		const reasons = createRecorder<readonly [unknown]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				reasons.handler(controller.signal.reason)
				return controller.input
			},
		})
		const launches = createRecorder<readonly [string]>()
		runner.emitter.on('launch', launches.handler)
		const run = runner.execute([1, 2, 3])
		await waitForCondition('three units launched', () => launches.count === 3)
		const aborting = runner.abort('shutdown')
		await expect(run).rejects.toBe('shutdown')
		await aborting
		expect(reasons.calls).toEqual([['shutdown'], ['shutdown'], ['shutdown']])
		expect([runner.stopped, runner.count]).toEqual([true, 0])
	})

	it('keeps the first abort reason and returns the same barrier on a repeated abort', async () => {
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const launches = createRecorder<readonly [string]>()
		runner.emitter.on('launch', launches.handler)
		const run = runner.execute([1, 2])
		await waitForCondition('two units launched', () => launches.count === 2)
		const first = new Error('first')
		const aborting = runner.abort(first)
		expect(runner.abort(new Error('second'))).toBe(aborting)
		await expect(run).rejects.toBe(first)
		await aborting
	})

	it('keeps a run open while a unit waits and drains it only after an abort', async () => {
		const settled = createRecorder<readonly []>()
		const runner = createFlowRunner<number, number>({
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1]).then(settled.handler, settled.handler)
		await launched
		// delay-control: no event marks a run that stays open, and one host turn flushes an early drain
		await waitForDelay(0)
		expect([settled.count, runner.count]).toEqual([0, 1])
		const aborting = runner.abort()
		await run
		await aborting
		expect([settled.count, runner.count]).toEqual([1, 0])
	})

	it('rejects with the synthesized abort error when the `destroy` method runs mid-run', async () => {
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const launches = createRecorder<readonly [string]>()
		runner.emitter.on('launch', launches.handler)
		const run = runner.execute([1, 2, 3])
		await waitForCondition('three units launched', () => launches.count === 3)
		const destroying = runner.destroy()
		const error: unknown = await run.catch((caught: unknown) => caught)
		expect(error).toBeInstanceOf(Error)
		expect(error).toMatchObject({ message: 'runner aborted' })
		await destroying
		expect([runner.stopped, runner.count, runner.emitter.destroyed]).toEqual([true, 0, true])
	})

	it('rejects a second `execute` call with a `TRANSITION` error', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		await runner.execute([1])
		const error: unknown = await runner.execute([2]).catch((caught: unknown) => caught)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'TRANSITION', message: 'Runner has already executed' })
	})

	it('rejects an `execute` call on a destroyed runner with a `TRANSITION` error', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const destroying = runner.destroy()
		expect(runner.destroy()).toBe(destroying)
		expect(runner.stopped).toBe(true)
		await destroying
		await expect(runner.execute([1])).rejects.toMatchObject({
			code: 'TRANSITION',
			message: 'Runner is stopped',
		})
	})

	it('throws from a captured `spawn` method after the run settles', async () => {
		const captured = createRecorder<readonly [(input: number) => Promise<number>]>()
		const runner = createFlowRunner<number, number>({
			handler: (controller) => {
				captured.handler(controller.spawn.bind(controller))
				return controller.input
			},
		})
		await runner.execute([1])
		const spawn = captured.calls[0]?.[0]
		expect(() => spawn?.(2)).toThrow('Spawn is unavailable outside an active run')
	})

	it('throws from a controller `spawn` method after a `stop` call before creating observable work', async () => {
		const gate = Promise.withResolvers<void>()
		const captured = createRecorder<readonly [(input: number) => Promise<number>]>()
		const spawns = createRecorder<readonly [string, string | undefined]>()
		const runner = createFlowRunner<number, number>({
			handler: async (controller) => {
				captured.handler(controller.spawn.bind(controller))
				await gate.promise
				return controller.input
			},
		})
		runner.emitter.on('spawn', spawns.handler)
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const stopping = runner.stop()
		expect(() => captured.calls[0]?.[0](2)).toThrow('Spawn is unavailable outside an active run')
		expect([runner.count, spawns.count]).toEqual([1, 0])
		gate.resolve()
		await run
		await stopping
	})
})

describe('FlowRunner attempts', () => {
	it('builds one controller per attempt with a stable `id` field and attempts 1, 2, and 3', async () => {
		const seen = createRecorder<readonly [string, number]>()
		const runner = createFlowRunner<number, number>({
			retries: 2,
			handler: (controller) => {
				seen.handler(controller.id, controller.attempt)
				if (controller.attempt < 3) throw new Error(`attempt ${controller.attempt} failed`)
				return controller.input
			},
		})
		const launches = createRecorder<readonly [string]>()
		runner.emitter.on('launch', launches.handler)
		expect(await runner.execute([5])).toEqual([5])
		expect(seen.calls.map(([, count]) => count)).toEqual([1, 2, 3])
		expect(new Set(seen.calls.map(([id]) => id)).size).toBe(1)
		expect(launches.calls).toEqual(seen.calls.map(([id]) => [id]))
	})

	it('builds a distinct controller object for each attempt', async () => {
		const controllers = createRecorder<readonly [object]>()
		const runner = createFlowRunner<number, number>({
			retries: 1,
			handler: (controller) => {
				controllers.handler(controller)
				if (controller.attempt === 1) throw new Error('first attempt fails')
				return controller.input
			},
		})
		await runner.execute([1])
		expect(controllers.count).toBe(2)
		expect(controllers.calls[0]?.[0]).not.toBe(controllers.calls[1]?.[0])
	})

	it('counts attempts per unit, so a spawned sibling starts at attempt 1', async () => {
		const seen = createRecorder<readonly [number, number]>()
		const runner = createFlowRunner<number, number>({
			retries: 1,
			handler: (controller) => {
				seen.handler(controller.input, controller.attempt)
				if (controller.input === 1 && controller.attempt === 1) {
					void controller.spawn(2)
					throw new Error('retry the parent')
				}
				return controller.input
			},
		})
		expect(await runner.execute([1])).toEqual([1, 2])
		expect(seen.calls.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])).toEqual([
			[1, 1],
			[1, 2],
			[2, 1],
		])
	})
})

describe('FlowRunner error attribution', () => {
	it('passes a handler error through as the same object', async () => {
		const failure = new Error('handler failed')
		const runner = createFlowRunner<number, number>({
			handler: () => {
				throw failure
			},
		})
		await expect(runner.execute([1])).rejects.toBe(failure)
	})

	it.each([
		['a string', 'handler string'],
		['a plain object', { command: 'handler object' }],
		['an `undefined` value', undefined],
	])('passes %s a handler throws through unchanged', async (_label, thrown) => {
		const runner = createFlowRunner<number, number>({
			handler: () => {
				throw thrown
			},
		})
		const rejection: unknown = await runner.execute([1]).then(
			() => 'resolved',
			(error: unknown) => error,
		)
		expect(rejection).toBe(thrown)
	})

	it('passes a queue error the handler itself throws through unwrapped', async () => {
		const thrown = new QueueError('handler queue failure', { code: 'invalid' })
		const runner = createFlowRunner<number, number>({
			handler: () => {
				throw thrown
			},
		})
		await expect(runner.execute([1])).rejects.toBe(thrown)
	})

	it('passes a revoked proxy a handler throws through as the same object', async () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const runner = createFlowRunner<number, number>({
			handler: () => {
				throw proxy
			},
		})
		const rejections = createRecorder<readonly [boolean]>()
		await runner.execute([1]).then(
			() => rejections.handler(false),
			(error: unknown) => rejections.handler(error === proxy),
		)
		expect(rejections.calls).toEqual([[true]])
	})

	it('passes a revoked proxy an `entries` resolver throws through as the same object', async () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const runner = createFlowRunner<number, number>({
			entries: () => {
				throw proxy
			},
			handler: (controller) => controller.input,
		})
		const rejections = createRecorder<readonly [boolean]>()
		await runner.execute([1]).then(
			() => rejections.handler(false),
			(error: unknown) => rejections.handler(error === proxy),
		)
		expect(rejections.calls).toEqual([[true]])
	})

	it.each([
		['concurrency', { concurrency: 0 }],
		['concurrency', { concurrency: 1.5 }],
		['retries', { retries: -1 }],
		['timeout', { timeout: 2_147_483_648 }],
	])('throws a `SCHEDULE` error whose cause is the queue refusal of %s', (option, change) => {
		const outcome = attempt(() => createFlowRunner({ handler: () => 0, ...change }))
		const error: unknown = Reflect.get(outcome, 'error')
		expect(outcome.success).toBe(false)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'SCHEDULE', context: { queue: 'invalid' } })
		const cause: unknown = Reflect.get(Object(error), 'cause')
		expect(isQueueError(cause)).toBe(true)
		expect(cause).toMatchObject({ code: 'invalid', context: { option } })
	})

	it('rejects with a `SCHEDULE` error when the queue refuses an entry an `entries` resolver returns', async () => {
		const runner = createFlowRunner<number, number>({
			entries: (input) => ({ retries: input === 1 ? -1 : 0 }),
			handler: (controller) => controller.input,
		})
		const error: unknown = await runner.execute([1, 2, 3]).catch((caught: unknown) => caught)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'SCHEDULE', message: expect.stringContaining('retries') })
		expect(isQueueError(Reflect.get(Object(error), 'cause'))).toBe(true)
		expect(runner.count).toBe(0)
	})

	it('rejects with a `SCHEDULE` error whose cause is the queue timeout when an attempt times out', async () => {
		const observed = createRecorder<readonly [boolean]>()
		const runner = createFlowRunner<string, string>({
			concurrency: 4,
			timeout: 10,
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				observed.handler(controller.signal.aborted)
				return controller.input
			},
		})
		const error: unknown = await runner.execute(['stall', 'a']).catch((caught: unknown) => caught)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'SCHEDULE', message: 'queue attempt timed out' })
		expect(Reflect.get(Object(error), 'cause')).toMatchObject({ code: 'timeout' })
		await waitForCondition('both units observed the abort', () => observed.count === 2)
		expect(observed.calls).toEqual([[true], [true]])
		expect([runner.stopped, runner.count]).toEqual([true, 0])
	})

	it('rejects with the exact reason of a unit that aborts itself', async () => {
		const reason = { command: 'unit abort' }
		const runner = createFlowRunner<number, number>({
			handler: async (controller) => {
				controller.abort(reason)
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		await expect(runner.execute([1])).rejects.toBe(reason)
	})

	it('rejects a live `spawn` promise with the exact runner abort reason', async () => {
		const reason = new Error('runner abort')
		const runner = createFlowRunner<number, number>({
			concurrency: 2,
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const spawned = runner.spawn(2)
		const aborting = runner.abort(reason)
		await expect(spawned).rejects.toBe(reason)
		await expect(run).rejects.toBe(reason)
		await aborting
	})

	it('rejects a never-dispatched `spawn` promise with a `SCHEDULE` error after a `stop` call and resolves the `execute` call', async () => {
		const gate = Promise.withResolvers<void>()
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			handler: async (controller) => {
				await gate.promise
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const spawned = runner.spawn(2)
		const stopping = runner.stop()
		gate.resolve()
		const error: unknown = await spawned?.catch((caught: unknown) => caught)
		expect(isWorkflowError(error)).toBe(true)
		expect(error).toMatchObject({ code: 'SCHEDULE', context: { queue: 'stopped' } })
		await expect(run).resolves.toEqual([1])
		await stopping
	})
})

describe('FlowRunner emitter', () => {
	it('emits the `start` event before any handler, then `launch` and `complete` events per unit, then the `finish` event', async () => {
		const order = createRecorder<readonly [string]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			handler: (controller) => {
				order.handler(`handler ${controller.input}`)
				return controller.input * 10
			},
		})
		const ids = createRecorder<readonly [string]>()
		runner.emitter.on('start', () => order.handler('start'))
		runner.emitter.on('launch', (id) => {
			ids.handler(id)
			order.handler('launch')
		})
		runner.emitter.on('complete', () => order.handler('complete'))
		runner.emitter.on('finish', (results) => order.handler(`finish ${results.join(',')}`))
		expect(await runner.execute([1, 2])).toEqual([10, 20])
		expect(order.calls.map(([entry]) => entry)).toEqual([
			'start',
			'launch',
			'handler 1',
			'complete',
			'launch',
			'handler 2',
			'complete',
			'finish 10,20',
		])
		expect(new Set(ids.calls.map(([id]) => id)).size).toBe(2)
	})

	it('emits a `start` event and an empty `finish` event for an empty run', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const events = createRecorders<FlowRunnerEventMap<number>, (typeof FLOW_EVENTS)[number]>(
			runner.emitter,
			FLOW_EVENTS,
		)
		expect(await runner.execute([])).toEqual([])
		expect([events.start.count, events.launch.count, events.finish.calls]).toEqual([1, 0, [[[]]]])
	})

	it('emits a `spawn` event with the child id and the parent id', async () => {
		const parents = createRecorder<readonly [number, string]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: (controller) => {
				parents.handler(controller.input, controller.id)
				if (controller.input === 1) void controller.spawn(101)
				return controller.input
			},
		})
		const events = createRecorders<FlowRunnerEventMap<number>, (typeof FLOW_EVENTS)[number]>(
			runner.emitter,
			FLOW_EVENTS,
		)
		expect(await runner.execute([1])).toEqual([1, 101])
		expect(events.spawn.calls).toEqual([[parents.calls[1]?.[1], parents.calls[0]?.[1]]])
		expect([events.complete.count, events.finish.calls]).toEqual([2, [[[1, 101]]]])
	})

	it('emits a `spawn` event with an `undefined` parent for a live `spawn` call', async () => {
		const gate = Promise.withResolvers<void>()
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				await gate.promise
				return controller.input * 10
			},
		})
		const spawns = createRecorder<readonly [string, string | undefined]>()
		runner.emitter.on('spawn', spawns.handler)
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const spawned = runner.spawn(2)
		expect(runner.count).toBe(2)
		gate.resolve()
		expect(await spawned).toBe(20)
		expect(await run).toEqual([10, 20])
		expect(spawns.calls.map(([, parent]) => parent)).toEqual([undefined])
	})

	it('emits one `fail` event then one `abort` event with the same error and no `finish` event on a failure', async () => {
		const failure = new Error('kaboom')
		const runner = createFlowRunner<string, string>({
			concurrency: 4,
			handler: async (controller) => {
				if (controller.input === 'boom') throw failure
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const events = createRecorders<FlowRunnerEventMap<string>, (typeof FLOW_EVENTS)[number]>(
			runner.emitter,
			FLOW_EVENTS,
		)
		await expect(runner.execute(['a', 'boom', 'b'])).rejects.toBe(failure)
		await waitForCondition('every unit settled', () => runner.count === 0)
		expect(events.fail.calls.map(([, error]) => error)).toEqual([failure])
		expect([events.abort.calls, events.finish.count]).toEqual([[[failure]], 0])
	})

	it('emits an `abort` event and no `fail` event on a user abort mid-run', async () => {
		const runner = createFlowRunner<number, number>({
			concurrency: 4,
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const events = createRecorders<FlowRunnerEventMap<number>, (typeof FLOW_EVENTS)[number]>(
			runner.emitter,
			FLOW_EVENTS,
		)
		const run = runner.execute([1, 2])
		await waitForCondition('two units launched', () => events.launch.count === 2)
		const reason = new Error('shutting down')
		const aborting = runner.abort(reason)
		await expect(run).rejects.toBe(reason)
		await aborting
		expect([events.abort.calls, events.fail.count, events.finish.count]).toEqual([[[reason]], 0, 0])
	})

	it('wires initial listeners from the `on` option', async () => {
		const finish = createRecorder<readonly [readonly number[]]>()
		const runner = createFlowRunner<number, number>({
			handler: (controller) => controller.input,
			on: { finish: finish.handler },
		})
		await runner.execute([1, 2])
		expect(finish.calls).toEqual([[[1, 2]]])
	})

	it('keeps the count gate balanced and routes each throw to the `error` handler when a `complete` listener throws', async () => {
		const errors = createRecorder<readonly [unknown, PropertyKey]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 8,
			error: errors.handler,
			handler: (controller) => controller.input * 2,
		})
		runner.emitter.on('complete', () => {
			throw new Error('complete observer failed')
		})
		const inputs = Array.from({ length: 30 }, (_, index) => index)
		expect(await runner.execute(inputs)).toEqual(inputs.map((input) => input * 2))
		expect(runner.count).toBe(0)
		expect(errors.calls.map(([, event]) => event)).toEqual(inputs.map(() => 'complete'))
	})

	it('keeps fail-fast when a `fail` listener throws', async () => {
		const failure = new Error('kaboom')
		const errors = createRecorder<readonly [unknown, PropertyKey]>()
		const observed = createRecorder<readonly [boolean]>()
		const runner = createFlowRunner<string, string>({
			concurrency: 4,
			error: errors.handler,
			handler: async (controller) => {
				if (controller.input === 'boom') throw failure
				await waitForAbort(controller.signal)
				observed.handler(controller.aborted)
				return controller.input
			},
		})
		runner.emitter.on('fail', () => {
			throw new Error('fail observer failed')
		})
		await expect(runner.execute(['a', 'boom', 'b'])).rejects.toBe(failure)
		await waitForCondition('both siblings observed the abort', () => observed.count === 2)
		expect(observed.calls).toEqual([[true], [true]])
		expect([runner.count, runner.stopped]).toEqual([0, true])
		expect(errors.calls.map(([, event]) => event)).toEqual(['fail'])
	})

	it('swallows a throwing `error` handler without leaving the run', async () => {
		const errors = createRecorder<readonly [unknown, PropertyKey]>()
		const runner = createFlowRunner<number, number>({
			handler: (controller) => controller.input,
			error: (error, event) => {
				errors.handler(error, event)
				throw new Error('error handler failed')
			},
		})
		runner.emitter.on('complete', () => {
			throw new Error('complete listener failed')
		})
		expect(await runner.execute([1])).toEqual([1])
		expect(errors.calls.map(([, event]) => event)).toEqual(['complete'])
	})
})

describe('FlowRunner spawn', () => {
	it('returns an `undefined` value before the `execute` call starts', () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		expect(runner.spawn(1)).toBeUndefined()
	})

	it('returns an `undefined` value after the run drains', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		await runner.execute([1])
		expect(runner.spawn(2)).toBeUndefined()
	})

	it.each(['abort', 'stop', 'destroy'] as const)(
		'returns an `undefined` value after a mid-run %s call',
		async (verb) => {
			const runner = createFlowRunner<number, number>({
				handler: async (controller) => {
					await waitForAbort(controller.signal)
					return controller.input
				},
			})
			const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
			const run = runner.execute([1]).catch(() => undefined)
			await launched
			const barrier = runner[verb]()
			expect(runner.spawn(1)).toBeUndefined()
			await Promise.all([barrier, runner.abort(), run])
		},
	)

	it('orders a `start` listener spawn after every declared input', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const spawned = createRecorder<readonly [Promise<number> | undefined]>()
		runner.emitter.on('start', () => spawned.handler(runner.spawn(3)))
		await expect(runner.execute([1, 2])).resolves.toEqual([1, 2, 3])
		await expect(spawned.calls[0]?.[0]).resolves.toBe(3)
	})
})

describe('FlowRunner pause and resume', () => {
	it('withholds the next dispatch while paused and resumes in declared order', async () => {
		const dispatched = createRecorder<readonly [number]>()
		const gate = Promise.withResolvers<void>()
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			handler: async (controller) => {
				dispatched.handler(controller.input)
				if (controller.input === 1) await gate.promise
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1, 2, 3])
		await launched
		runner.pause()
		runner.pause()
		expect(runner.paused).toBe(true)
		const completed = waitForEvent(
			(listener) => runner.emitter.once('complete', listener),
			'complete',
		)
		gate.resolve()
		await completed
		// delay-control: no event marks a withheld dispatch, and one host turn flushes the queue
		await waitForDelay(0)
		expect(dispatched.calls).toEqual([[1]])
		runner.resume()
		runner.resume()
		expect(runner.paused).toBe(false)
		expect(await run).toEqual([1, 2, 3])
		expect(dispatched.calls).toEqual([[1], [2], [3]])
	})

	it('ignores `pause` and `resume` calls after a `stop` call', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const stopping = runner.stop()
		runner.pause()
		expect(runner.paused).toBe(false)
		runner.resume()
		expect(runner.paused).toBe(false)
		await stopping
	})
})

describe('FlowRunner stop', () => {
	it('resolves the `execute` call with the in-flight results and never runs the pending backlog', async () => {
		const dispatched = createRecorder<readonly [number]>()
		const gate = Promise.withResolvers<void>()
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			handler: async (controller) => {
				dispatched.handler(controller.input)
				if (controller.input === 1) await gate.promise
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1, 2, 3])
		await launched
		const stopping = runner.stop()
		expect(runner.stop()).toBe(stopping)
		expect(runner.spawn(4)).toBeUndefined()
		gate.resolve()
		expect(await run).toEqual([1])
		await stopping
		expect(dispatched.calls).toEqual([[1]])
		expect([runner.count, runner.stopped]).toEqual([0, true])
	})

	it('records no failure for pending units whose handler would have thrown', async () => {
		const ran = createRecorder<readonly [number]>()
		const gate = Promise.withResolvers<void>()
		const failures = createRecorder<readonly [string, unknown]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 1,
			on: { fail: failures.handler },
			handler: async (controller) => {
				ran.handler(controller.input)
				if (controller.input !== 1) throw new Error(`would have failed on ${controller.input}`)
				await gate.promise
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1, 2, 3])
		await launched
		const stopping = runner.stop()
		gate.resolve()
		await expect(run).resolves.toEqual([1])
		await stopping
		expect([ran.calls, failures.count]).toEqual([[[1]], 0])
	})

	it('still fails fast when an in-flight unit fails after a `stop` call', async () => {
		const release = Promise.withResolvers<void>()
		const failure = new Error('failed after stop')
		const aborted = createRecorder<readonly [boolean]>()
		const launches = createRecorder<readonly [string]>()
		const runner = createFlowRunner<string, string>({
			concurrency: 2,
			handler: async (controller) => {
				if (controller.input === 'failure') {
					await release.promise
					throw failure
				}
				await waitForAbort(controller.signal)
				aborted.handler(controller.aborted)
				return controller.input
			},
		})
		runner.emitter.on('launch', launches.handler)
		const run = runner.execute(['failure', 'sibling'])
		await waitForCondition('two units launched', () => launches.count === 2)
		const stopping = runner.stop()
		release.resolve()
		await expect(run).rejects.toBe(failure)
		await stopping
		expect([aborted.calls, runner.count]).toEqual([[[true]], 0])
	})

	it('resolves an empty run whose `start` listener stops the runner', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const barriers = createRecorder<readonly [Promise<void>]>()
		runner.emitter.on('start', () => barriers.handler(runner.stop()))
		await expect(runner.execute([])).resolves.toEqual([])
		await barriers.calls[0]?.[0]
		expect([barriers.count, runner.stopped]).toEqual([1, true])
	})

	it('classifies a stop an `entries` resolver triggers as never-dispatched work', async () => {
		const ran = createRecorder<readonly [number]>()
		const barriers = createRecorder<readonly [Promise<void>]>()
		const runner: FlowRunner<number, number> = new FlowRunner<number, number>({
			entries: () => {
				barriers.handler(runner.stop())
				return {}
			},
			handler: (controller) => {
				ran.handler(controller.input)
				return controller.input
			},
		})
		await expect(runner.execute([1, 2])).resolves.toEqual([])
		await Promise.all(barriers.calls.map(([barrier]) => barrier))
		expect([ran.count, runner.count, runner.stopped]).toEqual([0, 0, true])
	})

	it('fails with the error of an `entries` resolver that stops the run and then throws', async () => {
		const failure = new Error('resolver failed after stop')
		const barriers = createRecorder<readonly [Promise<void>]>()
		const fails = createRecorder<readonly [string, unknown]>()
		const runner: FlowRunner<number, number> = new FlowRunner<number, number>({
			entries: () => {
				barriers.handler(runner.stop())
				throw failure
			},
			handler: (controller) => controller.input,
		})
		runner.emitter.on('fail', fails.handler)
		await expect(runner.execute([1])).rejects.toBe(failure)
		await Promise.all(barriers.calls.map(([barrier]) => barrier))
		expect([fails.calls.map(([, error]) => error), runner.count]).toEqual([[failure], 0])
	})

	it('passes a throwing `entries` resolver error through and balances every launch', async () => {
		const failure = new Error('resolver failed')
		const resolved = createRecorder<readonly [number]>()
		const runner = createFlowRunner<number, number>({
			concurrency: 3,
			entries: (input) => {
				resolved.handler(input)
				if (input === 1) throw failure
				return {}
			},
			handler: (controller) => controller.input,
		})
		await expect(runner.execute([1, 2, 3])).rejects.toBe(failure)
		expect([resolved.calls, runner.count]).toEqual([[[1], [2], [3]], 0])
	})
})

describe('FlowRunner barriers', () => {
	it('returns stable barriers and destroys the emitter only after active work settles', async () => {
		const cleanup = Promise.withResolvers<void>()
		const runner = createFlowRunner<number, number>({
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				await cleanup.promise
				return controller.input
			},
		})
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const destroying = runner.destroy()
		expect(runner.destroy()).toBe(destroying)
		expect(runner.emitter.destroyed).toBe(false)
		cleanup.resolve()
		await expect(run).rejects.toMatchObject({ message: 'runner aborted' })
		await destroying
		expect(runner.emitter.destroyed).toBe(true)
	})

	it('rejects an empty run with the exact reason when its `start` listener aborts', async () => {
		const reason = { command: 'abort from start' }
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const events = createRecorders<FlowRunnerEventMap<number>, (typeof FLOW_EVENTS)[number]>(
			runner.emitter,
			FLOW_EVENTS,
		)
		runner.emitter.on('start', () => void runner.abort(reason))
		await expect(runner.execute([])).rejects.toBe(reason)
		expect([events.abort.calls, events.finish.count, runner.count]).toEqual([[[reason]], 0, 0])
	})

	it('destroys an empty run from its `start` listener with one `abort` event', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const events = createRecorders<FlowRunnerEventMap<number>, (typeof FLOW_EVENTS)[number]>(
			runner.emitter,
			FLOW_EVENTS,
		)
		const barriers = createRecorder<readonly [Promise<void>]>()
		runner.emitter.on('start', () => barriers.handler(runner.destroy()))
		await expect(runner.execute([])).rejects.toMatchObject({ message: 'runner aborted' })
		await barriers.calls[0]?.[0]
		expect([events.start.count, events.abort.count, events.finish.count]).toEqual([1, 1, 0])
		expect(runner.emitter.destroyed).toBe(true)
	})

	it('returns the same barrier when an `abort` listener aborts again', async () => {
		const reason = new Error('recursive abort')
		const runner = createFlowRunner<number, number>({
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const recursive = createRecorder<readonly [Promise<void>]>()
		runner.emitter.on('abort', () => recursive.handler(runner.abort(new Error('ignored'))))
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const aborting = runner.abort(reason)
		expect(recursive.count).toBe(1)
		expect(recursive.calls[0]?.[0]).toBe(aborting)
		await expect(run).rejects.toBe(reason)
		await aborting
	})

	it('lets a `finish` listener destroy the runner after a successful drain', async () => {
		const runner = createFlowRunner<number, number>({ handler: (controller) => controller.input })
		const barriers = createRecorder<readonly [boolean, Promise<void>]>()
		runner.emitter.on('finish', () => barriers.handler(runner.emitter.destroyed, runner.destroy()))
		await expect(runner.execute([1])).resolves.toEqual([1])
		await barriers.calls[0]?.[1]
		expect(barriers.calls[0]?.[0]).toBe(false)
		expect(runner.emitter.destroyed).toBe(true)
	})

	it('escalates a `stop` call to an `abort` call to a `destroy` call with stable barriers and one exact failure', async () => {
		const reason = { command: 'escalate' }
		const runner = createFlowRunner<number, number>({
			handler: async (controller) => {
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const aborts = createRecorder<readonly [unknown]>()
		runner.emitter.on('abort', aborts.handler)
		const launched = waitForEvent((listener) => runner.emitter.once('launch', listener), 'launch')
		const run = runner.execute([1])
		await launched
		const stopping = runner.stop()
		const aborting = runner.abort(reason)
		expect(runner.stop()).toBe(aborting)
		expect(runner.abort(new Error('ignored later abort'))).toBe(aborting)
		const destroying = runner.destroy()
		expect(runner.destroy()).toBe(destroying)
		expect(runner.stop()).toBe(destroying)
		await expect(run).rejects.toBe(reason)
		await Promise.all([stopping, aborting, destroying])
		expect(aborts.calls).toEqual([[reason]])
		expect([runner.count, runner.stopped, runner.emitter.destroyed]).toEqual([0, true, true])
	})
})

describe('FlowRunner subclass', () => {
	it('runs a failing, stopped, and paused subclass run while the base calls none of its public members', async () => {
		const calls = createRecorder<readonly [string]>()
		class AgentRunner extends FlowRunner<number, number> {
			override get count(): number {
				calls.handler('count')
				return super.count
			}

			override get stopped(): boolean {
				calls.handler('stopped')
				return super.stopped
			}

			override get paused(): boolean {
				calls.handler('paused')
				return super.paused
			}

			override spawn(input: number): Promise<number> | undefined {
				calls.handler('spawn')
				return super.spawn(input)
			}

			override abort(reason?: unknown): Promise<void> {
				calls.handler('abort')
				return super.abort(reason)
			}

			override pause(): void {
				calls.handler('pause')
				super.pause()
			}

			override resume(): void {
				calls.handler('resume')
				super.resume()
			}

			override stop(): Promise<void> {
				calls.handler('stop')
				return super.stop()
			}

			override destroy(): Promise<void> {
				calls.handler('destroy')
				return super.destroy()
			}

			override execute(inputs: readonly number[]): Promise<readonly number[]> {
				return super.execute(inputs).catch((error: unknown) => {
					throw new Error('agent run failed', { cause: error })
				})
			}
		}
		const release = Promise.withResolvers<void>()
		const failure = new Error('handler failed')
		const runner = new AgentRunner({
			concurrency: 2,
			handler: async (controller) => {
				if (controller.input === 1) {
					await release.promise
					throw failure
				}
				void controller.spawn(3)
				await waitForAbort(controller.signal)
				return controller.input
			},
		})
		const launches = createRecorder<readonly [string]>()
		runner.emitter.on('launch', launches.handler)
		const run = runner.execute([1, 2]).catch((error: unknown) => error)
		await waitForCondition('two units launched', () => launches.count === 2)
		FlowRunner.prototype.pause.call(runner)
		FlowRunner.prototype.resume.call(runner)
		FlowRunner.prototype.pause.call(runner)
		const stopping = FlowRunner.prototype.stop.call(runner)
		release.resolve()
		expect(await run).toMatchObject({ message: 'agent run failed', cause: failure })
		await stopping
		await FlowRunner.prototype.destroy.call(runner)
		expect([calls.calls, launches.count, runner.emitter.destroyed]).toEqual([[], 2, true])
	})

	it('exposes exactly the members of the `FlowRunnerInterface` interface', () => {
		expect(Object.getOwnPropertyNames(FlowRunner.prototype).toSorted()).toEqual([
			'abort',
			'constructor',
			'count',
			'destroy',
			'emitter',
			'execute',
			'pause',
			'paused',
			'resume',
			'spawn',
			'stop',
			'stopped',
		])
	})
})
