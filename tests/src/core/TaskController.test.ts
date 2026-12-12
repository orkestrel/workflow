import type { TaskActivityInput } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { success } from '@orkestrel/contract'
import { createRecorder, requireValue, waitForDelay } from '@orkestrel/test'
import { createWorkflow, TaskController } from '@src/core'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE } from '../../setup.js'

const DEFINITION = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
})

const PIPELINE = Object.freeze({
	id: 'pipeline',
	name: 'Pipeline',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'compile', name: 'Compile' },
				{ id: 'lint', name: 'Lint' },
			],
		},
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload' }] },
	],
})

describe('TaskController', () => {
	it.for(['signal', 'task', 'attempt', 'results', 'report', 'pulse'])(
		'rejects a bag without its `%s` field with a `SCHEDULE` code',
		(field) => {
			const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
			const task = requireValue(workflow.phase('build')?.task('compile'))
			const partial = Object.fromEntries(
				Object.entries({
					signal: createAbort().signal,
					task,
					attempt: 1,
					resource: undefined,
					results: () => workflow.results(),
					report: (input: TaskActivityInput) => task.report(input),
					pulse: () => task.pulse(),
				}).filter(([key]) => key !== field),
			)
			expect(() => Reflect.construct(TaskController, [partial])).toThrow(
				expect.objectContaining({ code: 'SCHEDULE', message: expect.stringContaining(field) }),
			)
		},
	)

	it('rejects a malformed bag with a `SCHEDULE` code', () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		expect(
			() =>
				new TaskController({
					signal: createAbort().signal,
					task,
					attempt: 0,
					resource: undefined,
					results: () => [],
					report: (input) => task.report(input),
					pulse: () => task.pulse(),
				}),
		).toThrow(expect.objectContaining({ code: 'SCHEDULE' }))
	})

	it('rejects a task value that lacks the task members with a `SCHEDULE` code', () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		expect(() =>
			Reflect.construct(TaskController, [
				{
					signal: createAbort().signal,
					task: {},
					attempt: 1,
					resource: undefined,
					results: () => [],
					report: (input: TaskActivityInput) => task.report(input),
					pulse: () => task.pulse(),
				},
			]),
		).toThrow(expect.objectContaining({ code: 'SCHEDULE' }))
	})

	it('reads each bag member one time and exposes the resource its guard saw', () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const reads = createRecorder<readonly [string]>()
		const signal = createAbort().signal
		const controller = new TaskController<string | undefined>({
			get signal() {
				reads.handler('signal')
				return signal
			},
			get task() {
				reads.handler('task')
				return task
			},
			get attempt() {
				reads.handler('attempt')
				return 1
			},
			get resource() {
				reads.handler('resource')
				return reads.calls.filter(([member]) => member === 'resource').length === 1
					? 'first'
					: 'second'
			},
			get results() {
				reads.handler('results')
				return () => []
			},
			get report() {
				reads.handler('report')
				return (input: TaskActivityInput) => task.report(input)
			},
			get pulse() {
				reads.handler('pulse')
				return () => task.pulse()
			},
		})
		expect(reads.calls.map(([member]) => member).toSorted()).toStrictEqual(
			['attempt', 'pulse', 'report', 'resource', 'results', 'signal', 'task'].toSorted(),
		)
		expect(controller.resource).toBe('first')
	})

	it('exposes the signal, input, lineage, attempt, and leased resource of its attempt', () => {
		const workflow = createWorkflow(DEFINITION, {
			lifecycle: LIFECYCLE_FIXTURE,
			phases: { build: { tasks: { compile: { metadata: { target: 'linux' } } } } },
		})
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const abort = createAbort()
		const controller = new TaskController<string>({
			signal: abort.signal,
			task,
			attempt: 2,
			resource: 'connection',
			results: () => workflow.results(),
			report: (input) => task.report(input),
			pulse: () => task.pulse(),
		})
		expect(controller.signal).toBe(abort.signal)
		expect(controller.input).toEqual({ target: 'linux' })
		expect(controller.task).toStrictEqual(task.context)
		expect(controller.attempt).toBe(2)
		expect(controller.resource).toBe('connection')
		expect(controller.aborted).toBe(false)
		abort.abort('stop')
		expect(controller.aborted).toBe(true)
	})

	it('reads an empty `input` record when the task carries no metadata', () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const controller = new TaskController({
			signal: createAbort().signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => workflow.results(),
			report: (input) => task.report(input),
			pulse: () => task.pulse(),
		})
		expect(controller.input).toEqual({})
		expect(controller.resource).toBeUndefined()
	})

	it.for<'workflow' | 'phase' | 'task'>(['workflow', 'phase', 'task'])(
		'sets its `paused` flag while the %s gate alone is closed and clears it on the resume',
		(gate) => {
			const workflow = createWorkflow(PIPELINE, { lifecycle: LIFECYCLE_FIXTURE })
			const phase = requireValue(workflow.phase('build'))
			const task = requireValue(phase.task('compile'))
			const nodes = { workflow, phase, task }
			const controller = new TaskController({
				signal: createAbort().signal,
				task,
				attempt: 1,
				resource: undefined,
				results: () => workflow.results(),
				report: (input) => task.report(input),
				pulse: () => task.pulse(),
			})
			nodes[gate].pause()
			const closed = controller.paused
			nodes[gate].resume()
			expect([closed, controller.paused]).toStrictEqual([true, false])
		},
	)

	it.for<'workflow' | 'phase' | 'task'>(['workflow', 'phase', 'task'])(
		'reads open while every gate is closed after the %s node settles',
		(node) => {
			const workflow = createWorkflow(PIPELINE, { lifecycle: LIFECYCLE_FIXTURE })
			const phase = requireValue(workflow.phase('build'))
			const task = requireValue(phase.task('compile'))
			const nodes = { workflow, phase, task }
			const controller = new TaskController({
				signal: createAbort().signal,
				task,
				attempt: 1,
				resource: undefined,
				results: () => workflow.results(),
				report: (input) => task.report(input),
				pulse: () => task.pulse(),
			})
			workflow.pause()
			phase.pause()
			task.pause()
			const closed = controller.paused
			nodes[node].skip()
			expect([closed, controller.paused]).toStrictEqual([true, false])
			expect([workflow, phase, task].filter((entry) => entry.status === 'skipped')).toStrictEqual([
				nodes[node],
			])
		},
	)

	it('forwards `report`, `pulse`, and `results` calls to the runner closures', () => {
		const settled = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const done = requireValue(settled.phase('build')?.task('compile'))
		done.start()
		done.complete('built')
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const reports = createRecorder<readonly [TaskActivityInput]>()
		const pulses = createRecorder<readonly []>()
		const results = settled.results()
		const controller = new TaskController({
			signal: createAbort().signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => results,
			report: (input) => {
				reports.handler(input)
				return success({ operations: [], constraints: [], updated: 7 })
			},
			pulse: () => {
				pulses.handler()
				return false
			},
		})
		expect(controller.report({ note: 'compiling' })).toStrictEqual(
			success({ operations: [], constraints: [], updated: 7 }),
		)
		expect(controller.pulse()).toBe(false)
		expect(controller.results()).toBe(results)
		expect(results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['compile', 'completed'],
		])
		expect(reports.calls).toStrictEqual([[{ note: 'compiling' }]])
		expect(pulses.count).toBe(1)
	})

	it('parks until every gate opens when the task gate opens first', async () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const task = requireValue(phase.task('compile'))
		const controller = new TaskController({
			signal: createAbort().signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => workflow.results(),
			report: (input) => task.report(input),
			pulse: () => task.pulse(),
		})
		expect(controller.paused).toBe(false)
		await controller.wait()
		workflow.pause()
		phase.pause()
		task.pause()
		expect(controller.paused).toBe(true)
		const resumed = createRecorder<readonly []>()
		const parked = controller.wait().then(() => resumed.handler())
		task.resume()
		phase.resume()
		// delay-control: absence window in which a wait that skipped the workflow gate would resolve.
		await waitForDelay(5)
		expect(resumed.count).toBe(0)
		workflow.resume()
		await parked
		expect(resumed.count).toBe(1)
		expect(controller.paused).toBe(false)
	})

	it.for<['stop' | 'skip', string]>([
		['stop', 'stopped'],
		['skip', 'skipped'],
	])('stops parking on a task `%s` call', async ([verb, status]) => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const controller = new TaskController({
			signal: createAbort().signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => workflow.results(),
			report: (input) => task.report(input),
			pulse: () => task.pulse(),
		})
		task.pause()
		const parked = controller.wait()
		task[verb]()
		await parked
		expect([controller.paused, task.status]).toStrictEqual([false, status])
	})

	it('stops parking when its signal aborts', async () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const abort = createAbort()
		const controller = new TaskController({
			signal: abort.signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => workflow.results(),
			report: (input) => task.report(input),
			pulse: () => task.pulse(),
		})
		task.pause()
		const parked = controller.wait()
		abort.abort('run ended')
		await parked
		expect(controller.paused).toBe(true)
		expect(controller.aborted).toBe(true)
	})

	it('removes every gate listener it adds after a parked wait resolves', async () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const task = requireValue(phase.task('compile'))
		const controller = new TaskController({
			signal: createAbort().signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => workflow.results(),
			report: (input) => task.report(input),
			pulse: () => task.pulse(),
		})
		const before = [workflow, phase, task].map((node) => node.emitter.count())
		task.pause()
		const parked = controller.wait()
		const during = [workflow, phase, task].map((node) => node.emitter.count())
		task.resume()
		await parked
		expect(during.map((count, index) => count - requireValue(before[index]))).toStrictEqual([
			3, 3, 3,
		])
		expect([workflow, phase, task].map((node) => node.emitter.count())).toStrictEqual(before)
	})
})
