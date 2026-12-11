import type { TaskControllerInterface, WorkflowDefinition } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { createTokenBudget } from '@orkestrel/budget'
import { pickDefined } from '@orkestrel/contract'
import { isPoolError } from '@orkestrel/pool'
import {
	createRecorder,
	requireValue,
	waitForAbort,
	waitForCondition,
	waitForDelay,
} from '@orkestrel/test'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import {
	computePhasePresence,
	computeWorkflowPresence,
	createWorkflow,
	createWorkflowRunner,
	isWorkflowError,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE, TestClock } from '../../setup.js'

// A two-phase release whose `build` phase holds a failing and a slow task.
const RELEASE: WorkflowDefinition = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'compile', name: 'Compile', behavior: 'fail' },
				{ id: 'lint', name: 'Lint', behavior: 'slow' },
			],
		},
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload', behavior: 'pass' }] },
	],
})

// A one-task tree, and a variant carrying a misspelt key the definition contract refuses.
const SINGLE = Object.freeze({
	id: 'single',
	name: 'Single',
	phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
})
const MISSPELT = Object.freeze({ ...SINGLE, phase: [] })

const SCHEDULE_REFUSALS: ReadonlyArray<readonly [string, WorkflowDefinition, number | undefined]> =
	Object.freeze([
		['a refused definition', MISSPELT, undefined],
		['a tree with no task', { id: 'empty', name: 'Empty', phases: [] }, undefined],
		['a zero run timeout', SINGLE, 0],
		['a run timeout past the maximum', SINGLE, MAX_TIMEOUT_MS + 1],
		['a fractional run timeout', SINGLE, 1.5],
	])

