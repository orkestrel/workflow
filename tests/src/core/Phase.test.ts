import type {
	LifecycleStatus,
	PhaseSnapshot,
	TaskInterface,
	TaskResult,
	WorkflowDefinition,
} from '@src/core'
import {
	createWorkflow,
	isPhaseSnapshot,
	isWorkflowError,
	Phase,
	phaseDefinitionToSnapshot,
	Workflow,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE } from '../../setup.js'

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

const SHIPPED: WorkflowDefinition = {
	...RELEASE,
	phases: [
		...RELEASE.phases,
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'publish', name: 'Publish' }] },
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

	it.for([
		['a recorded status its tasks do not derive', { status: 'running' }],
		['an override outside skipped and stopped', { override: 'completed', status: 'completed' }],
		['a concurrency of zero', { concurrency: 0 }],
		['tasks that are not a list', { tasks: {} }],
	] as const)('throws a `RESTORE` error for a snapshot with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const snapshot: PhaseSnapshot = phaseDefinitionToSnapshot(
			{ id: 'test', name: 'Test', tasks: [{ id: 'unit', name: 'Unit' }] },
			true,
		)
		const changed: unknown = { ...snapshot, ...change }
		const error = captureError(() =>
			Reflect.construct(Phase, [
				changed,
				{ workflow, escalate: () => undefined, lifecycle: LIFECYCLE_FIXTURE, now: () => 0 },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it('throws a `MUTATION` error naming the id for a snapshot whose two tasks share one id', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const snapshot = phaseDefinitionToSnapshot(
			{
				id: 'docs',
				name: 'Docs',
				tasks: [
					{ id: 'write', name: 'Write' },
					{ id: 'write', name: 'Write again' },
				],
			},
			false,
		)
		const error = captureError(
			() =>
				new Phase(snapshot, {
					workflow,
					escalate: () => undefined,
					lifecycle: LIFECYCLE_FIXTURE,
					now: () => 0,
				}),
		)
		expect(error).toMatchObject({ code: 'MUTATION', context: { id: 'write' } })
	})

	it.for([
		['an unknown key', { stray: true }],
		['a missing clock', { now: undefined }],
		['a silence above the timeout bound', { silence: MAX_TIMEOUT_MS + 1 }],
		['task options that are not a record', { options: { tasks: [] } }],
	] as const)('throws a `SCHEDULE` error for a mount with %s', ([, change]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const error = captureError(() =>
			Reflect.construct(Phase, [
				phaseDefinitionToSnapshot({ id: 'test', name: 'Test', tasks: [] }, true),
				{
					workflow,
					escalate: () => undefined,
					lifecycle: LIFECYCLE_FIXTURE,
					now: () => 0,
					...change,
				},
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it('reads the `description` field of its definition through the getter, the context, and the snapshot', () => {
		const workflow = createWorkflow(
			{
				id: 'release',
				name: 'Release',
				phases: [
					{ id: 'build', name: 'Build', description: 'Compile the sources', tasks: [] },
					{ id: 'ship', name: 'Ship', tasks: [] },
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const build = requireValue(workflow.phase('build'))
		const ship = requireValue(workflow.phase('ship'))
		expect([
			build.description,
			build.context.description,
			build.snapshot().description,
		]).toStrictEqual(['Compile the sources', 'Compile the sources', 'Compile the sources'])
		expect([ship.description, 'description' in ship.snapshot()]).toStrictEqual([undefined, false])
	})

	it('hands each task its own options by id', () => {
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			phases: { build: { tasks: { lint: { silence: 900 } } } },
		})
		const phase = requireValue(workflow.phase('build'))
		expect(phase.task('lint')?.silence).toBe(900)
		expect(phase.task('compile')?.silence).toBeUndefined()
	})

	it('routes a throw of its own listener to the `error` option and still derives the status', () => {
		const fault = new Error('listener failed')
		const errors = createRecorder<readonly [error: unknown, event: string]>()
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			phases: {
				build: {
					on: {
						start: () => {
							throw fault
						},
					},
					error: errors.handler,
				},
			},
		})
		workflow.phase('build')?.task('compile')?.start()
		expect(errors.calls.map(([error, event]) => [error === fault, event])).toStrictEqual([
			[true, 'start'],
		])
		expect([workflow.phase('build')?.status, workflow.status]).toStrictEqual(['running', 'running'])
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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		phase.tasks.tasks().forEach(settle)
		expect(phase.status).toBe(expected)
	})

	it('emits each phase event only on a status change', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const starts = createRecorder<readonly [id: string]>()
		const completes = createRecorder<readonly []>()
		phase.emitter.on('start', starts.handler)
		phase.emitter.on('complete', completes.handler)
		const compile = requireValue(phase.task('compile'))
		const lint = requireValue(phase.task('lint'))
		compile.start()
		lint.start()
		compile.complete(null)
		expect(starts.calls).toStrictEqual([['build']])
		expect(completes.count).toBe(0)
		lint.complete(null)
		expect(completes.count).toBe(1)
	})

	it('reads the status its tasks derive inside a task listener, before the phase emits its own event', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const compile = requireValue(phase.task('compile'))
		const lint = requireValue(phase.task('lint'))
		const log =
			createRecorder<readonly [event: string, phase: LifecycleStatus, workflow: LifecycleStatus]>()
		compile.emitter.on('start', () => log.handler('task start', phase.status, workflow.status))
		phase.emitter.on('start', () => log.handler('phase start', phase.status, workflow.status))
		lint.emitter.on('complete', () => log.handler('task complete', phase.status, workflow.status))
		phase.emitter.on('complete', () => log.handler('phase complete', phase.status, workflow.status))
		compile.start()
		lint.start()
		compile.complete(null)
		lint.complete(null)
		expect(log.calls).toStrictEqual([
			['task start', 'running', 'running'],
			['phase start', 'running', 'running'],
			['task complete', 'completed', 'completed'],
			['phase complete', 'completed', 'completed'],
		])
	})

	it('derives its status over the tasks each edit leaves, through every later transition', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		expect(phase.add({ id: 'docs', name: 'Docs' }).success).toBe(true)
		expect(phase.move('docs', 0).success).toBe(true)
		expect(phase.update('docs', { name: 'Docs again' }).success).toBe(true)
		expect(phase.remove('lint').success).toBe(true)
		phase.patch({ bail: false })
		expect([phase.status, workflow.status]).toStrictEqual(['pending', 'pending'])
		const compile = requireValue(phase.task('compile'))
		compile.start()
		expect(phase.add({ id: 'notes', name: 'Notes' }).success).toBe(true)
		compile.complete(null)
		expect([phase.status, workflow.status]).toStrictEqual(['running', 'running'])
		for (const task of ['docs', 'notes'].map((id) => requireValue(phase.task(id)))) {
			task.start()
			task.fail({ origin: 'handler', message: 'broken' })
		}
		expect([phase.status, workflow.status]).toStrictEqual(['failed', 'completed'])
	})

	it('emits the `fail` event with the failed result after its tasks settle under a `bail` policy of `false`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, bail: false })
		const phase = requireValue(workflow.phase('build'))
		const fails = createRecorder<readonly [result: TaskResult]>()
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

	it.for([
		['skip', 'skipped'],
		['stop', 'stopped'],
	] as const)(
		'forces the `%s` override while not terminal, emits it once, and keeps a terminal status',
		([event, status]) => {
			const workflow = createWorkflow(SHIPPED, { lifecycle: LIFECYCLE_FIXTURE })
			const build = requireValue(workflow.phase('build'))
			const ship = requireValue(workflow.phase('ship'))
			const forced = createRecorder<readonly []>()
			const kept = createRecorder<readonly []>()
			build.emitter.on(event, forced.handler)
			ship.emitter.on(event, kept.handler)
			build.task('compile')?.start()
			build[event]()
			expect(build.status).toBe(status)
			expect(build.task('compile')?.status).toBe('running')
			build.skip()
			build.stop()
			expect(build.status).toBe(status)
			expect(forced.calls).toStrictEqual([[]])
			ship.task('publish')?.start()
			ship.task('publish')?.complete(null)
			ship[event]()
			expect(ship.status).toBe('completed')
			expect(kept.count).toBe(0)
		},
	)

	it('gates the `pause` and `resume` methods as plain booleans and emits each event only on a change', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const pauses = createRecorder<readonly []>()
		const resumes = createRecorder<readonly []>()
		phase.emitter.on('pause', pauses.handler)
		phase.emitter.on('resume', resumes.handler)
		phase.resume()
		expect([phase.paused, resumes.count]).toStrictEqual([false, 0])
		phase.pause()
		phase.pause()
		expect([phase.paused, pauses.count]).toStrictEqual([true, 1])
		phase.resume()
		phase.resume()
		expect([phase.paused, resumes.count]).toStrictEqual([false, 1])
		phase.pause()
		phase.stop()
		expect(phase.paused).toBe(false)
		phase.pause()
		expect([phase.paused, pauses.count]).toStrictEqual([false, 2])
	})

	it('edits any position while pending and emits each edit with the task and its final index', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const compile = requireValue(phase.task('compile'))
		const adds = createRecorder<readonly [task: TaskInterface, index: number]>()
		const moves = createRecorder<readonly [task: TaskInterface, index: number]>()
		const updates = createRecorder<readonly [task: TaskInterface]>()
		const removes = createRecorder<readonly [task: TaskInterface]>()
		phase.emitter.on('add', adds.handler)
		phase.emitter.on('move', moves.handler)
		phase.emitter.on('update', updates.handler)
		phase.emitter.on('remove', removes.handler)
		expect(phase.add({ id: 'format', name: 'Format' }, 0).success).toBe(true)
		expect(phase.tasks.tasks().map((task) => task.id)).toStrictEqual(['format', 'compile', 'lint'])
		const format = requireValue(phase.task('format'))
		expect(phase.move('format', 2).success).toBe(true)
		expect(phase.tasks.tasks().map((task) => task.id)).toStrictEqual(['compile', 'lint', 'format'])
		expect(phase.update('format', { name: 'Format sources' }).success).toBe(true)
		expect(phase.remove('compile').success).toBe(true)
		expect(phase.tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['lint', 'Lint'],
			['format', 'Format sources'],
		])
		expect(adds.calls.map(([task, index]) => [task === format, index])).toStrictEqual([[true, 0]])
		expect(moves.calls.map(([task, index]) => [task === format, index])).toStrictEqual([[true, 2]])
		expect(updates.calls.map(([task]) => task === format)).toStrictEqual([true])
		expect(removes.calls.map(([task]) => task === compile)).toStrictEqual([true])
	})

	it('accepts only an appending `add` call while running and emits only the accepted edits', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const adds = createRecorder<readonly [task: TaskInterface, index: number]>()
		const refusals = createRecorder<readonly [event: string]>()
		phase.emitter.on('add', adds.handler)
		phase.emitter.on('remove', () => refusals.handler('remove'))
		phase.emitter.on('move', () => refusals.handler('move'))
		phase.emitter.on('update', () => refusals.handler('update'))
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
		expect(adds.calls.map(([task, index]) => [task.id, index])).toStrictEqual([
			['format', 2],
			['pack', 3],
		])
		expect(refusals.count).toBe(0)
		const snapshot = workflow.snapshot()
		expect(
			new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }).snapshot(),
		).toEqual(snapshot)
	})

	it('refuses an `add` call to a pending phase before the pending suffix and keeps the tree restorable', () => {
		const workflow = createWorkflow(
			{ ...RELEASE, phases: [{ id: 'docs', name: 'Docs', tasks: [] }, ...RELEASE.phases] },
			{ lifecycle: LIFECYCLE_FIXTURE },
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
		expect(docs.tasks.tasks().map((task) => task.id)).toStrictEqual([])
		const snapshot = workflow.snapshot()
		expect(
			new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }).snapshot(),
		).toEqual(snapshot)
	})

	it('refuses every task edit and `patch` call on a pending phase that a forced later phase fixed in place', () => {
		const workflow = createWorkflow(SHIPPED, { lifecycle: LIFECYCLE_FIXTURE })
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
		expect(
			new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }).snapshot(),
		).toEqual(snapshot)
	})

	it('accepts every task edit and `patch` call on a pending phase inside the pending suffix and keeps the tree restorable', () => {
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
			{ lifecycle: LIFECYCLE_FIXTURE },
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
		expect(
			new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }).snapshot(),
		).toEqual(snapshot)
	})

	it('accepts every task edit on a pending phase that its workflow no longer holds', () => {
		const workflow = createWorkflow(SHIPPED, { lifecycle: LIFECYCLE_FIXTURE })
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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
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
		expect(build.tasks.tasks().map((task) => task.id)).toStrictEqual(['compile', 'lint'])
	})

	it('refuses an `add` call to a pending phase of a vacuously completed workflow and keeps the tree restorable', () => {
		const workflow = createWorkflow(
			{ id: 'draft', name: 'Draft', phases: [{ id: 'build', name: 'Build', tasks: [] }] },
			{ lifecycle: LIFECYCLE_FIXTURE },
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
		expect(
			new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }).snapshot(),
		).toEqual(snapshot)
	})

	it('refuses every edit while terminal', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		phase.stop()
		expect(phase.add({ id: 'format', name: 'Format' })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { status: 'stopped' } },
		})
		const patched = captureError(() => phase.patch({ name: 'Late' }))
		expect(isWorkflowError(patched) && patched.code).toBe('MUTATION')
		expect(phase.tasks.tasks().map((task) => task.id)).toStrictEqual(['compile', 'lint'])
	})

	it('lists the path of each fault in a refused task definition under the `context.faults` field', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		const malformed: unknown = { id: '', name: 'Format', retries: -1 }
		const refused: unknown = Reflect.apply(phase.add, phase, [malformed])
		expect(refused).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				context: {
					faults: [
						{ reason: 'constraint', path: ['id'] },
						{ reason: 'constraint', path: ['retries'] },
					],
					duplicates: [],
				},
			},
		})
		expect(phase.add({ id: 'lint', name: 'Lint again' })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { id: 'lint' } },
		})
		expect(phase.tasks.tasks().map((task) => task.id)).toStrictEqual(['compile', 'lint'])
	})

	it('applies each field of a `patch` call while pending and keeps the fields a patch omits', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		expect(phase.bail).toBe(false)
		phase.patch({ name: 'Build all', concurrency: 2, bail: true })
		expect([phase.name, phase.concurrency, phase.bail]).toStrictEqual(['Build all', 2, true])
		expect(phase.context.name).toBe('Build all')
		phase.patch({ description: 'Compile the sources' })
		expect([phase.name, phase.description, phase.concurrency, phase.bail]).toStrictEqual([
			'Build all',
			'Compile the sources',
			2,
			true,
		])
	})

	it('keeps its override through a snapshot', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const phase = requireValue(workflow.phase('build'))
		phase.skip()
		const snapshot = phase.snapshot()
		expect(snapshot).toMatchObject({ status: 'skipped', override: 'skipped' })
		expect(isPhaseSnapshot(snapshot)).toBe(true)
		const restored = new Phase(snapshot, {
			workflow,
			escalate: () => undefined,
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		expect(restored.status).toBe('skipped')
		expect(restored.snapshot()).toEqual(snapshot)
	})

	it('restores a stopped phase that carries the `concurrency` and `description` fields and a started task into an equal snapshot', () => {
		const workflow = createWorkflow(
			{
				id: 'release',
				name: 'Release',
				phases: [
					{
						id: 'build',
						name: 'Build',
						description: 'Compile the sources',
						concurrency: 2,
						tasks: [
							{ id: 'compile', name: 'Compile' },
							{ id: 'lint', name: 'Lint' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE, now: () => 300 },
		)
		const phase = requireValue(workflow.phase('build'))
		phase.task('compile')?.start()
		phase.stop()
		const snapshot = phase.snapshot()
		expect(snapshot).toMatchObject({
			status: 'stopped',
			override: 'stopped',
			description: 'Compile the sources',
			concurrency: 2,
		})
		expect(snapshot.tasks.map((task) => [task.id, task.status])).toStrictEqual([
			['compile', 'running'],
			['lint', 'pending'],
		])
		const restored = new Phase(snapshot, {
			workflow,
			escalate: () => undefined,
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		expect([restored.status, restored.concurrency, restored.description]).toStrictEqual([
			'stopped',
			2,
			'Compile the sources',
		])
		expect(restored.snapshot()).toEqual(snapshot)
	})
})
