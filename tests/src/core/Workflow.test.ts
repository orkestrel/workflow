import type {
	LifecycleStatus,
	PhaseInterface,
	TaskInterface,
	TaskResult,
	WorkflowDefinition,
	WorkflowSnapshot,
} from '@src/core'
import {
	createWorkflow,
	definitionToSnapshot,
	isWorkflowError,
	isWorkflowSnapshot,
	Workflow,
} from '@src/core'
import { captureError, createRecorder, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE, TestClock } from '../../setup.js'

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
			Reflect.construct(Workflow, [changed, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }]),
		)
		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it('names the workflow and the vacuous `completed` override in a refused snapshot over a tree that holds a task', () => {
		const snapshot: WorkflowSnapshot = definitionToSnapshot(RELEASE, 0)
		const error = captureError(
			() =>
				new Workflow(
					{ ...snapshot, status: 'completed', override: 'completed' },
					{ lifecycle: LIFECYCLE_FIXTURE, now: () => 0 },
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
		const source = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		source.phase('test')?.task('unit')?.start()
		const snapshot = source.snapshot()
		const error = captureError(
			() => new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }),
		)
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
				{ lifecycle: LIFECYCLE_FIXTURE, now: () => 0, ...change },
			]),
		)
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it('reads the `description` field of its definition through the getter, the context, and the snapshot', () => {
		const described = createWorkflow(
			{ ...RELEASE, description: 'Ship the package' },
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const plain = createWorkflow(EMPTY, { lifecycle: LIFECYCLE_FIXTURE })
		expect([
			described.description,
			described.context.description,
			described.snapshot().description,
		]).toStrictEqual(['Ship the package', 'Ship the package', 'Ship the package'])
		expect([plain.description, 'description' in plain.snapshot()]).toStrictEqual([undefined, false])
	})

	it('keeps the `bail` field a phase declares and gives the definition `bail` field to every other phase when no `bail` option is passed', () => {
		const workflow = createWorkflow(
			{
				...RELEASE,
				bail: true,
				phases: [
					{ id: 'build', name: 'Build', bail: false, tasks: [] },
					...RELEASE.phases.slice(1),
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		expect(workflow.bail).toBe(true)
		expect(workflow.phases.phases().map((phase) => phase.bail)).toStrictEqual([false, true, true])
	})

	it('routes a listener throw to the `error` handler', () => {
		const fault = new Error('listener failed')
		const errors = createRecorder<readonly [error: unknown]>()
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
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

	it.for<readonly [string, boolean, (task: TaskInterface) => void, readonly string[]]>([
		[
			'complete',
			false,
			(task) => task.complete(null),
			['task start', 'phase start', 'workflow start', 'task complete', 'phase complete'],
		],
		[
			'fail',
			true,
			(task) => task.fail({ origin: 'handler', message: 'exit 1' }),
			['task start', 'phase start', 'workflow start', 'task fail', 'phase fail', 'workflow fail'],
		],
	])(
		'cascades the `start` event and the `%s` event from the task through the phase to the workflow, in that order',
		([, bail, settle, expected]) => {
			const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, bail })
			const build = requireValue(workflow.phase('build'))
			const compile = requireValue(build.task('compile'))
			const log = createRecorder<readonly [event: string]>()
			for (const event of ['start', 'complete', 'fail'] as const) {
				compile.emitter.on(event, () => log.handler(`task ${event}`))
				build.emitter.on(event, () => log.handler(`phase ${event}`))
				workflow.emitter.on(event, () => log.handler(`workflow ${event}`))
			}
			compile.start()
			settle(compile)
			expect(log.calls.flat()).toStrictEqual(expected)
		},
	)

	it.for([
		['skip', 'skipped'],
		['stop', 'stopped'],
	] as const)(
		'cascades the `%s` event of every task to its phase and then to the workflow',
		([event, status]) => {
			const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
			const log = createRecorder<readonly [event: string]>()
			workflow.emitter.on('start', () => log.handler('release start'))
			workflow.emitter.on(event, () => log.handler(`release ${event}`))
			for (const phase of workflow.phases.phases()) {
				phase.emitter.on(event, () => log.handler(`${phase.id} ${event}`))
				for (const task of phase.tasks.tasks()) {
					task.emitter.on(event, () => log.handler(`${task.id} ${event}`))
				}
			}
			for (const phase of workflow.phases.phases()) {
				for (const task of phase.tasks.tasks()) task[event]()
			}
			expect(log.calls.flat()).toStrictEqual([
				`compile ${event}`,
				`build ${event}`,
				'release start',
				`unit ${event}`,
				`test ${event}`,
				`publish ${event}`,
				`ship ${event}`,
				`release ${event}`,
			])
			expect(workflow.status).toBe(status)
		},
	)

	it('derives the `failed` status under a `bail` policy of `true` and reports the failed result', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, bail: true })
		const fails = createRecorder<readonly [result: TaskResult]>()
		workflow.emitter.on('fail', fails.handler)
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.fail({ origin: 'handler', message: 'exit 1' })
		expect(workflow.status).toBe('failed')
		expect(fails.calls).toStrictEqual([[compile.result]])
		expect(workflow.results()).toStrictEqual([compile.result])
	})

	it('derives the `completed` status past a failed phase under a `bail` policy of `false`', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, bail: false })
		const completes = createRecorder<readonly []>()
		workflow.emitter.on('complete', completes.handler)
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.fail({ origin: 'handler', message: 'exit 1' })
		for (const task of [
			workflow.phase('test')?.task('unit'),
			workflow.phase('ship')?.task('publish'),
		].map((each) => requireValue(each))) {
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

	it('carries the failed result of the phase that failed under its `bail` policy on the `fail` event', () => {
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
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const fails = createRecorder<readonly [result: TaskResult]>()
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

	it('stamps the `created` field and each status change on the `updated` field from the clock without moving it backward', () => {
		const clock = new TestClock(1_000)
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		expect(workflow.snapshot()).toMatchObject({ created: 1_000, updated: 1_000 })
		clock.set(500)
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.snapshot().updated).toBe(1_000)
		clock.set(3_000)
		workflow.phase('build')?.task('compile')?.complete(null)
		expect(workflow.status).toBe('running')
		expect(workflow.snapshot().updated).toBe(1_000)
		clock.set(4_000)
		workflow.stop()
		expect(workflow.snapshot()).toMatchObject({ created: 1_000, updated: 4_000 })
	})

	it.for([
		['skip', 'skipped'],
		['stop', 'stopped'],
	] as const)(
		'forces the `%s` override while not terminal, emits it once, and keeps it through every later force',
		([event, status]) => {
			const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
			const log = createRecorder<readonly [event: string]>()
			workflow.emitter.on('skip', () => log.handler('skip'))
			workflow.emitter.on('stop', () => log.handler('stop'))
			workflow.emitter.on('complete', () => log.handler('complete'))
			workflow[event]()
			workflow.skip()
			workflow.stop()
			workflow.complete()
			expect(workflow.status).toBe(status)
			expect(log.calls.flat()).toStrictEqual([event])
			expect(workflow.phase('build')?.status).toBe('pending')
		},
	)

	it('forces the `completed` status only for a pending tree that holds no task', () => {
		const empty = createWorkflow(
			{ ...EMPTY, phases: [{ id: 'build', name: 'Build', tasks: [] }] },
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const completes = createRecorder<readonly []>()
		empty.emitter.on('complete', completes.handler)
		empty.complete()
		empty.complete()
		expect(empty.status).toBe('completed')
		expect(completes.count).toBe(1)
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.complete()
		expect(workflow.status).toBe('pending')
	})

	it('keeps the `stopped` status of a task-free tree on a `complete` call and emits no `complete` event', () => {
		const empty = createWorkflow(
			{ ...EMPTY, phases: [{ id: 'build', name: 'Build', tasks: [] }] },
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const completes = createRecorder<readonly []>()
		empty.emitter.on('complete', completes.handler)
		empty.stop()
		empty.complete()
		expect(empty.status).toBe('stopped')
		expect(completes.count).toBe(0)
	})

	it('restores a vacuously completed task-free tree into the `completed` status', () => {
		const empty = createWorkflow(
			{ ...EMPTY, phases: [{ id: 'build', name: 'Build', tasks: [] }] },
			{ lifecycle: LIFECYCLE_FIXTURE, now: () => 500 },
		)
		empty.complete()
		const snapshot = empty.snapshot()
		expect(isWorkflowSnapshot(snapshot)).toBe(true)
		expect(snapshot).toMatchObject({ status: 'completed', override: 'completed', updated: 500 })
		const restored = new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		expect(restored.status).toBe('completed')
		expect(restored.snapshot()).toEqual(snapshot)
	})

	it('keeps its override and pause gate through a snapshot', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.pause()
		workflow.phase('build')?.task('compile')?.start()
		workflow.phase('build')?.skip()
		const paused = workflow.snapshot()
		expect(isWorkflowSnapshot(paused)).toBe(true)
		expect(paused.paused).toBe(true)
		const resumed = new Workflow(paused, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		expect(resumed.paused).toBe(true)
		expect(resumed.snapshot()).toEqual(paused)
		resumed.skip()
		const skipped = resumed.snapshot()
		expect(skipped).toMatchObject({ status: 'skipped', override: 'skipped', paused: false })
		const restored = new Workflow(skipped, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		expect(restored.status).toBe('skipped')
		expect(restored.snapshot()).toEqual(skipped)
	})

	it('gates the `pause` and `resume` methods as plain booleans', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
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

	it('marks the tree destroyed, stops every open node, emits the `destroy` event, then tears down each emitter', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const build = requireValue(workflow.phase('build'))
		const compile = requireValue(build.task('compile'))
		compile.start()
		const log = createRecorder<readonly [event: string]>()
		workflow.emitter.on('stop', () => log.handler(`workflow stop destroyed ${workflow.destroyed}`))
		build.emitter.on('stop', () => log.handler('phase stop'))
		compile.emitter.on('stop', () => log.handler('task stop'))
		workflow.emitter.on('destroy', () =>
			log.handler(
				`destroy ${[workflow.emitter, build.emitter, compile.emitter].some((emitter) => emitter.destroyed)}`,
			),
		)
		expect(workflow.destroyed).toBe(false)
		workflow.destroy()
		workflow.destroy()
		expect(log.calls.flat()).toStrictEqual([
			'workflow stop destroyed true',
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

	it('emits the `destroy` event once when a `destroy` listener destroys the workflow again', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const destroys = createRecorder<readonly []>()
		workflow.emitter.on('destroy', destroys.handler)
		workflow.emitter.on('destroy', () => workflow.destroy())
		workflow.destroy()
		expect(destroys.count).toBe(1)
		expect(workflow.destroyed).toBe(true)
	})

	it('keeps each terminal node unchanged on a `destroy` call', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, bail: false })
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

	it('edits only positions inside the pending suffix and emits each accepted edit with the phase and its final index', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const ship = requireValue(workflow.phase('ship'))
		const test = requireValue(workflow.phase('test'))
		const adds = createRecorder<readonly [phase: PhaseInterface, index: number]>()
		const moves = createRecorder<readonly [phase: PhaseInterface, index: number]>()
		const updates = createRecorder<readonly [phase: PhaseInterface]>()
		const removes = createRecorder<readonly [phase: PhaseInterface]>()
		workflow.emitter.on('add', adds.handler)
		workflow.emitter.on('move', moves.handler)
		workflow.emitter.on('update', updates.handler)
		workflow.emitter.on('remove', removes.handler)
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
		expect(workflow.phases.phases().map((phase) => phase.id)).toStrictEqual([
			'build',
			'docs',
			'test',
			'ship',
		])
		const docs = requireValue(workflow.phase('docs'))
		expect(workflow.move('ship', 1).success).toBe(true)
		expect(workflow.update('test', { name: 'Test all' }).success).toBe(true)
		expect(workflow.remove('docs').success).toBe(true)
		expect(workflow.phases.phases().map((phase) => [phase.id, phase.name])).toStrictEqual([
			['build', 'Build'],
			['ship', 'Ship'],
			['test', 'Test all'],
		])
		expect(adds.calls.map(([phase, index]) => [phase === docs, index])).toStrictEqual([[true, 1]])
		expect(moves.calls.map(([phase, index]) => [phase === ship, index])).toStrictEqual([[true, 1]])
		expect(updates.calls.map(([phase]) => phase === test)).toStrictEqual([true])
		expect(removes.calls.map(([phase]) => phase === docs)).toStrictEqual([true])
		const snapshot = workflow.snapshot()
		expect(
			new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 }).snapshot(),
		).toEqual(snapshot)
	})

	it('refuses a `remove`, `update`, or `move` call on a pending phase before the pending suffix', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.phase('ship')?.skip()
		expect(workflow.status).toBe('running')
		expect(workflow.phase('test')?.status).toBe('pending')
		expect(workflow.remove('test')).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				context: { workflow: 'release', operation: 'remove', boundary: 3, positions: [1] },
			},
		})
		expect(workflow.update('test', { name: 'Late' })).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				context: { workflow: 'release', operation: 'update', boundary: 3, positions: [1] },
			},
		})
		expect(workflow.move('test', 0)).toMatchObject({
			success: false,
			error: {
				code: 'MUTATION',
				context: { workflow: 'release', operation: 'move', boundary: 3, positions: [1, 0] },
			},
		})
		expect(workflow.phases.phases().map((phase) => [phase.id, phase.name])).toStrictEqual([
			['build', 'Build'],
			['test', 'Test'],
			['ship', 'Ship'],
		])
	})

	it('derives the `completed` status, stamps the `updated` field, and emits the `remove` event then the `complete` event when a `remove` call drops the last open phase', () => {
		const clock = new TestClock(1_000)
		const workflow = createWorkflow(RELEASE, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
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
		clock.set(2_000)
		expect(workflow.remove('ship').success).toBe(true)
		expect(log.calls.flat()).toStrictEqual(['remove', 'complete'])
		const snapshot = workflow.snapshot()
		expect(snapshot).toMatchObject({ status: 'completed', updated: 2_000 })
		const restored = new Workflow(snapshot, { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		expect(restored.snapshot()).toEqual(snapshot)
	})

	it('derives each restored phase from its tasks inside a task listener after a restore', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		requireValue(workflow.phase('build')?.task('compile')).start()
		const restored = new Workflow(workflow.snapshot(), {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const build = requireValue(restored.phase('build'))
		const compile = requireValue(build.task('compile'))
		const log = createRecorder<readonly [phase: LifecycleStatus, workflow: LifecycleStatus]>()
		compile.emitter.on('complete', () => log.handler(build.status, restored.status))
		build.emitter.on('complete', () => log.handler(build.status, restored.status))
		compile.complete(null)
		expect(log.calls).toStrictEqual([
			['completed', 'running'],
			['completed', 'running'],
		])
		expect([build.status, restored.status]).toStrictEqual(['completed', 'running'])
	})

	it.for([2, 8])(
		'derives one phase and then the workflow per task transition in a tree of %s phases',
		(count) => {
			const derives = createRecorder<readonly [level: string]>()
			const workflow = createWorkflow(
				{
					id: 'tall',
					name: 'Tall',
					phases: Array.from({ length: count }, (_, index) => ({
						id: `p${index}`,
						name: `P${index}`,
						tasks: [{ id: `t${index}`, name: `T${index}` }],
					})),
				},
				{
					lifecycle: {
						definitions: LIFECYCLE_FIXTURE.definitions,
						transition: (subject) => LIFECYCLE_FIXTURE.transition(subject),
						derive: (presence) => {
							derives.handler(presence.level)
							return LIFECYCLE_FIXTURE.derive(presence)
						},
						admit: (subject) => LIFECYCLE_FIXTURE.admit(subject),
						settle: (subject) => LIFECYCLE_FIXTURE.settle(subject),
					},
				},
			)
			const tasks = workflow.phases.phases().flatMap((phase) => phase.tasks.tasks())
			const readings = tasks
				.flatMap((task) => [() => task.start(), () => task.complete(null)])
				.map((move) => {
					derives.clear()
					move()
					return derives.calls.flat()
				})
			expect(workflow.status).toBe('completed')
			expect(readings).toStrictEqual(Array.from({ length: 2 * count }, () => ['phase', 'workflow']))
		},
	)

	it('names the workflow, the edit, and each position outside the pending suffix in a refusal', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.phase('ship')?.skip()
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }, 1)).toMatchObject({
			success: false,
			error: { context: { boundary: 3, positions: [1] } },
		})
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }).success).toBe(true)
	})

	it('refuses every edit while terminal', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.stop()
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { workflow: 'release', status: 'stopped' } },
		})
		expect(workflow.remove('ship')).toMatchObject({ success: false })
		expect(workflow.phases.phases().map((phase) => phase.id)).toStrictEqual([
			'build',
			'test',
			'ship',
		])
	})

	it('lists the path of each fault and each repeated id of a refused phase definition and emits only the accepted `add` call', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const adds = createRecorder<readonly [phase: PhaseInterface, index: number]>()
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
			error: {
				context: {
					faults: [
						{ reason: 'constraint', path: ['name'] },
						{ reason: 'extra', path: ['stray'] },
					],
					duplicates: [],
				},
			},
		})
		expect(workflow.add({ id: 'ship', name: 'Ship again', tasks: [] })).toMatchObject({
			success: false,
			error: { code: 'MUTATION', context: { id: 'ship' } },
		})
		expect(adds.count).toBe(0)
		expect(workflow.add({ id: 'docs', name: 'Docs', tasks: [] }).success).toBe(true)
		expect(adds.calls.map(([phase, index]) => [phase.id, index])).toStrictEqual([['docs', 3]])
		expect(workflow.phases.phases().map((phase) => phase.id)).toStrictEqual([
			'build',
			'test',
			'ship',
			'docs',
		])
	})
})
