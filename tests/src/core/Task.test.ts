import type { TaskActivity, TaskResult, TaskSnapshot, WorkflowDefinition } from '@src/core'
import {
	createWorkflow,
	isTaskResult,
	isTaskSnapshot,
	isWorkflowError,
	Task,
	taskDefinitionToSnapshot,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE, TestClock } from '../../setup.js'

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	description: 'Ship the package',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'compile', name: 'Compile', retries: 1 },
				{ id: 'lint', name: 'Lint' },
			],
		},
	],
}

describe('Task', () => {
	it('exposes exactly the members of the `TaskInterface` interface', () => {
		expect(Object.getOwnPropertyNames(Task.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'emitter',
				'id',
				'name',
				'description',
				'context',
				'phase',
				'workflow',
				'status',
				'attempts',
				'result',
				'behavior',
				'retries',
				'timeout',
				'activity',
				'silence',
				'silent',
				'paused',
				'start',
				'complete',
				'fail',
				'skip',
				'stop',
				'report',
				'pulse',
				'lapse',
				'pause',
				'resume',
				'patch',
				'snapshot',
			].toSorted(),
		)
	})

	it.for([
		['an unknown key', { stray: true }],
		['a malformed lifecycle', { lifecycle: {} }],
		['a silence of zero', { silence: 0 }],
		['a fractional silence', { options: { silence: 1.5 } }],
		['a clock that is not callable', { now: 0 }],
	] as const)('throws a `SCHEDULE` error for a mount with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const error = captureError(() =>
			Reflect.construct(Task, [
				taskDefinitionToSnapshot({ id: 'pack', name: 'Pack' }),
				{ phase, escalate: () => undefined, lifecycle: LIFECYCLE_FIXTURE, now: () => 0, ...change },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it.for([
		['a fractional attempt count', { attempts: 1.5 }],
		['a missing name', { name: undefined }],
		['a completed status with no result', { status: 'completed', attempts: 1 }],
		['a pending status with a spent budget', { attempts: 1 }],
	] as const)('throws a `RESTORE` error for a snapshot with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const snapshot: TaskSnapshot = taskDefinitionToSnapshot({ id: 'pack', name: 'Pack' })
		const changed: unknown = { ...snapshot, ...change }
		const error = captureError(() =>
			Reflect.construct(Task, [
				changed,
				{ phase, escalate: () => undefined, lifecycle: LIFECYCLE_FIXTURE, now: () => 0 },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it('throws a `MUTATION` error for a snapshot whose `activity` field is malformed', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const malformed: unknown = {
			...taskDefinitionToSnapshot({ id: 'pack', name: 'Pack' }),
			activity: { operations: 'none' },
		}
		const error = captureError(() =>
			Reflect.construct(Task, [
				malformed,
				{ phase, escalate: () => undefined, lifecycle: LIFECYCLE_FIXTURE, now: () => 0 },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('MUTATION')
	})

	it('takes the `metadata` and `silence` options of its own bag over the snapshot field and the mount value', () => {
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			silence: 5_000,
			phases: { build: { tasks: { compile: { metadata: { target: 'es2025' }, silence: 750 } } } },
		})
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const lint = requireValue(workflow.phase('build')?.task('lint'))
		expect(compile.snapshot().metadata).toEqual({ target: 'es2025' })
		expect(compile.silence).toBe(750)
		expect(lint.silence).toBe(5_000)
	})

	it('routes a listener throw to the `error` handler and still completes the transition', () => {
		const fault = new Error('listener failed')
		const errors = createRecorder<readonly [error: unknown]>()
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			phases: {
				build: {
					tasks: {
						lint: {
							on: {
								start: () => {
									throw fault
								},
							},
							error: errors.handler,
						},
					},
				},
			},
		})
		const task = requireValue(workflow.phase('build')?.task('lint'))
		task.start()
		expect(task.status).toBe('running')
		expect(errors.calls.map(([error]) => error)).toStrictEqual([fault])
		expect(workflow.status).toBe('running')
	})

	it('starts a pending task, counts the attempt, stamps the activity, and escalates to its phase and then its workflow', () => {
		const clock = new TestClock(100)
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const log = createRecorder<readonly [event: string]>()
		task.emitter.on('start', (id) => log.handler(`task start ${id}`))
		task.phase.emitter.on('start', (id) => log.handler(`phase start ${id}`))
		workflow.emitter.on('start', (id) => log.handler(`workflow start ${id}`))
		clock.advance(50)
		task.start()
		expect(task.status).toBe('running')
		expect(task.attempts).toBe(1)
		expect(task.activity).toStrictEqual({ operations: [], constraints: [], updated: 150 })
		expect(log.calls.flat()).toStrictEqual([
			'task start compile',
			'phase start build',
			'workflow start release',
		])
		expect([task.phase.status, task.workflow.status]).toStrictEqual(['running', 'running'])
	})

	it('throws a `TRANSITION` error for a refused event and leaves the status unchanged', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const pending = captureError(() => task.complete('done'))
		expect(isWorkflowError(pending) && pending.code).toBe('TRANSITION')
		expect(pending).toMatchObject({ context: { task: 'lint', from: 'pending', event: 'complete' } })
		expect(task.status).toBe('pending')
		expect(task.result).toBeUndefined()
		task.start()
		task.complete('done')
		const settled = captureError(() => task.start())
		expect(isWorkflowError(settled) && settled.code).toBe('TRANSITION')
		expect(task.status).toBe('completed')
		expect(task.attempts).toBe(1)
	})

	it('restarts a running task only while the retry budget holds an attempt', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const lint = requireValue(workflow.phase('build')?.task('lint'))
		compile.start()
		compile.start()
		expect(compile.attempts).toBe(2)
		const spent = captureError(() => compile.start())
		expect(isWorkflowError(spent) && spent.code).toBe('TRANSITION')
		expect(compile.attempts).toBe(2)
		expect(compile.status).toBe('running')
		lint.start()
		const unbudgeted = captureError(() => lint.start())
		expect(isWorkflowError(unbudgeted) && unbudgeted.code).toBe('TRANSITION')
		expect(lint.attempts).toBe(1)
	})

	it('never refills the retry budget of a restored task', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.start()
		const restored = new Task(compile.snapshot(), {
			phase: compile.phase,
			escalate: () => undefined,
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		expect(restored.attempts).toBe(2)
		expect(restored.status).toBe('running')
		const spent = captureError(() => restored.start())
		expect(isWorkflowError(spent) && spent.code).toBe('TRANSITION')
		expect(restored.attempts).toBe(2)
	})

	it('boxes a completed value in a `TaskResult` record with the full lineage and the clock timestamp', () => {
		const clock = new TestClock(100)
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const completes = createRecorder<readonly [result: TaskResult]>()
		task.emitter.on('complete', completes.handler)
		const value = { files: ['index.js'] }
		task.start()
		clock.set(250)
		task.complete(value)
		value.files.push('late.js')
		const result = requireValue(task.result)
		const release = { id: 'release', name: 'Release', description: 'Ship the package' }
		const build = { id: 'build', name: 'Build', workflow: release }
		expect(isTaskResult(result)).toBe(true)
		expect(result.status).toBe('completed')
		expect(result.timestamp).toBe(250)
		expect(result.result).toEqual({ success: true, value: { files: ['index.js'] } })
		expect(result.task).toStrictEqual({ id: 'compile', name: 'Compile', phase: build })
		expect(result.phase).toStrictEqual(build)
		expect(result.workflow).toStrictEqual(release)
		expect(completes.calls).toStrictEqual([[result]])
	})

	it('throws a `MUTATION` error for a completed value that is not plain JSON data and stays running', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		task.start()
		const unclonable: unknown = { at: new Date(0) }
		const error = captureError(() => Reflect.apply(task.complete, task, [unclonable]))
		expect(isWorkflowError(error) && error.code).toBe('MUTATION')
		expect(task.status).toBe('running')
		expect(task.result).toBeUndefined()
	})

	it.for([
		[
			'a catalog origin and a message',
			{ origin: 'timeout', message: 'took too long' },
			{ origin: 'timeout', message: 'took too long' },
		],
		[
			'an empty message',
			{ origin: 'handler', message: '' },
			{ origin: 'handler', message: 'unknown failure' },
		],
	] as const)(
		'boxes the normalized failure of %s in a `TaskResult` record with the clock timestamp and emits it',
		([, failure, expected]) => {
			const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, now: () => 400 })
			const task = requireValue(workflow.phase('build')?.task('lint'))
			const fails = createRecorder<readonly [result: TaskResult]>()
			task.emitter.on('fail', fails.handler)
			task.start()
			task.fail(failure)
			const result = requireValue(task.result)
			expect(task.status).toBe('failed')
			expect(result.status).toBe('failed')
			expect(result.timestamp).toBe(400)
			expect(result.result).toStrictEqual({ success: false, error: expected })
			expect([result.workflow.id, result.phase.id, result.task.id]).toStrictEqual([
				'release',
				'build',
				'lint',
			])
			expect(fails.calls).toStrictEqual([[result]])
		},
	)

	it.for([
		['skip', 'skipped'],
		['stop', 'stopped'],
	] as const)(
		'emits the `%s` event without a result and refuses a later event in the terminal status',
		([event, status]) => {
			const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
			const task = requireValue(workflow.phase('build')?.task('lint'))
			const settles = createRecorder<readonly []>()
			task.emitter.on(event, settles.handler)
			task[event]()
			expect(task.status).toBe(status)
			expect(task.result).toBeUndefined()
			const again = captureError(() => task[event]())
			expect(isWorkflowError(again) && again.code).toBe('TRANSITION')
			const late = captureError(() => task.start())
			expect(isWorkflowError(late) && late.code).toBe('TRANSITION')
			expect(task.status).toBe(status)
			expect(settles.calls).toStrictEqual([[]])
		},
	)

	it('replaces the activity through the `report` method, clears the `silent` flag, and stamps it from the clock', () => {
		const clock = new TestClock(100)
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const reports = createRecorder<readonly [activity: TaskActivity]>()
		task.emitter.on('report', reports.handler)
		task.start()
		task.lapse()
		clock.set(150)
		const reported = task.report({ note: 'checked 3 files', progress: { progress: 3, total: 9 } })
		expect(reported.success).toBe(true)
		expect(task.activity).toEqual({
			note: 'checked 3 files',
			progress: { progress: 3, total: 9 },
			operations: [],
			constraints: [],
			updated: 150,
		})
		expect(task.silent).toBe(false)
		expect(reports.calls).toStrictEqual([[task.activity]])
		task.report({ note: 'checked 9 files' })
		expect(task.activity?.progress).toBeUndefined()
	})

	it('refuses a `report` call while not running and keeps the activity unchanged', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const pending = task.report({ note: 'early' })
		expect(pending.success).toBe(false)
		expect(!pending.success && pending.error.code).toBe('TRANSITION')
		expect(task.activity).toBeUndefined()
		task.start()
		const before = task.activity
		const malformed: unknown = { note: 7 }
		const refused: unknown = Reflect.apply(task.report, task, [malformed])
		expect(refused).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		expect(task.activity).toBe(before)
	})

	it('confirms liveness through the `pulse` method, restamps the activity forward, and never moves the stamp backward', () => {
		const clock = new TestClock(200)
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const pulses = createRecorder<readonly [activity: TaskActivity]>()
		task.emitter.on('pulse', pulses.handler)
		expect(task.pulse()).toBe(false)
		task.start()
		task.report({ note: 'linting' })
		task.lapse()
		clock.set(50)
		expect(task.pulse()).toBe(true)
		const held = task.activity
		expect(held).toStrictEqual({ note: 'linting', operations: [], constraints: [], updated: 200 })
		expect(task.silent).toBe(false)
		clock.set(300)
		expect(task.pulse()).toBe(true)
		expect(task.activity).toStrictEqual({
			note: 'linting',
			operations: [],
			constraints: [],
			updated: 300,
		})
		expect(pulses.calls).toStrictEqual([[held], [task.activity]])
	})

	it('sets the `silent` flag through the `lapse` method and emits the `silence` event once per quiet window', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const silences = createRecorder<readonly []>()
		task.emitter.on('silence', silences.handler)
		expect(task.lapse()).toBe(false)
		task.start()
		expect(task.lapse()).toBe(true)
		expect(task.lapse()).toBe(false)
		expect(task.silent).toBe(true)
		expect(silences.count).toBe(1)
		task.pulse()
		expect(task.lapse()).toBe(true)
		expect(silences.count).toBe(2)
		task.complete(null)
		expect(task.silent).toBe(false)
		expect(task.lapse()).toBe(false)
	})

	it('gates the `pause` and `resume` methods as plain booleans and clears the gate on a terminal status', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const pauses = createRecorder<readonly []>()
		const resumes = createRecorder<readonly []>()
		task.emitter.on('pause', pauses.handler)
		task.emitter.on('resume', resumes.handler)
		task.resume()
		expect(resumes.count).toBe(0)
		task.pause()
		task.pause()
		expect(task.paused).toBe(true)
		expect(pauses.count).toBe(1)
		task.resume()
		expect(task.paused).toBe(false)
		expect(resumes.count).toBe(1)
		task.start()
		task.pause()
		task.stop()
		expect(task.paused).toBe(false)
		task.pause()
		expect(task.paused).toBe(false)
		expect(pauses.count).toBe(2)
	})

	it('applies each field of a `patch` call while pending, keeps the fields a patch omits, and refuses one afterward with a `MUTATION` error', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		task.patch({ description: 'Run the linter' })
		expect([task.name, task.description]).toStrictEqual(['Lint', 'Run the linter'])
		task.patch({ name: 'Lint sources' })
		expect([task.name, task.description]).toStrictEqual(['Lint sources', 'Run the linter'])
		expect(task.context).toMatchObject({ name: 'Lint sources', description: 'Run the linter' })
		const empty = captureError(() => task.patch({}))
		expect(isWorkflowError(empty) && empty.code).toBe('MUTATION')
		task.start()
		const running = captureError(() => task.patch({ name: 'Late' }))
		expect(isWorkflowError(running) && running.code).toBe('MUTATION')
		expect(task.name).toBe('Lint sources')
	})

	it('round-trips a snapshot through its guard into an equal task', () => {
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 300,
			phases: { build: { tasks: { compile: { metadata: { target: 'es2024' } } } } },
		})
		const task = requireValue(workflow.phase('build')?.task('compile'))
		task.start()
		task.report({ note: 'emitting', operations: [{ id: 'emit', name: 'Emit', started: 300 }] })
		task.fail({ origin: 'timeout', message: 'took too long' })
		const snapshot = task.snapshot()
		expect(isTaskSnapshot(snapshot)).toBe(true)
		const restored = new Task(snapshot, {
			phase: task.phase,
			escalate: () => undefined,
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		expect(restored.snapshot()).toEqual(snapshot)
		expect(snapshot.metadata).toEqual({ target: 'es2024' })
	})
})
