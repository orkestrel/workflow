import type { TaskSnapshot, WorkflowDefinition } from '@src/core'
import {
	createLifecycle,
	createWorkflow,
	isTaskResult,
	isTaskSnapshot,
	isWorkflowError,
	Task,
	taskDefinitionToSnapshot,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

const LIFECYCLE = createLifecycle()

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

	it('starts a pending task, counts the attempt, stamps the activity, and escalates to its parents', () => {
		const clock = { value: 100 }
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => clock.value })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const starts = createRecorder<readonly [id: string]>()
		task.emitter.on('start', starts.handler)
		task.start()
		expect(task.status).toBe('running')
		expect(task.attempts).toBe(1)
		expect(task.activity).toStrictEqual({ operations: [], constraints: [], updated: 100 })
		expect(starts.calls).toStrictEqual([['compile']])
		expect(task.phase.status).toBe('running')
		expect(task.workflow.status).toBe('running')
	})

	it('throws a `TRANSITION` error for a refused event and leaves the status unchanged', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.start()
		const restored = new Task(compile.snapshot(), {
			phase: compile.phase,
			escalate: () => undefined,
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		expect(restored.attempts).toBe(2)
		expect(restored.status).toBe('running')
		const spent = captureError(() => restored.start())
		expect(isWorkflowError(spent) && spent.code).toBe('TRANSITION')
		expect(restored.attempts).toBe(2)
	})

	it('boxes a completed value in a `TaskResult` with the full lineage and the clock timestamp', () => {
		const clock = { value: 100 }
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => clock.value })
		const task = requireValue(workflow.phase('build')?.task('compile'))
		const completes = createRecorder<readonly [result: unknown]>()
		task.emitter.on('complete', completes.handler)
		const value = { files: ['index.js'] }
		task.start()
		clock.value = 250
		task.complete(value)
		value.files.push('late.js')
		const result = requireValue(task.result)
		expect(isTaskResult(result)).toBe(true)
		expect(result.status).toBe('completed')
		expect(result.timestamp).toBe(250)
		expect(result.result).toEqual({ success: true, value: { files: ['index.js'] } })
		expect(result.task).toStrictEqual(task.context)
		expect(result.phase).toStrictEqual(task.phase.context)
		expect(result.workflow).toStrictEqual(workflow.context)
		expect(completes.calls).toStrictEqual([[result]])
	})

	it('boxes a normalized failure in a `TaskResult` with the clock timestamp', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => 400 })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		task.start()
		task.fail({ origin: 'handler', message: '' })
		const result = requireValue(task.result)
		expect(task.status).toBe('failed')
		expect(result.timestamp).toBe(400)
		expect(result.result).toStrictEqual({
			success: false,
			error: { origin: 'handler', message: 'unknown failure' },
		})
		expect(result.workflow.id).toBe('release')
		expect(result.phase.id).toBe('build')
		expect(result.task.id).toBe('lint')
	})

	it('throws a `RESTORE` error for a completed value that is not plain JSON data and stays running', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		task.start()
		const unclonable: unknown = { at: new Date(0) }
		const error = captureError(() => Reflect.apply(task.complete, task, [unclonable]))
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
		expect(task.status).toBe('running')
		expect(task.result).toBeUndefined()
	})

	it('replaces the activity on `report`, clears `silent`, and stamps it from the clock', () => {
		const clock = { value: 100 }
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => clock.value })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const reports = createRecorder<readonly [activity: unknown]>()
		task.emitter.on('report', reports.handler)
		task.start()
		task.lapse()
		clock.value = 150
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

	it('refuses `report` while not running and keeps the activity unchanged', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const pending = task.report({ note: 'early' })
		expect(pending.success).toBe(false)
		expect(!pending.success && pending.error.code).toBe('TRANSITION')
		expect(task.activity).toBeUndefined()
		task.start()
		const before = task.activity
		const malformed: unknown = { note: 7 }
		const refused = Reflect.apply(task.report, task, [malformed])
		expect(refused).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		expect(task.activity).toBe(before)
	})

	it('confirms liveness on `pulse` without moving the activity stamp backward', () => {
		const clock = { value: 200 }
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => clock.value })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		const pulses = createRecorder<readonly [activity: unknown]>()
		task.emitter.on('pulse', pulses.handler)
		expect(task.pulse()).toBe(false)
		task.start()
		task.report({ note: 'linting' })
		task.lapse()
		clock.value = 50
		expect(task.pulse()).toBe(true)
		expect(task.activity).toStrictEqual({
			note: 'linting',
			operations: [],
			constraints: [],
			updated: 200,
		})
		expect(task.silent).toBe(false)
		expect(pulses.count).toBe(1)
	})

	it('sets `silent` on `lapse` and emits `silence` once per quiet window', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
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

	it('gates `pause` and `resume` as plain booleans and clears the gate on a terminal status', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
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

	it('applies a `patch` while pending and refuses one afterward with `MUTATION`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const task = requireValue(workflow.phase('build')?.task('lint'))
		task.patch({ name: 'Lint sources', description: 'Run the linter' })
		expect(task.name).toBe('Lint sources')
		expect(task.context).toMatchObject({ name: 'Lint sources', description: 'Run the linter' })
		const empty = captureError(() => task.patch({}))
		expect(isWorkflowError(empty) && empty.code).toBe('MUTATION')
		task.start()
		const running = captureError(() => task.patch({ name: 'Late' }))
		expect(isWorkflowError(running) && running.code).toBe('MUTATION')
		expect(task.name).toBe('Lint sources')
	})

	it('emits `skip` and `stop` without a result and refuses either after a terminal status', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const lint = requireValue(workflow.phase('build')?.task('lint'))
		const skips = createRecorder<readonly []>()
		compile.emitter.on('skip', skips.handler)
		compile.skip()
		lint.start()
		lint.stop()
		expect([compile.status, lint.status]).toStrictEqual(['skipped', 'stopped'])
		expect([compile.result, lint.result]).toStrictEqual([undefined, undefined])
		expect(skips.count).toBe(1)
		const again = captureError(() => lint.skip())
		expect(isWorkflowError(again) && again.code).toBe('TRANSITION')
		expect(lint.status).toBe('stopped')
	})

	it('round-trips a snapshot through its guard into an equal task', () => {
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE,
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
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		expect(restored.snapshot()).toEqual(snapshot)
		expect(snapshot.metadata).toEqual({ target: 'es2024' })
	})

	it('routes a listener throw to the `error` handler and still completes the transition', () => {
		const fault = new Error('listener failed')
		const errors = createRecorder<readonly [error: unknown]>()
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE,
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

	it('takes `metadata` and `silence` from its own options over the snapshot and the mount', () => {
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE,
			silence: 5_000,
			phases: { build: { tasks: { compile: { metadata: { target: 'es2025' }, silence: 750 } } } },
		})
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const lint = requireValue(workflow.phase('build')?.task('lint'))
		expect(compile.snapshot().metadata).toEqual({ target: 'es2025' })
		expect(compile.silence).toBe(750)
		expect(lint.silence).toBe(5_000)
	})

	it.for([
		['an unknown key', { stray: true }],
		['a malformed lifecycle', { lifecycle: {} }],
		['a silence of zero', { silence: 0 }],
		['a fractional silence', { options: { silence: 1.5 } }],
		['a clock that is not callable', { now: 0 }],
	] as const)('throws a `SCHEDULE` error for a mount with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		const mount: unknown = {
			phase,
			escalate: () => undefined,
			lifecycle: LIFECYCLE,
			now: () => 0,
			...change,
		}
		const error = captureError(() =>
			Reflect.construct(Task, [
				taskDefinitionToSnapshot({ id: 'pack', name: 'Pack' }),
				mount,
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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		const snapshot: TaskSnapshot = taskDefinitionToSnapshot({ id: 'pack', name: 'Pack' })
		const changed: unknown = { ...snapshot, ...change }
		const error = captureError(() =>
			Reflect.construct(Task, [
				changed,
				{ phase, escalate: () => undefined, lifecycle: LIFECYCLE, now: () => 0 },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})
})
