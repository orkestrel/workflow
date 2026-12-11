import type { WorkflowDefinition } from '@src/core'
import { createLifecycle, createWorkflow, isWorkflowError, TaskManager } from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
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
		const phase = requireValue(createWorkflow(RELEASE, { lifecycle: LIFECYCLE }).phase('build'))
		const [compile, lint] = phase.tasks.tasks()
		const tasks = new TaskManager()
		expect(tasks.count).toBe(0)
		expect(tasks.tasks()).toStrictEqual([])
		tasks.append(requireValue(compile))
		tasks.append(requireValue(lint))
		expect(tasks.tasks()).toStrictEqual([compile, lint])
		expect(tasks.task('lint')).toBe(lint)
		expect(tasks.task('ship')).toBeUndefined()
		const repeated = captureError(() => tasks.append(requireValue(compile)))
		expect(isWorkflowError(repeated) && repeated.code).toBe('MUTATION')
		expect(tasks.count).toBe(2)
	})

	it('inserts, moves, updates, and removes by position and id', () => {
		const phase = requireValue(createWorkflow(RELEASE, { lifecycle: LIFECYCLE }).phase('build'))
		const compile = requireValue(phase.task('compile'))
		const lint = requireValue(phase.task('lint'))
		const pack = requireValue(phase.task('pack'))
		const tasks = new TaskManager()
		tasks.append(compile)
		expect(tasks.add(pack).success).toBe(true)
		expect(tasks.add(lint, 0).success).toBe(true)
		expect(tasks.move('lint', 2).success).toBe(true)
		expect(tasks.update('pack', { name: 'Pack tarball' }).success).toBe(true)
		expect(tasks.tasks().map((task) => [task.id, task.name])).toStrictEqual([
			['compile', 'Compile'],
			['pack', 'Pack tarball'],
			['lint', 'Lint'],
		])
		expect(tasks.remove('compile')).toStrictEqual({ success: true, value: compile })
		expect(tasks.tasks()).toStrictEqual([pack, lint])
	})

	it('returns a `MUTATION` failure for an unknown id, an occupied id, or a malformed patch', () => {
		const phase = requireValue(createWorkflow(RELEASE, { lifecycle: LIFECYCLE }).phase('build'))
		const compile = requireValue(phase.task('compile'))
		const tasks = new TaskManager()
		tasks.append(compile)
		const malformed: unknown = { name: 7 }
		const patched: unknown = Reflect.apply(tasks.update, tasks, ['compile', malformed])
		for (const refused of [
			tasks.add(compile),
			tasks.remove('ship'),
			tasks.move('ship', 0),
			tasks.update('ship', { name: 'Ship' }),
			patched,
		]) {
			expect(refused).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		}
		expect(tasks.tasks()).toStrictEqual([compile])
		expect(compile.name).toBe('Compile')
	})
})
