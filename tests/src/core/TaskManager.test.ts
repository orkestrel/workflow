import type { TaskInterface, WorkflowDefinition } from '@src/core'
import { createWorkflow, isWorkflowError, TaskManager } from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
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
				{ id: 'pack', name: 'Pack' },
			],
		},
	],
}

describe('TaskManager', () => {
	it('exposes exactly the members of the `TaskManagerInterface` interface', () => {
		expect(Object.getOwnPropertyNames(TaskManager.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'count',
				'append',
				'add',
				'remove',
				'move',
				'update',
				'task',
				'tasks',
			].toSorted(),
		)
	})

	it('appends tasks in order, looks each one up by id, and refuses a repeated id', () => {
		const phase = requireValue(
			createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE }).phase('build'),
		)
		const compile = requireValue(phase.task('compile'))
		const lint = requireValue(phase.task('lint'))
		const tasks = new TaskManager()
		expect(tasks.count).toBe(0)
		expect(tasks.tasks().map((task) => task.id)).toStrictEqual([])
		tasks.append(compile)
		tasks.append(lint)
		expect(tasks.tasks().map((task) => task.id)).toStrictEqual(['compile', 'lint'])
		expect(tasks.task('compile')).toBe(compile)
		expect(tasks.task('lint')).toBe(lint)
		expect(tasks.task('ship')).toBeUndefined()
		const repeated = captureError(() => tasks.append(compile))
		expect(isWorkflowError(repeated) && repeated.code).toBe('MUTATION')
		expect(tasks.tasks().map((task) => task.id)).toStrictEqual(['compile', 'lint'])
	})

	it('inserts, moves, updates, and removes by position and id', () => {
		const phase = requireValue(
			createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE }).phase('build'),
		)
		const compile = requireValue(phase.task('compile'))
		const lint = requireValue(phase.task('lint'))
		const pack = requireValue(phase.task('pack'))
		const tasks = new TaskManager()
		tasks.append(compile)
		expect(tasks.add(pack).success).toBe(true)
		expect(tasks.add(lint, 0).success).toBe(true)
		expect(tasks.tasks().map((task) => task.id)).toStrictEqual(['lint', 'compile', 'pack'])
		expect(tasks.move('lint', 2).success).toBe(true)
		expect(tasks.update('pack', { name: 'Pack tarball' }).success).toBe(true)
		expect(tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['compile', 'Compile'],
			['pack', 'Pack tarball'],
			['lint', 'Lint'],
		])
		const removed = tasks.remove('compile')
		if (!removed.success) throw removed.error
		expect(removed.value).toBe(compile)
		expect(tasks.tasks().map((task) => task.id)).toStrictEqual(['pack', 'lint'])
	})

	it.for<readonly [string, (tasks: TaskManager, compile: TaskInterface) => unknown]>([
		['an occupied id', (tasks, compile) => tasks.add(compile)],
		['an unknown id on the `remove` method', (tasks) => tasks.remove('ship')],
		['an unknown id on the `move` method', (tasks) => tasks.move('ship', 0)],
		['an unknown id on the `update` method', (tasks) => tasks.update('ship', { name: 'Ship' })],
		[
			'a malformed `name` patch',
			(tasks) => Reflect.apply(tasks.update, tasks, ['compile', { name: 7 }]),
		],
		[
			'a phase-level `concurrency` patch',
			(tasks) => Reflect.apply(tasks.update, tasks, ['compile', { concurrency: 2 }]),
		],
	])('returns a `MUTATION` failure for %s and keeps the entry unchanged', ([, refuse]) => {
		const phase = requireValue(
			createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE }).phase('build'),
		)
		const compile = requireValue(phase.task('compile'))
		const tasks = new TaskManager()
		tasks.append(compile)
		expect(refuse(tasks, compile)).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		expect(tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['compile', 'Compile'],
		])
		expect(tasks.task('compile')).toBe(compile)
	})
})
