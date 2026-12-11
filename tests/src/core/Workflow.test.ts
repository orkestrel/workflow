import type { WorkflowDefinition, WorkflowSnapshot } from '@src/core'
import {
	createLifecycle,
	createWorkflow,
	definitionToSnapshot,
	isWorkflowError,
	isWorkflowSnapshot,
	Workflow,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

const LIFECYCLE = createLifecycle()

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	phases: [
		{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] },
		{ id: 'test', name: 'Test', tasks: [{ id: 'unit', name: 'Unit' }] },
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'publish', name: 'Publish' }] },
	],
}

const EMPTY: WorkflowDefinition = { id: 'draft', name: 'Draft', phases: [] }

describe('Workflow', () => {
	it('exposes exactly the members of the `WorkflowInterface` interface', () => {
		expect(Object.getOwnPropertyNames(Workflow.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'emitter',
				'id',
				'name',
				'description',
				'context',
				'bail',
				'status',
				'phases',
				'paused',
				'destroyed',
				'phase',
				'results',
				'skip',
				'stop',
				'complete',
				'pause',
				'resume',
				'destroy',
				'add',
				'remove',
				'move',
				'update',
				'snapshot',
			].toSorted(),
		)
	})

	it('cascades each change from the task through the phase to the workflow, in that order', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const build = requireValue(workflow.phase('build'))
		const compile = requireValue(build.task('compile'))
		const log = createRecorder<readonly [event: string]>()
		compile.emitter.on('start', () => log.handler('task start'))
		compile.emitter.on('complete', () => log.handler('task complete'))
		build.emitter.on('start', () => log.handler('phase start'))
		build.emitter.on('complete', () => log.handler('phase complete'))
		workflow.emitter.on('start', () => log.handler('workflow start'))
		workflow.emitter.on('complete', () => log.handler('workflow complete'))
		compile.start()
		compile.complete(null)
		expect(log.calls.flat()).toStrictEqual([
			'task start',
			'phase start',
			'workflow start',
			'task complete',
			'phase complete',
		])
	})

	it('derives `failed` under `bail` and reports the failed result', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, bail: true })
		const fails = createRecorder<readonly [result: unknown]>()
		workflow.emitter.on('fail', fails.handler)
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.fail({ origin: 'handler', message: 'exit 1' })
		expect(workflow.status).toBe('failed')
		expect(fails.calls).toStrictEqual([[compile.result]])
		expect(workflow.results()).toStrictEqual([compile.result])
	})

	it('derives `completed` past a failed phase under `bail: false`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, bail: false })
		const completes = createRecorder<readonly []>()
		workflow.emitter.on('complete', completes.handler)
		const [compile, unit, publish] = ['build', 'test', 'ship'].map((id) =>
			requireValue(workflow.phase(id)?.tasks.tasks()[0]),
		)
		requireValue(compile).start()
		requireValue(compile).fail({ origin: 'handler', message: 'exit 1' })
		for (const task of [unit, publish].map((each) => requireValue(each))) {
			task.start()
			task.complete(null)
		}
		expect(workflow.phases.phases().map((phase) => phase.status)).toStrictEqual([
			'failed',
			'completed',
			'completed',
		])
		expect(workflow.status).toBe('completed')
		expect(completes.count).toBe(1)
	})

	it('carries the failed result of the phase that failed under `bail` on `fail`', () => {
		const [build, test, ship] = RELEASE.phases
		const workflow = createWorkflow(
			{
				...RELEASE,
				phases: [
					{ ...requireValue(build), bail: false },
					{ ...requireValue(test), bail: true },
					requireValue(ship),
				],
			},
			{ lifecycle: LIFECYCLE },
		)
		const fails = createRecorder<readonly [result: unknown]>()
		workflow.emitter.on('fail', fails.handler)
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const unit = requireValue(workflow.phase('test')?.task('unit'))
		compile.start()
		compile.fail({ origin: 'handler', message: 'exit 1' })
		expect(workflow.status).toBe('running')
		unit.start()
		unit.fail({ origin: 'timeout', message: 'deadline passed' })
		expect(workflow.status).toBe('failed')
		expect(fails.calls).toStrictEqual([[unit.result]])
	})

	it('derives `completed`, stamps `updated`, and emits `remove` then `complete` when `remove` drops the last open phase', () => {
		const clock = { value: 1_000 }
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => clock.value })
		const log = createRecorder<readonly [event: string]>()
		workflow.emitter.on('remove', () => log.handler('remove'))
		workflow.emitter.on('complete', () => log.handler('complete'))
		for (const task of [
			workflow.phase('build')?.task('compile'),
			workflow.phase('test')?.task('unit'),
		].map((each) => requireValue(each))) {
			task.start()
			task.complete(null)
		}
		expect(workflow.status).toBe('running')
		clock.value = 2_000
		expect(workflow.remove('ship').success).toBe(true)
		expect(log.calls.flat()).toStrictEqual(['remove', 'complete'])
		const snapshot = workflow.snapshot()
		expect(snapshot).toMatchObject({ status: 'completed', updated: 2_000 })
		const restored = new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 })
		expect(restored.snapshot()).toEqual(snapshot)
	})

	it('keeps a phase that declares `bail` when the definition sets none', () => {
		const workflow = createWorkflow(
			{
				...RELEASE,
				bail: false,
				phases: [{ id: 'build', name: 'Build', bail: true, tasks: [] }, ...RELEASE.phases.slice(1)],
			},
			{ lifecycle: LIFECYCLE },
		)
		expect(workflow.bail).toBe(false)
		expect(workflow.phases.phases().map((phase) => phase.bail)).toStrictEqual([true, false, false])
	})

	it('stamps `created` and each status change on `updated` from the clock', () => {
		const clock = { value: 1_000 }
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, now: () => clock.value })
		expect(workflow.snapshot()).toMatchObject({ created: 1_000, updated: 1_000 })
		clock.value = 2_000
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.snapshot().updated).toBe(2_000)
		clock.value = 3_000
		workflow.phase('build')?.task('compile')?.complete(null)
		expect(workflow.snapshot().updated).toBe(2_000)
		clock.value = 500
		workflow.stop()
		expect(workflow.snapshot()).toMatchObject({ created: 1_000, updated: 2_000 })
	})

	it('forces `skipped` or `stopped` while not terminal and keeps a terminal status', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const stops = createRecorder<readonly []>()
		const skips = createRecorder<readonly []>()
		workflow.emitter.on('stop', stops.handler)
		workflow.emitter.on('skip', skips.handler)
		workflow.stop()
		workflow.skip()
		workflow.complete()
		expect(workflow.status).toBe('stopped')
		expect([stops.count, skips.count]).toStrictEqual([1, 0])
		expect(workflow.phase('build')?.status).toBe('pending')
	})

	it('forces `completed` only for a pending tree that holds no task', () => {
		const empty = createWorkflow(
			{ ...EMPTY, phases: [{ id: 'build', name: 'Build', tasks: [] }] },
			{ lifecycle: LIFECYCLE },
		)
		const completes = createRecorder<readonly []>()
		empty.emitter.on('complete', completes.handler)
		empty.complete()
		empty.complete()
		expect(empty.status).toBe('completed')
		expect(completes.count).toBe(1)
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		workflow.complete()
		expect(workflow.status).toBe('pending')
	})

	it('keeps its override and pause gate through a snapshot', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		workflow.pause()
		workflow.phase('build')?.task('compile')?.start()
		workflow.phase('build')?.skip()
		const paused = workflow.snapshot()
		expect(isWorkflowSnapshot(paused)).toBe(true)
		expect(paused.paused).toBe(true)
		const resumed = new Workflow(paused, { lifecycle: LIFECYCLE, now: () => 0 })
		expect(resumed.paused).toBe(true)
		expect(resumed.snapshot()).toEqual(paused)
		resumed.skip()
		const skipped = resumed.snapshot()
		expect(skipped).toMatchObject({ status: 'skipped', override: 'skipped', paused: false })
		const restored = new Workflow(skipped, { lifecycle: LIFECYCLE, now: () => 0 })
		expect(restored.status).toBe('skipped')
		expect(restored.snapshot()).toEqual(skipped)
	})

	it('gates `pause` and `resume` as plain booleans', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const pauses = createRecorder<readonly []>()
		const resumes = createRecorder<readonly []>()
		workflow.emitter.on('pause', pauses.handler)
		workflow.emitter.on('resume', resumes.handler)
		workflow.resume()
		workflow.pause()
		workflow.pause()
		expect(workflow.paused).toBe(true)
		workflow.resume()
		expect(workflow.paused).toBe(false)
		expect([pauses.count, resumes.count]).toStrictEqual([1, 1])
		workflow.pause()
		workflow.stop()
		expect(workflow.paused).toBe(false)
		workflow.pause()
		expect(workflow.paused).toBe(false)
	})

	it('edits only positions inside the pending suffix', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }, 0)).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { workflow: 'release', boundary: 1, positions: [0] } },
		})
		expect(workflow.move('ship', 0)).toMatchObject({
			success: false,
			error: { context: { boundary: 1, positions: [0] } },
		})
		expect(workflow.remove('build')).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		expect(workflow.update('build', { name: 'Late' })).toMatchObject({ success: false })
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }, 1).success).toBe(true)
		expect(workflow.move('ship', 1).success).toBe(true)
		expect(workflow.update('test', { name: 'Test all' }).success).toBe(true)
		expect(workflow.remove('docs').success).toBe(true)
		expect(workflow.phases.phases().map((phase) => [phase.id, phase.name])).toStrictEqual([
			['build', 'Build'],
			['ship', 'Ship'],
			['test', 'Test all'],
		])
		const snapshot = workflow.snapshot()
		expect(new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }).snapshot()).toEqual(
			snapshot,
		)
	})

	it('names the workflow, the edit, and each position outside the pending suffix in a refusal', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.complete(null)
		workflow.phase('test')?.task('unit')?.start()
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }, 0)).toMatchObject({
			error: {
				message:
					'Workflow "release" refuses the add: position 0 precedes the pending suffix, which begins at position 2',
				context: { operation: 'add', boundary: 2, positions: [0] },
			},
		})
		expect(workflow.move('build', 1)).toMatchObject({
			error: {
				message:
					'Workflow "release" refuses the move: positions 0, 1 precede the pending suffix, which begins at position 2',
				context: { operation: 'move', boundary: 2, positions: [0, 1] },
			},
		})
		expect(workflow.move('build', 0)).toMatchObject({
			error: { context: { positions: [0] } },
		})
	})

	it('reads the pending suffix as the trailing run of pending phases', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		workflow.phase('ship')?.skip()
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }, 1)).toMatchObject({
			success: false,
			error: { context: { boundary: 3, positions: [1] } },
		})
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }).success).toBe(true)
	})

	it('refuses every edit while terminal', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		workflow.stop()
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { workflow: 'release', status: 'stopped' } },
		})
		expect(workflow.remove('ship')).toMatchObject({ success: false })
		expect(workflow.phases.count).toBe(3)
	})

	it('lists the faults and repeated ids of a refused phase definition', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const adds = createRecorder<readonly [phase: unknown, index: number]>()
		workflow.emitter.on('add', adds.handler)
		const repeated = workflow.add({
			id: 'docs',
			name: 'Docs',
			tasks: [
				{ id: 'write', name: 'Write' },
				{ id: 'write', name: 'Write again' },
			],
		})
		expect(repeated).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { faults: [], duplicates: [['tasks', '1', 'id']] } },
		})
		const malformed: unknown = { id: 'docs', name: '', tasks: [], stray: 1 }
		const refused: unknown = Reflect.apply(workflow.add, workflow, [malformed])
		expect(refused).toMatchObject({
			success: false,
			error: { context: { faults: [expect.anything(), expect.anything()], duplicates: [] } },
		})
		expect(workflow.add({ id: 'ship', name: 'Ship again', tasks: [] })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { id: 'ship' } },
		})
		expect(adds.count).toBe(0)
		expect(workflow.phases.count).toBe(3)
	})

	it('stops every open node, emits `destroy`, then tears down each emitter', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const build = requireValue(workflow.phase('build'))
		const compile = requireValue(build.task('compile'))
		compile.start()
		const log = createRecorder<readonly [event: string]>()
		workflow.emitter.on('stop', () => log.handler('workflow stop'))
		build.emitter.on('stop', () => log.handler('phase stop'))
		compile.emitter.on('stop', () => log.handler('task stop'))
		workflow.emitter.on('destroy', () =>
			log.handler(
				`destroy ${[workflow.emitter, build.emitter, compile.emitter].some((emitter) => emitter.destroyed)}`,
			),
		)
		workflow.destroy()
		workflow.destroy()
		expect(log.calls.flat()).toStrictEqual([
			'workflow stop',
			'phase stop',
			'task stop',
			'destroy false',
		])
		expect(workflow.destroyed).toBe(true)
		expect(workflow.status).toBe('stopped')
		expect(workflow.phases.phases().map((phase) => phase.status)).toStrictEqual([
			'stopped',
			'stopped',
			'stopped',
		])
		expect(workflow.phase('ship')?.task('publish')?.status).toBe('stopped')
		expect(
			workflow.phases
				.phases()
				.flatMap((phase) => [phase.emitter, ...phase.tasks.tasks().map((task) => task.emitter)])
				.every((emitter) => emitter.destroyed),
		).toBe(true)
		expect(workflow.emitter.destroyed).toBe(true)
	})

	it('emits `destroy` once when a `destroy` listener destroys the workflow again', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const destroys = createRecorder<readonly []>()
		workflow.emitter.on('destroy', destroys.handler)
		workflow.emitter.on('destroy', () => workflow.destroy())
		workflow.destroy()
		expect(destroys.count).toBe(1)
		expect(workflow.destroyed).toBe(true)
	})

	it('keeps each terminal node unchanged on `destroy`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, bail: false })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.complete(null)
		workflow.destroy()
		expect(compile.status).toBe('completed')
		expect(workflow.phase('build')?.status).toBe('completed')
		expect(workflow.phase('test')?.status).toBe('stopped')
		workflow.pause()
		expect(workflow.paused).toBe(false)
	})

	it('routes a listener throw to the `error` handler', () => {
		const fault = new Error('listener failed')
		const errors = createRecorder<readonly [error: unknown]>()
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE,
			on: {
				start: () => {
					throw fault
				},
			},
			error: errors.handler,
		})
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.status).toBe('running')
		expect(errors.calls.map(([error]) => error)).toStrictEqual([fault])
	})

	it.for([
		['a recorded status its phases do not derive', { status: 'running' }],
		[
			'a completed override over a tree that holds a task',
			{ status: 'completed', override: 'completed' },
		],
		['a malformed id', { id: '' }],
	] as const)('throws a `RESTORE` error for a snapshot with %s', ([, change]) => {
		const snapshot: WorkflowSnapshot = definitionToSnapshot(RELEASE, 0)
		const changed: unknown = { ...snapshot, ...change }
		const error = captureError(() =>
			Reflect.construct(Workflow, [changed, { lifecycle: LIFECYCLE, now: () => 0 }]),
		)
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it('names the workflow and the vacuous `completed` override in a refused snapshot over a tree that holds a task', () => {
		const snapshot: WorkflowSnapshot = definitionToSnapshot(RELEASE, 0)
		const error = captureError(
			() =>
				new Workflow(
					{ ...snapshot, status: 'completed', override: 'completed' },
					{ lifecycle: LIFECYCLE, now: () => 0 },
				),
		)
		expect(error).toMatchObject({
			code: 'RESTORE',
			message:
				'Workflow snapshot "release" records a completed override, which only a pending workflow with no task takes',
			context: { workflow: 'release', override: 'completed', derived: 'pending' },
		})
	})

	it('throws a `RESTORE` error for a started phase after a phase that blocks the run', () => {
		const source = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		source.phase('test')?.task('unit')?.start()
		const snapshot = source.snapshot()
		const error = captureError(() => new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }))
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it.for([
		['an unknown key', { stray: true }],
		['a missing lifecycle', { lifecycle: undefined }],
		['a non-boolean bail', { bail: 'yes' }],
		['a silence of zero', { silence: 0 }],
	] as const)('throws a `SCHEDULE` error for a mount with %s', ([, change]) => {
		const error = captureError(() =>
			Reflect.construct(Workflow, [
				definitionToSnapshot(EMPTY, 0),
				{ lifecycle: LIFECYCLE, now: () => 0, ...change },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})
})
