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

describe('TaskController', () => {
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
		expect(controller.input).toStrictEqual({ target: 'linux' })
		expect(controller.task).toStrictEqual(task.context)
		expect(controller.attempt).toBe(2)
		expect(controller.resource).toBe('connection')
		expect(controller.aborted).toBe(false)
		abort.abort('stop')
		expect(controller.aborted).toBe(true)
	})

	it('forwards report, pulse, and results to the runner closures', () => {
		const workflow = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const reports = createRecorder<readonly [TaskActivityInput]>()
		const pulses = createRecorder<readonly []>()
		const controller = new TaskController({
			signal: createAbort().signal,
			task,
			attempt: 1,
			resource: undefined,
			results: () => [],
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
		expect(controller.results()).toStrictEqual([])
		expect(reports.calls).toStrictEqual([[{ note: 'compiling' }]])
		expect(pulses.count).toBe(1)
	})

	it('reports each paused gate and parks until every gate opens', async () => {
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
		workflow.resume()
		phase.resume()
		await waitForDelay(5)
		expect(resumed.count).toBe(0)
		task.resume()
		await parked
		expect(resumed.count).toBe(1)
		expect(controller.paused).toBe(false)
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

	it('rejects a malformed bag with SCHEDULE', () => {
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
})
