import type { LifecycleStatus, PhaseSnapshot, TaskInterface, WorkflowDefinition } from '@src/core'
import {
	createLifecycle,
	createWorkflow,
	isPhaseSnapshot,
	isWorkflowError,
	Phase,
	phaseDefinitionToSnapshot,
	Workflow,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

const LIFECYCLE = createLifecycle()

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'compile', name: 'Compile' },
				{ id: 'lint', name: 'Lint' },
			],
		},
	],
}

describe('Phase', () => {
	it('exposes exactly the members of the `PhaseInterface` interface', () => {
		expect(Object.getOwnPropertyNames(Phase.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'emitter',
				'id',
				'name',
				'description',
				'context',
				'workflow',
				'status',
				'bail',
				'concurrency',
				'paused',
				'tasks',
				'task',
				'results',
				'skip',
				'stop',
				'pause',
				'resume',
				'add',
				'remove',
				'move',
				'update',
				'patch',
				'snapshot',
			].toSorted(),
		)
	})

	it.for<readonly [string, (task: TaskInterface) => void, LifecycleStatus]>([
		['pending', () => undefined, 'pending'],
		['running', (task) => task.start(), 'running'],
		[
			'completed',
			(task) => {
				task.start()
				task.complete(null)
			},
			'completed',
		],
		[
			'failed',
			(task) => {
				task.start()
				task.fail({ origin: 'handler', message: 'exit 1' })
			},
			'failed',
		],
		['stopped', (task) => task.stop(), 'stopped'],
		['skipped', (task) => task.skip(), 'skipped'],
	])('derives %s from its tasks', ([, settle, expected]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		phase.tasks.tasks().forEach(settle)
		expect(phase.status).toBe(expected)
	})

	it('emits each phase event only on a status change', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		const starts = createRecorder<readonly [id: string]>()
		const completes = createRecorder<readonly []>()
		phase.emitter.on('start', starts.handler)
		phase.emitter.on('complete', completes.handler)
		const [compile, lint] = phase.tasks.tasks()
		requireValue(compile).start()
		requireValue(lint).start()
		requireValue(compile).complete(null)
		expect(starts.calls).toStrictEqual([['build']])
		expect(completes.count).toBe(0)
		requireValue(lint).complete(null)
		expect(completes.count).toBe(1)
	})

	it('emits `fail` with the failed result after its tasks settle under `bail: false`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, bail: false })
		const phase = requireValue(workflow.phase('build'))
		const fails = createRecorder<readonly [result: unknown]>()
		phase.emitter.on('fail', fails.handler)
		const compile = requireValue(phase.task('compile'))
		const lint = requireValue(phase.task('lint'))
		compile.start()
		lint.start()
		compile.fail({ origin: 'handler', message: 'exit 2' })
		expect(phase.status).toBe('running')
		expect(fails.count).toBe(0)
		lint.complete(null)
		expect(phase.status).toBe('failed')
		expect(fails.calls).toStrictEqual([[compile.result]])
		expect(workflow.status).toBe('completed')
	})

	it('forces `skipped` or `stopped` while not terminal and keeps a terminal status', () => {
		const workflow = createWorkflow(
			{
				...RELEASE,
				phases: [
					...RELEASE.phases,
					{ id: 'ship', name: 'Ship', tasks: [{ id: 'publish', name: 'Publish' }] },
				],
			},
			{ lifecycle: LIFECYCLE },
		)
		const build = requireValue(workflow.phase('build'))
		const ship = requireValue(workflow.phase('ship'))
		const stops = createRecorder<readonly []>()
		build.emitter.on('stop', stops.handler)
		build.task('compile')?.start()
		build.stop()
		expect(build.status).toBe('stopped')
		expect(build.task('compile')?.status).toBe('running')
		build.skip()
		expect(build.status).toBe('stopped')
		expect(stops.count).toBe(1)
		ship.task('publish')?.start()
		ship.task('publish')?.complete(null)
		ship.skip()
		ship.stop()
		expect(ship.status).toBe('completed')
	})

	it('keeps its override through a snapshot', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		phase.skip()
		const snapshot = phase.snapshot()
		expect(snapshot).toMatchObject({ status: 'skipped', override: 'skipped' })
		expect(isPhaseSnapshot(snapshot)).toBe(true)
		const restored = new Phase(snapshot, {
			workflow,
			escalate: () => undefined,
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		expect(restored.status).toBe('skipped')
		expect(restored.snapshot()).toEqual(snapshot)
	})

	it('edits any position while pending and emits each edit', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		const adds = createRecorder<readonly [task: unknown, index: number]>()
		phase.emitter.on('add', adds.handler)
		const added = phase.add({ id: 'format', name: 'Format' }, 0)
		expect(added.success).toBe(true)
		expect(adds.calls).toStrictEqual([[phase.task('format'), 0]])
		expect(phase.move('format', 2).success).toBe(true)
		expect(phase.update('format', { name: 'Format sources' }).success).toBe(true)
		expect(phase.remove('compile').success).toBe(true)
		expect(phase.tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['lint', 'Lint'],
			['format', 'Format sources'],
		])
	})

	it('accepts only an appending `add` while running', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		phase.task('compile')?.start()
		const inserted = phase.add({ id: 'format', name: 'Format' }, 0)
		expect(inserted).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { phase: 'build', status: 'running', index: 0 } },
		})
		expect(phase.add({ id: 'format', name: 'Format' }).success).toBe(true)
		expect(phase.add({ id: 'pack', name: 'Pack' }, 3).success).toBe(true)
		for (const refused of [
			phase.remove('lint'),
			phase.move('lint', 0),
			phase.update('lint', { name: 'Lint again' }),
		]) {
			expect(refused).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		}
		expect(phase.tasks.tasks().map((task) => task.id)).toStrictEqual([
			'compile',
			'lint',
			'format',
			'pack',
		])
		const snapshot = workflow.snapshot()
		expect(new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }).snapshot()).toEqual(
			snapshot,
		)
	})

	it('refuses `add` to a pending phase before the pending suffix and keeps the tree restorable', () => {
		const workflow = createWorkflow(
			{ ...RELEASE, phases: [{ id: 'docs', name: 'Docs', tasks: [] }, ...RELEASE.phases] },
			{ lifecycle: LIFECYCLE },
		)
		const docs = requireValue(workflow.phase('docs'))
		workflow.phase('build')?.task('compile')?.start()
		expect(docs.add({ id: 'draft', name: 'Draft' })).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				message:
					'Workflow "release" fixes phase "docs" at position 0, which precedes the pending suffix that begins at position 2',
				context: { workflow: 'release', phase: 'docs', boundary: 2, positions: [0] },
			},
		})
		expect(docs.tasks.count).toBe(0)
		const snapshot = workflow.snapshot()
		expect(new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }).snapshot()).toEqual(
			snapshot,
		)
	})

	it('refuses every task edit and `patch` on a pending phase that a forced later phase fixed in place', () => {
		const workflow = createWorkflow(
			{
				...RELEASE,
				phases: [
					...RELEASE.phases,
					{ id: 'ship', name: 'Ship', tasks: [{ id: 'publish', name: 'Publish' }] },
				],
			},
			{ lifecycle: LIFECYCLE },
		)
		const build = requireValue(workflow.phase('build'))
		workflow.phase('ship')?.skip()
		expect(workflow.status).toBe('running')
		const expected = {
			success: false,
			error: {
				code: 'MUTATION',
				context: { workflow: 'release', phase: 'build', boundary: 2, positions: [0] },
			},
		}
		expect(build.add({ id: 'format', name: 'Format' })).toMatchObject(expected)
		expect(build.remove('lint')).toMatchObject(expected)
		expect(build.move('lint', 0)).toMatchObject(expected)
		expect(build.update('lint', { name: 'Lint again' })).toMatchObject(expected)
		expect(captureError(() => build.patch({ name: 'Late' }))).toMatchObject(expected.error)
		expect(build.tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['compile', 'Compile'],
			['lint', 'Lint'],
		])
		expect(build.name).toBe('Build')
		const snapshot = workflow.snapshot()
		expect(new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }).snapshot()).toEqual(
			snapshot,
		)
	})

	it('accepts every task edit and `patch` on a pending phase inside the pending suffix and keeps the tree restorable', () => {
		const workflow = createWorkflow(
			{
				...RELEASE,
				phases: [
					...RELEASE.phases,
					{
						id: 'ship',
						name: 'Ship',
						tasks: [
							{ id: 'publish', name: 'Publish' },
							{ id: 'announce', name: 'Announce' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE },
		)
		const ship = requireValue(workflow.phase('ship'))
		workflow.phase('build')?.task('compile')?.start()
		expect(ship.add({ id: 'tag', name: 'Tag' }, 0).success).toBe(true)
		expect(ship.remove('announce').success).toBe(true)
		expect(ship.move('tag', 1).success).toBe(true)
		expect(ship.update('publish', { name: 'Publish all' }).success).toBe(true)
		ship.patch({ name: 'Ship it' })
		expect(ship.tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['publish', 'Publish all'],
			['tag', 'Tag'],
		])
		expect(ship.name).toBe('Ship it')
		const snapshot = workflow.snapshot()
		expect(new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }).snapshot()).toEqual(
			snapshot,
		)
	})

	it('accepts every task edit on a pending phase that its workflow no longer holds', () => {
		const workflow = createWorkflow(
			{
				...RELEASE,
				phases: [
					...RELEASE.phases,
					{ id: 'ship', name: 'Ship', tasks: [{ id: 'publish', name: 'Publish' }] },
				],
			},
			{ lifecycle: LIFECYCLE },
		)
		const ship = requireValue(workflow.phase('ship'))
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.remove('ship').success).toBe(true)
		expect(ship.add({ id: 'tag', name: 'Tag' }, 0).success).toBe(true)
		expect(ship.tasks.tasks().map((task) => task.id)).toStrictEqual(['tag', 'publish'])
	})

	it.for([
		['stopped', 'stop'],
		['skipped', 'skip'],
	] as const)('refuses every task edit on a pending phase of a %s workflow', ([status, settle]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const build = requireValue(workflow.phase('build'))
		workflow[settle]()
		const expected = {
			success: false,
			error: { code: 'MUTATION', context: { workflow: 'release', phase: 'build', status } },
		}
		expect(build.status).toBe('pending')
		expect(build.add({ id: 'format', name: 'Format' })).toMatchObject(expected)
		expect(build.remove('lint')).toMatchObject(expected)
		expect(build.move('lint', 0)).toMatchObject(expected)
		expect(build.update('lint', { name: 'Lint again' })).toMatchObject(expected)
		expect(build.tasks.count).toBe(2)
	})

	it('refuses `add` to a pending phase of a vacuously completed workflow and keeps the tree restorable', () => {
		const workflow = createWorkflow(
			{ id: 'draft', name: 'Draft', phases: [{ id: 'build', name: 'Build', tasks: [] }] },
			{ lifecycle: LIFECYCLE },
		)
		const build = requireValue(workflow.phase('build'))
		workflow.complete()
		expect(build.add({ id: 'compile', name: 'Compile' })).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				message: 'Workflow "draft" is completed; its phase "build" takes no edit',
				context: { workflow: 'draft', phase: 'build', status: 'completed' },
			},
		})
		const snapshot = workflow.snapshot()
		expect(new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => 0 }).snapshot()).toEqual(
			snapshot,
		)
	})

	it('refuses every edit while terminal', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		phase.stop()
		expect(phase.add({ id: 'format', name: 'Format' })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { status: 'stopped' } },
		})
		const patched = captureError(() => phase.patch({ name: 'Late' }))
		expect(isWorkflowError(patched) && patched.code).toBe('MUTATION')
		expect(phase.tasks.count).toBe(2)
	})

	it('lists every fault of a refused task definition under `context.faults`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		const malformed: unknown = { id: '', name: 'Format', retries: -1 }
		const refused: unknown = Reflect.apply(phase.add, phase, [malformed])
		expect(refused).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				context: { faults: [expect.anything(), expect.anything()], duplicates: [] },
			},
		})
		expect(phase.add({ id: 'lint', name: 'Lint again' })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { id: 'lint' } },
		})
		expect(phase.tasks.count).toBe(2)
	})

	it('applies a `patch` while pending', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		phase.patch({ name: 'Build all', concurrency: 2, bail: false })
		expect([phase.name, phase.concurrency, phase.bail]).toStrictEqual(['Build all', 2, false])
		expect(phase.context.name).toBe('Build all')
	})

	it('gates `pause` and `resume` as plain booleans', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const phase = requireValue(workflow.phase('build'))
		const pauses = createRecorder<readonly []>()
		phase.emitter.on('pause', pauses.handler)
		phase.pause()
		phase.pause()
		expect(phase.paused).toBe(true)
		expect(pauses.count).toBe(1)
		phase.resume()
		expect(phase.paused).toBe(false)
		phase.pause()
		phase.stop()
		expect(phase.paused).toBe(false)
		phase.pause()
		expect(phase.paused).toBe(false)
	})

	it('hands each task its own options by id', () => {
		const errors = createRecorder<readonly [error: unknown]>()
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE,
			phases: { build: { tasks: { lint: { silence: 900 } }, error: errors.handler } },
		})
		const phase = requireValue(workflow.phase('build'))
		expect(phase.task('lint')?.silence).toBe(900)
		expect(phase.task('compile')?.silence).toBeUndefined()
	})

	it.for([
		['a recorded status its tasks do not derive', { status: 'running' }],
		['an override outside skipped and stopped', { override: 'completed', status: 'completed' }],
		['a concurrency of zero', { concurrency: 0 }],
		['tasks that are not a list', { tasks: {} }],
	] as const)('throws a `RESTORE` error for a snapshot with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const snapshot: PhaseSnapshot = phaseDefinitionToSnapshot(
			{ id: 'test', name: 'Test', tasks: [{ id: 'unit', name: 'Unit' }] },
			true,
		)
		const changed: unknown = { ...snapshot, ...change }
		const error = captureError(() =>
			Reflect.construct(Phase, [
				changed,
				{ workflow, escalate: () => undefined, lifecycle: LIFECYCLE, now: () => 0 },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it.for([
		['an unknown key', { stray: true }],
		['a missing clock', { now: undefined }],
		['a silence above the timeout bound', { silence: 2 ** 31 }],
		['task options that are not a record', { options: { tasks: [] } }],
	] as const)('throws a `SCHEDULE` error for a mount with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const error = captureError(() =>
			Reflect.construct(Phase, [
				phaseDefinitionToSnapshot({ id: 'test', name: 'Test', tasks: [] }, true),
				{ workflow, escalate: () => undefined, lifecycle: LIFECYCLE, now: () => 0, ...change },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})
})
