import { buildPhaseTasks, buildSingleTaskWorkflow } from '../../../setup.js'
import { createWorkflow, isWorkflowError } from '@src/core'
import { describe, expect, it } from 'vitest'
import { captureError } from '@orkestrel/test'

// The lean task child manager: a positional accessor + count, order preserved
// across an interior skip. Exercised through a live tree (the manager is populated by the
// factory build) — real data, no mocks.

/** A live phase whose `tasks` manager holds `t0, t1, t2`. */

describe('TaskManager — accessors', () => {
	it('counts appended tasks', () => {
		expect(buildPhaseTasks().tasks.count).toBe(3)
	})

	it('looks up a task by id and returns undefined for an unknown id', () => {
		const tasks = buildPhaseTasks().tasks
		expect(tasks.task('t1')?.id).toBe('t1')
		expect(tasks.task('missing')).toBeUndefined()
	})

	it('lists tasks in append order', () => {
		expect(
			buildPhaseTasks()
				.tasks.tasks()
				.map((task) => task.id),
		).toEqual(['t0', 't1', 't2'])
	})
})

describe('TaskManager — positional order survives an interior skip', () => {
	it('preserves slot order for a skipped interior task', () => {
		const phase = buildPhaseTasks()
		// Skip the MIDDLE task — a status change, not a removal, so order is unchanged.
		phase.task('t1')?.skip()
		expect(phase.tasks.tasks().map((task) => task.id)).toEqual(['t0', 't1', 't2'])
		expect(phase.task('t1')?.status).toBe('skipped')
		expect(phase.tasks.count).toBe(3)
	})
})

describe('TaskManager — add/remove/move/update Result matrix, through Phase', () => {
	it('adds and returns the minted task appended at the end by default', () => {
		const phase = buildPhaseTasks()
		const result = phase.add({ id: 't3', name: 'T3', behavior: 'f' })
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected add to succeed')
		expect(result.value.id).toBe('t3')
		expect(phase.tasks.tasks().map((task) => task.id)).toEqual(['t0', 't1', 't2', 't3'])
	})

	it('inserts at an explicit index and shifts the suffix', () => {
		const phase = buildPhaseTasks()
		const result = phase.add({ id: 't-mid', name: 'Mid', behavior: 'f' }, 1)
		expect(result.success).toBe(true)
		expect(phase.tasks.tasks().map((task) => task.id)).toEqual(['t0', 't-mid', 't1', 't2'])
	})

	it('fails MUTATION on add with a duplicate id without mutating the manager', () => {
		const phase = buildPhaseTasks()
		const result = phase.add({ id: 't1', name: 'Dup', behavior: 'f' })
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
		expect(phase.tasks.count).toBe(3)
	})

	it('fails MUTATION on add with an out-of-bounds index', () => {
		const phase = buildPhaseTasks()
		for (const index of [-1, 4]) {
			const result = phase.add({ id: 't-oob', name: 'OOB', behavior: 'f' }, index)
			expect(result.success).toBe(false)
			if (result.success) throw new Error('expected add to fail')
			expect(result.error.code).toBe('MUTATION')
		}
		expect(phase.tasks.count).toBe(3)
	})

	it('removes and returns a pending task', () => {
		const phase = buildPhaseTasks()
		const result = phase.remove('t1')
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected remove to succeed')
		expect(result.value.id).toBe('t1')
		expect(phase.tasks.tasks().map((task) => task.id)).toEqual(['t0', 't2'])
		expect(phase.tasks.count).toBe(2)
	})

	it('fails MUTATION on remove with a missing id', () => {
		const phase = buildPhaseTasks()
		const result = phase.remove('missing')
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected remove to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('fails MUTATION on remove for a non-pending running task', () => {
		const phase = buildPhaseTasks()
		phase.task('t0')?.start()
		const result = phase.remove('t0')
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected remove to fail')
		expect(result.error.code).toBe('MUTATION')
		expect(phase.tasks.count).toBe(3)
	})

	it('repositions a pending task', () => {
		const phase = buildPhaseTasks()
		const result = phase.move('t0', 2)
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected move to succeed')
		expect(result.value.id).toBe('t0')
		expect(phase.tasks.tasks().map((task) => task.id)).toEqual(['t1', 't2', 't0'])
	})

	it('fails MUTATION on move for missing id, non-pending task, or out-of-bounds destination', () => {
		const missing = buildPhaseTasks()
		expect(missing.move('nope', 0).success).toBe(false)

		const running = buildPhaseTasks()
		running.task('t0')?.start()
		expect(running.move('t0', 1).success).toBe(false)

		const oob = buildPhaseTasks()
		for (const index of [-1, 3]) {
			const result = oob.move('t0', index)
			expect(result.success).toBe(false)
			if (result.success) throw new Error('expected move to fail')
			expect(result.error.code).toBe('MUTATION')
		}
	})

	it('applies a valid update patch to a pending task and returns it', () => {
		const phase = buildPhaseTasks()
		const result = phase.update('t0', { name: 'Renamed' })
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected update to succeed')
		expect(result.value.name).toBe('Renamed')
		expect(phase.task('t0')?.name).toBe('Renamed')
	})

	it('fails MUTATION on update for missing id or non-pending task', () => {
		const missing = buildPhaseTasks()
		expect(missing.update('nope', { name: 'x' }).success).toBe(false)

		const running = buildPhaseTasks()
		running.task('t0')?.start()
		const result = running.update('t0', { name: 'x' })
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected update to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('refuses a phase definition repeating a task id before a tree exists', () => {
		const error = captureError(() =>
			createWorkflow({
				id: 'wf',
				name: 'WF',
				phases: [
					{
						id: 'p',
						name: 'P',
						tasks: [
							{ id: 'dup', name: 'A', behavior: 'f' },
							{ id: 'dup', name: 'B', behavior: 'f' },
						],
					},
				],
			}),
		)

		expect(isWorkflowError(error) && error.code).toBe('MUTATION')
		expect(isWorkflowError(error) && error.message).toBe('duplicate task id "dup"')
	})

	it('throws MUTATION on append with a duplicate id', () => {
		const workflow = createWorkflow(buildSingleTaskWorkflow())
		const phase = workflow.phase('p')
		const task = phase?.task('t')
		if (phase === undefined || task === undefined) throw new Error('expected one task')

		const error = captureError(() => phase.tasks.append(task))

		expect(isWorkflowError(error) && error.code).toBe('MUTATION')
		expect(isWorkflowError(error) && error.message).toBe('duplicate task id "t"')
	})
})