describe('WorkflowRunner', () => {
	it('settles a graceful run with the status the lifecycle derives from its own tree', async () => {
		const runner = createWorkflowRunner({
			functions: {
				fail: () => {
					throw new Error('compile broke')
				},
				slow: async () => {
					await waitForDelay(5)
					return 'linted'
				},
				pass: () => 'uploaded',
			},
		})
		const result = await runner.execute(RELEASE, { bail: false })
		const phases = result.workflow.phases.phases()
		const derived = LIFECYCLE_FIXTURE.derive(
			computeWorkflowPresence(phases.map((phase) => ({ status: phase.status, bail: phase.bail }))),
		)
		expect(result.status).toBe(derived.status)
		expect(result.status).toBe('completed')
		expect(phases.map((phase) => phase.status)).toStrictEqual(
			phases.map(
				(phase) =>
					LIFECYCLE_FIXTURE.derive(
						computePhasePresence(phase.tasks.tasks().map((task) => task.status)),
					).status,
			),
		)
		expect(result.results).toStrictEqual(result.workflow.results())
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['compile', 'failed'],
			['lint', 'completed'],
			['upload', 'completed'],
		])
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'handler', message: 'compile broke' },
		})
		await runner.destroy()
	})

	it('settles a bailing run failed, stops the sibling, and skips the later phase', async () => {
		const runner = createWorkflowRunner({
			functions: {
				fail: () => {
					throw new Error('compile broke')
				},
				slow: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
				pass: () => 'uploaded',
			},
		})
		const result = await runner.execute(RELEASE, { bail: true })
		const phases = result.workflow.phases.phases()
		expect(result.status).toBe(
			LIFECYCLE_FIXTURE.derive(
				computeWorkflowPresence(
					phases.map((phase) => ({ status: phase.status, bail: phase.bail })),
				),
			).status,
		)
		expect(result.status).toBe('failed')
		expect(
			phases.flatMap((phase) => phase.tasks.tasks().map((task) => [task.id, task.status])),
		).toStrictEqual([
			['compile', 'failed'],
			['lint', 'stopped'],
			['upload', 'skipped'],
		])
		await runner.destroy()
	})

	it('reads attempts 1, 2, and 3 under one task id when a handler fails twice', async () => {
		const attempts = createRecorder<readonly [string, number]>()
		const runner = createWorkflowRunner({
			functions: {
				flaky: (controller) => {
					attempts.handler(controller.task.id, controller.attempt)
					if (controller.attempt < 3) throw new Error(`attempt ${controller.attempt} failed`)
					return controller.attempt
				},
			},
		})
		const result = await runner.execute({
			id: 'retry',
			name: 'Retry',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'fetch', name: 'Fetch', behavior: 'flaky', retries: 2 }],
				},
			],
		})
		const task = requireValue(result.workflow.phase('one')?.task('fetch'))
		expect(attempts.calls).toStrictEqual([
			['fetch', 1],
			['fetch', 2],
			['fetch', 3],
		])
		expect(task.attempts).toBe(3)
		expect(task.status).toBe('completed')
		expect(result.results[0]?.result).toStrictEqual({ success: true, value: 3 })
		await runner.destroy()
	})

	it('fails a task with the timeout origin after its final attempt expires', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		const result = await runner.execute({
			id: 'deadline',
			name: 'Deadline',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'wait', name: 'Wait', behavior: 'hang', timeout: 5, retries: 1 }],
				},
			],
		})
		expect(result.status).toBe('completed')
		expect(requireValue(result.workflow.phase('one')?.task('wait')).attempts).toBe(2)
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'timeout' },
		})
		await runner.destroy()
	})

	it('leaks no lease after an abort, a bail, a handler error, a timeout, and destroy', async () => {
		const created = createRecorder<readonly []>()
		const destroyed = createRecorder<readonly []>()
		const leases = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return 'connection'
				},
				destroy: () => destroyed.handler(),
				max: 2,
			},
			functions: {
				hang: async (controller) => {
					leases.handler(controller.resource)
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				fail: (controller) => {
					leases.handler(controller.resource)
					throw new Error('broken')
				},
			},
		})
		const caller = createAbort()
		const aborted = runner.execute(
			{
				id: 'aborted',
				name: 'Aborted',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			},
			{ signal: caller.signal },
		)
		await waitForCondition('the hanging attempt leased', () => leases.count === 1)
		caller.abort('caller stop')
		expect((await aborted).status).toBe('stopped')
		const bailed = await runner.execute({
			id: 'bailed',
			name: 'Bailed',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [
						{ id: 'a', name: 'A', behavior: 'hang' },
						{ id: 'b', name: 'B', behavior: 'fail' },
					],
				},
			],
		})
		expect(bailed.status).toBe('failed')
		const expired = await runner.execute({
			id: 'expired',
			name: 'Expired',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang', timeout: 5 }] },
			],
		})
		expect(expired.results[0]?.result).toMatchObject({ error: { origin: 'timeout' } })
		const pending = runner.execute({
			id: 'destroyed',
			name: 'Destroyed',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		})
		await waitForCondition('the last attempt leased', () => leases.count === 5)
		await runner.destroy()
		expect((await pending).status).toBe('stopped')
		expect(leases.calls.every(([value]) => value === 'connection')).toBe(true)
		expect(created.count).toBeGreaterThan(0)
		expect(destroyed.count).toBe(created.count)
	})

	it('refuses report and pulse from a handle whose attempt lost the task', async () => {
		const handles = createRecorder<readonly [TaskControllerInterface]>()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async (controller) => {
					handles.handler(controller)
					await waitForAbort(gate.signal)
					return 'late'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'fence',
				name: 'Fence',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [{ id: 'a', name: 'A', behavior: 'hold', retries: 3 }],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const run = runner.execute(workflow)
		await waitForCondition('the first attempt began', () => handles.count === 1)
		const handle = requireValue(handles.calls[0])[0]
		expect(handle.report({ note: 'owned' }).success).toBe(true)
		expect(handle.pulse()).toBe(true)
		requireValue(workflow.phase('one')?.task('a')).start()
		expect(handle.report({ note: 'stale' })).toMatchObject({
			success: false,
			error: { code: 'TRANSITION' },
		})
		expect(handle.pulse()).toBe(false)
		gate.abort()
		const result = await run
		expect(requireValue(result.workflow.phase('one')?.task('a')).result).toBeUndefined()
		await runner.destroy()
	})

	it('settles the run stopped and aborts the attempt on each bound', async () => {
		const reasons = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					reasons.handler(controller.signal.reason)
					throw controller.signal.reason
				},
			},
		})
		const definition: WorkflowDefinition = {
			id: 'bounded',
			name: 'Bounded',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		}
		const caller = createAbort()
		const signalled = runner.execute(definition, { signal: caller.signal })
		await waitForDelay(5)
		caller.abort('caller reason')
		const timed = runner.execute({ ...definition, id: 'timed' }, { timeout: 10 })
		const budget = createTokenBudget({ max: 1 })
		const charged = runner.execute({ ...definition, id: 'charged' }, { budget })
		await waitForDelay(5)
		budget.consume({ prompt: 0, completion: 1, total: 1 })
		const results = await Promise.all([signalled, timed, charged])
		expect(results.map((result) => result.status)).toStrictEqual(['stopped', 'stopped', 'stopped'])
		expect(
			results.map((result) => requireValue(result.workflow.phase('one')?.task('a')).status),
		).toStrictEqual(['stopped', 'stopped', 'stopped'])
		expect(reasons.count).toBe(3)
		await runner.destroy()
	})

	it('keeps the run timeout counting while the workflow is paused', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const workflow = createWorkflow(
			{
				id: 'paused',
				name: 'Paused',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		workflow.pause()
		const result = await runner.execute(workflow, { timeout: 10 })
		expect(result.status).toBe('stopped')
		expect(requireValue(workflow.phase('one')?.task('a')).status).toBe('stopped')
		await runner.destroy()
	})

	it('runs phases in order and caps each phase at its concurrency', async () => {
		const events = createRecorder<readonly [string]>()
		const active = createRecorder<readonly [number]>()
		const runner = createWorkflowRunner({
			functions: {
				work: async (controller) => {
					events.handler(`start ${controller.task.id}`)
					active.handler(events.calls.filter(([entry]) => entry.startsWith('start')).length)
					await waitForDelay(5)
					events.handler(`end ${controller.task.id}`)
					return null
				},
			},
		})
		await runner.execute({
			id: 'ordered',
			name: 'Ordered',
			phases: [
				{
					id: 'one',
					name: 'One',
					concurrency: 2,
					tasks: [
						{ id: 'a', name: 'A', behavior: 'work' },
						{ id: 'b', name: 'B', behavior: 'work' },
						{ id: 'c', name: 'C', behavior: 'work' },
					],
				},
				{ id: 'two', name: 'Two', tasks: [{ id: 'd', name: 'D', behavior: 'work' }] },
			],
		})
		const order = events.calls.map(([entry]) => entry)
		expect(order.slice(0, 2)).toStrictEqual(['start a', 'start b'])
		expect(order.indexOf('start c')).toBeGreaterThan(order.indexOf('end a'))
		expect(order.indexOf('start d')).toBeGreaterThan(order.indexOf('end c'))
		await runner.destroy()
	})

	it('parks dispatch on pause and resumes it on resume', async () => {
		const starts = createRecorder<readonly [string]>()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async (controller) => {
					starts.handler(controller.task.id)
					await waitForAbort(gate.signal)
					return null
				},
				work: (controller) => {
					starts.handler(controller.task.id)
					return null
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'gated',
				name: 'Gated',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hold' },
							{ id: 'b', name: 'B', behavior: 'work' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const run = runner.execute(workflow)
		await waitForCondition('the first task started', () => starts.count === 1)
		workflow.pause()
		gate.abort()
		await waitForCondition(
			'the first task settled',
			() => workflow.phase('one')?.task('a')?.status === 'completed',
		)
		await waitForDelay(20)
		expect([starts.count, workflow.phase('one')?.task('b')?.status]).toStrictEqual([1, 'pending'])
		workflow.resume()
		expect((await run).status).toBe('completed')
		expect(starts.calls).toStrictEqual([['a'], ['b']])
		await runner.destroy()
	})

	it('stops a running task with an abort and settles pending work stopped on workflow stop', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'graceful',
				name: 'Graceful',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hang', retries: 2 },
							{ id: 'b', name: 'B', behavior: 'hang' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const run = runner.execute(workflow)
		await waitForCondition('the first task runs', () => workflow.status === 'running')
		workflow.stop()
		const result = await run
		expect(result.status).toBe('stopped')
		const a = requireValue(workflow.phase('one')?.task('a'))
		expect([a.status, a.attempts]).toStrictEqual(['stopped', 1])
		expect(requireValue(workflow.phase('one')?.task('b')).status).toBe('stopped')
		await runner.destroy()
	})

	it('skips one running task alone and completes its sibling', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
				pass: async () => {
					await waitForDelay(10)
					return 'passed'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'skip',
				name: 'Skip',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hang' },
							{ id: 'b', name: 'B', behavior: 'pass' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const run = runner.execute(workflow)
		await waitForCondition(
			'the task runs',
			() => workflow.phase('one')?.task('a')?.status === 'running',
		)
		requireValue(workflow.phase('one')?.task('a')).skip()
		const result = await run
		expect(result.status).toBe('completed')
		expect(
			workflow
				.phase('one')
				?.tasks.tasks()
				.map((task) => task.status),
		).toStrictEqual(['skipped', 'completed'])
		await runner.destroy()
	})

	it('runs a task a handler appends to its own phase in the same run', async () => {
		const workflow = createWorkflow(
			{
				id: 'grow',
				name: 'Grow',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'spawn' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const runner = createWorkflowRunner({
			functions: {
				spawn: (controller) => {
					requireValue(workflow.phase(controller.task.phase.id)).add({
						id: 'late',
						name: 'Late',
						behavior: 'pass',
					})
					return 'spawned'
				},
				pass: () => 'appended',
			},
		})
		const result = await runner.execute(workflow)
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['a', 'completed'],
			['late', 'completed'],
		])
		await runner.destroy()
	})

	it('runs a caller-built tree as the same entity and refuses a started, settled, or destroyed tree', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const definition: WorkflowDefinition = {
			id: 'owned',
			name: 'Owned',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		}
		const workflow = createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE })
		const result = await runner.execute(workflow)
		expect(result.workflow).toBe(workflow)
		await expect(runner.execute(workflow)).rejects.toMatchObject({ code: 'TRANSITION' })
		const started = createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE })
		requireValue(started.phase('one')?.task('a')).start()
		await expect(runner.execute(started)).rejects.toMatchObject({ code: 'TRANSITION' })
		const destroyed = createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE })
		destroyed.destroy()
		await expect(runner.execute(destroyed)).rejects.toMatchObject({ code: 'TRANSITION' })
		const unresolved = createWorkflow(
			{
				...definition,
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'absent' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		await expect(runner.execute(unresolved)).rejects.toMatchObject({ code: 'TRANSITION' })
		await runner.destroy()
	})

	it('rejects a second run of a workflow id this runner holds with CLAIM', async () => {
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return null
				},
			},
		})
		const definition: WorkflowDefinition = {
			id: 'single',
			name: 'Single',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
		}
		const first = runner.execute(definition)
		await expect(runner.execute(definition)).rejects.toMatchObject({ code: 'CLAIM' })
		gate.abort()
		expect((await first).status).toBe('completed')
		await runner.destroy()
	})

	it.for(SCHEDULE_REFUSALS)('rejects %s with SCHEDULE', async ([, definition, timeout]) => {
		const runner = createWorkflowRunner()
		await expect(runner.execute(definition, pickDefined({ timeout }))).rejects.toMatchObject({
			code: 'SCHEDULE',
		})
		await runner.destroy()
	})

	it('wraps a pool create failure in a SCHEDULE error and settles the tree stopped', async () => {
		const runner = createWorkflowRunner<number>({
			pool: {
				create: () => {
					throw new Error('no connection')
				},
			},
			functions: { pass: () => 'done' },
		})
		const workflow = createWorkflow(
			{
				id: 'starved',
				name: 'Starved',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const rejection = await runner.execute(workflow).then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(isWorkflowError(rejection)).toBe(true)
		expect(rejection).toMatchObject({ code: 'SCHEDULE', context: { pool: 'create' } })
		expect(isPoolError(Reflect.get(Object(rejection), 'cause'))).toBe(true)
		expect(workflow.status).toBe('stopped')
		await runner.destroy()
	})

	it('wraps a pool cleanup failure in a SCHEDULE error', async () => {
		const runner = createWorkflowRunner<number>({
			pool: {
				create: () => 1,
				validate: () => false,
				destroy: () => {
					throw new Error('dispose failed')
				},
				max: 1,
			},
			functions: { pass: () => 'done' },
		})
		await expect(
			runner.execute({
				id: 'dirty',
				name: 'Dirty',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'pass' },
							{ id: 'b', name: 'B', behavior: 'pass' },
						],
					},
				],
			}),
		).rejects.toMatchObject({ code: 'SCHEDULE', context: { pool: 'cleanup' } })
		await runner.destroy()
	})

	it('wraps a refused pool option and a refused run concurrency at construction', () => {
		expect(() => createWorkflowRunner<number>({ pool: { create: () => 1, max: 0 } })).toThrow(
			expect.objectContaining({
				code: 'SCHEDULE',
				context: expect.objectContaining({ pool: 'invalid' }),
				cause: expect.objectContaining({ code: 'invalid' }),
			}),
		)
		expect(() => createWorkflowRunner({ concurrency: 0 })).toThrow(
			expect.objectContaining({
				code: 'SCHEDULE',
				context: expect.objectContaining({ queue: 'invalid' }),
				cause: expect.objectContaining({ code: 'invalid' }),
			}),
		)
	})

	it('produces equal snapshots from two runs over one fixed clock and a recorded pacer', async () => {
		const yields = createRecorder<readonly []>()
		const definition: WorkflowDefinition = {
			id: 'replay',
			name: 'Replay',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] },
				{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'pass' }] },
			],
		}
		const runs = [new TestClock(1_000), new TestClock(1_000)].map((clock) =>
			createWorkflowRunner({
				now: () => clock.now(),
				pacer: {
					yield: () => {
						yields.handler()
						return Promise.resolve()
					},
					delay: () => Promise.resolve(),
				},
				functions: { pass: (controller) => controller.task.id },
			}),
		)
		const first = await requireValue(runs[0]).execute(definition)
		const second = await requireValue(runs[1]).execute(definition)
		expect(JSON.stringify(first.workflow.snapshot())).toBe(
			JSON.stringify(second.workflow.snapshot()),
		)
		expect(first.results).toStrictEqual(second.results)
		expect(yields.count).toBe(2)
		await Promise.all(runs.map((runner) => runner.destroy()))
	})

	it('holds no lease and destroys its pool and emitter after destroy, idempotently', async () => {
		const created = createRecorder<readonly []>()
		const destroyed = createRecorder<readonly []>()
		const finishes = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner<string>({
			on: { finish: (result) => finishes.handler(result) },
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
				destroy: () => destroyed.handler(),
			},
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const run = runner.execute({
			id: 'teardown',
			name: 'Teardown',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'a', name: 'A', behavior: 'hang', timeout: 60_000 }],
				},
			],
		})
		await waitForCondition('the attempt leased', () => created.count === 1)
		const barrier = runner.destroy()
		expect(runner.destroy()).toBe(barrier)
		await barrier
		expect((await run).status).toBe('stopped')
		expect(destroyed.count).toBe(created.count)
		expect(runner.emitter.destroyed).toBe(true)
		expect(finishes.count).toBe(1)
	})

	it('settles two back-to-back runs of one workflow id on one runner', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const definition: WorkflowDefinition = {
			id: 'again',
			name: 'Again',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		}
		const first = await runner.execute(definition)
		const second = await runner.execute(definition)
		expect([first.status, second.status]).toStrictEqual(['completed', 'completed'])
		await runner.destroy()
	})

	it('stops a running task whose retry a bail drops, as the bail stops an aborted sibling', async () => {
		const runner = createWorkflowRunner({
			functions: {
				fail: () => {
					throw new Error('broken')
				},
			},
		})
		const result = await runner.execute({
			id: 'dropped',
			name: 'Dropped',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					concurrency: 1,
					tasks: [
						{ id: 'a', name: 'A', behavior: 'fail', retries: 1 },
						{ id: 'b', name: 'B', behavior: 'fail' },
					],
				},
			],
		})
		const a = requireValue(result.workflow.phase('one')?.task('a'))
		expect([a.status, a.attempts]).toStrictEqual(['stopped', 1])
		expect(result.status).toBe('failed')
		await runner.destroy()
	})

	it('rejects a run whose budget another in-flight run holds with a `SCHEDULE` code', async () => {
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return null
				},
			},
		})
		const budget = createTokenBudget({ id: 'tokens', max: 10 })
		const first = runner.execute(
			{
				id: 'first',
				name: 'First',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
			},
			{ budget },
		)
		const refusal = await runner
			.execute(
				{
					id: 'second',
					name: 'Second',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
				},
				{ budget },
			)
			.then(
				() => undefined,
				(error: unknown) => error,
			)
		expect(refusal).toMatchObject({ code: 'SCHEDULE' })
		expect(Reflect.get(Object(refusal), 'message')).toMatch(/tokens.*first/u)
		gate.abort()
		expect((await first).status).toBe('completed')
		const third = await runner.execute(
			{
				id: 'third',
				name: 'Third',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
			},
			{ budget },
		)
		expect(third.status).toBe('completed')
		await runner.destroy()
	})

	it('settles a run waiting on a full run queue stopped as soon as its signal aborts', async () => {
		const gate = createAbort()
		const runner = createWorkflowRunner({
			concurrency: 1,
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return null
				},
			},
		})
		const first = runner.execute({
			id: 'first',
			name: 'First',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
		})
		const caller = createAbort()
		const settled = createRecorder<readonly [string]>()
		const waiting = runner.execute(
			{
				id: 'waiting',
				name: 'Waiting',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
			},
			{ signal: caller.signal },
		)
		void waiting.then((result) => settled.handler(result.status))
		caller.abort('caller stop')
		await waitForCondition('the waiting run settled', () => settled.count === 1)
		expect(settled.calls).toStrictEqual([['stopped']])
		gate.abort()
		expect((await first).status).toBe('completed')
		await runner.destroy()
	})

	it('keeps a lease until a handler that ignores its signal settles', async () => {
		const uses = createRecorder<readonly [string, number]>()
		const gate = createAbort()
		const runner = createWorkflowRunner<string>({
			pool: { create: () => 'socket', max: 1 },
			functions: {
				stubborn: async (controller) => {
					uses.handler(`start ${controller.resource}`, controller.attempt)
					if (controller.attempt === 1) {
						await waitForAbort(controller.signal)
						await waitForAbort(gate.signal)
					}
					uses.handler(`end ${controller.resource}`, controller.attempt)
					return controller.attempt
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'stubborn',
				name: 'Stubborn',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [{ id: 'a', name: 'A', behavior: 'stubborn', timeout: 100, retries: 1 }],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		const run = runner.execute(workflow)
		await waitForCondition('the second attempt began', () => task.attempts === 2)
		gate.abort()
		const result = await run
		expect(uses.calls).toStrictEqual([
			['start socket', 1],
			['end socket', 1],
			['start socket', 2],
			['end socket', 2],
		])
		expect(result.results[0]?.result).toStrictEqual({ success: true, value: 2 })
		await runner.destroy()
	})

	it('returns one teardown barrier and refuses a run from a listener the teardown abort triggers', async () => {
		const starts = createRecorder<readonly []>()
		const barriers = createRecorder<readonly [Promise<void>]>()
		const refusals = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					starts.handler()
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const run = runner.execute(
			{
				id: 'nested',
				name: 'Nested',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			},
			{
				on: {
					stop: () => {
						barriers.handler(runner.destroy())
						void runner
							.execute({
								id: 'late',
								name: 'Late',
								phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
							})
							.then(undefined, (error: unknown) => refusals.handler(error))
					},
				},
			},
		)
		await waitForCondition('the attempt began', () => starts.count === 1)
		const barrier = runner.destroy()
		await barrier
		expect(barriers.count).toBe(1)
		expect(barriers.calls[0]?.[0]).toBe(barrier)
		await waitForCondition('the late run settled', () => refusals.count === 1)
		expect(refusals.calls[0]?.[0]).toMatchObject({ code: 'TRANSITION' })
		expect((await run).status).toBe('stopped')
	})

	it('lapses a silent task after its window and re-arms the window on a report', async () => {
		const silences = createRecorder<readonly []>()
		const readings = createRecorder<readonly [boolean]>()
		const workflow = createWorkflow(
			{
				id: 'quiet',
				name: 'Quiet',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'quiet' }] }],
			},
			{
				lifecycle: LIFECYCLE_FIXTURE,
				silence: 5,
				phases: { one: { tasks: { a: { on: { silence: () => silences.handler() } } } } },
			},
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		const runner = createWorkflowRunner({
			functions: {
				quiet: async (controller) => {
					await waitForCondition('the first window lapsed', () => silences.count === 1)
					readings.handler(task.silent)
					expect(controller.report({ note: 'alive' }).success).toBe(true)
					readings.handler(task.silent)
					await waitForCondition('the second window lapsed', () => silences.count === 2)
					readings.handler(task.silent)
					return 'done'
				},
			},
		})
		const result = await runner.execute(workflow)
		expect(result.status).toBe('completed')
		expect(readings.calls).toStrictEqual([[true], [false], [true]])
		await runner.destroy()
	})

	it('keeps the outcome of a handler that settled before a sibling bail aborts its task', async () => {
		const gate = createAbort()
		const starts = createRecorder<readonly []>()
		const runner = createWorkflowRunner({
			functions: {
				fail: async () => {
					starts.handler()
					await waitForAbort(gate.signal)
					throw new Error('broken')
				},
				pass: async () => {
					starts.handler()
					await waitForAbort(gate.signal)
					return 'built'
				},
			},
		})
		const run = runner.execute({
			id: 'photo',
			name: 'Photo finish',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [
						{ id: 'a', name: 'A', behavior: 'fail' },
						{ id: 'b', name: 'B', behavior: 'pass' },
					],
				},
			],
		})
		await waitForCondition('both attempts began', () => starts.count === 2)
		gate.abort()
		const result = await run
		const b = requireValue(result.workflow.phase('one')?.task('b'))
		expect([b.status, b.result?.result]).toStrictEqual([
			'completed',
			{ success: true, value: 'built' },
		])
		await runner.destroy()
	})

	it('records a deadline message for an attempt whose timeout expires', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		const result = await runner.execute({
			id: 'deadline',
			name: 'Deadline',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'wait', name: 'Wait', behavior: 'hang', timeout: 5 }],
				},
			],
		})
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: {
				origin: 'timeout',
				message: expect.stringMatching(/Attempt 1 .*passed its 5 ms deadline/u),
			},
		})
		await runner.destroy()
	})

	it('leases no resource and calls no handler while its task is paused', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly []>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
			},
			functions: {
				work: () => {
					calls.handler()
					return 'done'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'parked',
				name: 'Parked',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'work' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		task.pause()
		const run = runner.execute(workflow)
		await waitForCondition('the attempt began', () => task.attempts === 1)
		await waitForDelay(10)
		expect([created.count, calls.count]).toStrictEqual([0, 0])
		task.resume()
		expect((await run).status).toBe('completed')
		expect([created.count, calls.count]).toStrictEqual([1, 1])
		await runner.destroy()
	})
})
