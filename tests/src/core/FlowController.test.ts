import type { FlowControllerOptions } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { attempt } from '@orkestrel/contract'
import { createRecorder } from '@orkestrel/test'
import { FlowController, isWorkflowError } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('FlowController', () => {
	it('reflects the unit id, input, signal, attempt, and aborted state', () => {
		const abort = createAbort()
		const controller = new FlowController<string, number>('payload', {
			id: 'unit',
			abort,
			signal: abort.signal,
			spawn: async (input) => input.length,
			attempt: 2,
		})
		expect([
			controller.id,
			controller.input,
			controller.signal,
			controller.attempt,
			controller.aborted,
		]).toStrictEqual(['unit', 'payload', abort.signal, 2, false])
	})

	it('fires the unit abort with the reason and flips `aborted`', () => {
		const abort = createAbort()
		const controller = new FlowController<string, number>('payload', {
			id: 'unit',
			abort,
			signal: abort.signal,
			spawn: async () => 0,
			attempt: 1,
		})
		const reason = { command: 'stop' }
		controller.abort(reason)
		expect(controller.aborted).toBe(true)
		expect(controller.signal.reason).toBe(reason)
	})

	it('reads `aborted` from the unit abort rather than the attempt signal', () => {
		const abort = createAbort()
		const attempt = new AbortController()
		const controller = new FlowController<string, number>('payload', {
			id: 'unit',
			abort,
			signal: attempt.signal,
			spawn: async () => 0,
			attempt: 1,
		})
		attempt.abort('timeout')
		expect(controller.signal.aborted).toBe(true)
		expect(controller.aborted).toBe(false)
	})

	it('delegates `spawn` to the injected callback and returns its promise', async () => {
		const spawned = createRecorder<readonly [string]>()
		const abort = createAbort()
		const controller = new FlowController<string, number>('payload', {
			id: 'unit',
			abort,
			signal: abort.signal,
			spawn: async (input) => {
				spawned.handler(input)
				return input.length
			},
			attempt: 1,
		})
		await expect(controller.spawn('sibling')).resolves.toBe(7)
		expect(spawned.calls).toEqual([['sibling']])
	})

	it('stores the positional input as the same reference and accepts `undefined`', () => {
		const abort = createAbort()
		const input = { nested: [1, 2] }
		const options = {
			id: 'unit',
			abort,
			signal: abort.signal,
			spawn: async () => 0,
			attempt: 1,
		}
		expect(new FlowController(input, options).input).toBe(input)
		expect(new FlowController(undefined, options).input).toBeUndefined()
	})

	it.each([
		['an empty id', { id: '' }],
		['a missing abort', { abort: undefined }],
		['an abort without an abort method', { abort: { aborted: false } }],
		['a plain object signal', { signal: {} }],
		['a non-function spawn', { spawn: 'spawn' }],
		['a zero attempt', { attempt: 0 }],
		['a fractional attempt', { attempt: 1.5 }],
		['a string attempt', { attempt: '1' }],
		['an unknown key', { wait: () => undefined }],
	])('refuses %s with a `SCHEDULE` error', (_label, change) => {
		const abort = createAbort()
		const valid = { id: 'unit', abort, signal: abort.signal, spawn: async () => 0, attempt: 1 }
		const outcome = attempt(() =>
			Reflect.construct(FlowController, ['payload', { ...valid, ...change }]),
		)
		expect(outcome).toMatchObject({
			success: false,
			error: { code: 'SCHEDULE', context: { door: 'new FlowController' } },
		})
		expect(isWorkflowError(Reflect.get(outcome, 'error'))).toBe(true)
	})

	it('refuses an empty bag with a `SCHEDULE` error naming the door', () => {
		const outcome = attempt(() => Reflect.construct(FlowController, ['payload', {}]))
		expect(outcome).toMatchObject({
			success: false,
			error: { code: 'SCHEDULE', message: expect.stringContaining('new FlowController') },
		})
		expect(isWorkflowError(Reflect.get(outcome, 'error'))).toBe(true)
	})

	it('reads each bag field one time, so a getter cannot swap a value after its check', () => {
		const abort = createAbort()
		const reads = createRecorder<readonly [string]>()
		const options: FlowControllerOptions<string, number> = {
			get id() {
				reads.handler('id')
				return 'unit'
			},
			get abort() {
				reads.handler('abort')
				return abort
			},
			get signal() {
				reads.handler('signal')
				return abort.signal
			},
			get spawn() {
				reads.handler('spawn')
				return async () => 0
			},
			get attempt() {
				reads.handler('attempt')
				return 3
			},
		}
		const controller = new FlowController('payload', options)
		expect([controller.id, controller.attempt, controller.signal]).toStrictEqual([
			'unit',
			3,
			abort.signal,
		])
		expect(reads.calls.map(([field]) => field).toSorted()).toEqual([
			'abort',
			'attempt',
			'id',
			'signal',
			'spawn',
		])
	})

	it('exposes exactly the members of `FlowControllerInterface` and no `wait` method', () => {
		const members = Object.getOwnPropertyNames(FlowController.prototype).toSorted()
		expect(members).toEqual([
			'abort',
			'aborted',
			'attempt',
			'constructor',
			'id',
			'input',
			'signal',
			'spawn',
		])
	})
})
