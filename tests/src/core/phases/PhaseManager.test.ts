import { buildWorkflowPhases } from '../../../setup.js'
import { describe, expect, it } from 'vitest'

// The lean phase child manager: a positional accessor + count, order preserved
// across an interior skip. Exercised through a live tree — real data, no mocks.

/** A live workflow whose `phases` manager holds `a, b, c`. */

describe('PhaseManager — accessors', () => {
	it('counts appended phases', () => {
		expect(buildWorkflowPhases().phases.count).toBe(3)
	})

	it('looks up a phase by id and returns undefined for an unknown id', () => {
		const phases = buildWorkflowPhases().phases
		expect(phases.phase('b')?.id).toBe('b')
		expect(phases.phase('missing')).toBeUndefined()
	})

	it('lists phases in append order', () => {
		expect(
			buildWorkflowPhases()
				.phases.phases()
				.map((phase) => phase.id),
		).toEqual(['a', 'b', 'c'])
	})
})

describe('PhaseManager — positional order survives an interior skip', () => {
	it('preserves slot order for a skipped interior phase', () => {
		const workflow = buildWorkflowPhases()
		// Skip the MIDDLE phase — a status change, not a removal.
		workflow.phase('b')?.skip()
		expect(workflow.phases.phases().map((phase) => phase.id)).toEqual(['a', 'b', 'c'])
		expect(workflow.phase('b')?.status).toBe('skipped')
		expect(workflow.phases.count).toBe(3)
	})
})

describe('PhaseManager — add/remove/move/update Result matrix, through Workflow', () => {
	it('adds and returns the minted phase appended at the end by default', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.add({
			id: 'd',
			name: 'D',
			tasks: [{ id: 't', name: 'T', behavior: 'f' }],
		})
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected add to succeed')
		expect(result.value.id).toBe('d')
		expect(workflow.phases.phases().map((phase) => phase.id)).toEqual(['a', 'b', 'c', 'd'])
	})

	it('inserts at an explicit pending-suffix index and shifts subsequent phases', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.add(
			{
				id: 'mid',
				name: 'Mid',
				tasks: [{ id: 't', name: 'T', behavior: 'f' }],
			},
			1,
		)
		expect(result.success).toBe(true)
		expect(workflow.phases.phases().map((phase) => phase.id)).toEqual(['a', 'mid', 'b', 'c'])
	})

	it('fails MUTATION on add with a duplicate id without mutating the workflow', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.add({ id: 'b', name: 'Dup', tasks: [] })
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
		expect(workflow.phases.count).toBe(3)
	})

	it('fails MUTATION on add for an index before the started prefix boundary', () => {
		const workflow = buildWorkflowPhases()
		workflow.phase('a')?.skip() // 'a' is non-pending → boundary is 1
		const result = workflow.add({ id: 'x', name: 'X', tasks: [] }, 0)
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
		expect(workflow.phases.count).toBe(3)
	})

	it('fails MUTATION on add when the workflow is terminal', () => {
		const workflow = buildWorkflowPhases()
		workflow.stop()
		const result = workflow.add({ id: 'x', name: 'X', tasks: [] })
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('removes and returns a pending suffix phase', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.remove('c')
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected remove to succeed')
		expect(result.value.id).toBe('c')
		expect(workflow.phases.phases().map((phase) => phase.id)).toEqual(['a', 'b'])
	})

	it('fails MUTATION on remove with a missing id', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.remove('missing')
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected remove to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('fails MUTATION on remove for a phase before the boundary', () => {
		const workflow = buildWorkflowPhases()
		workflow.phase('a')?.skip() // boundary is 1
		const result = workflow.remove('a')
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected remove to fail')
		expect(result.error.code).toBe('MUTATION')
		expect(workflow.phases.count).toBe(3)
	})

	it('repositions a suffix phase within the suffix', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.move('a', 2)
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected move to succeed')
		expect(result.value.id).toBe('a')
		expect(workflow.phases.phases().map((phase) => phase.id)).toEqual(['b', 'c', 'a'])
	})

	it('fails MUTATION on move for missing id, source before boundary, or destination before boundary', () => {
		const missing = buildWorkflowPhases()
		expect(missing.move('nope', 0).success).toBe(false)

		const sourceBeforeBoundary = buildWorkflowPhases()
		sourceBeforeBoundary.phase('a')?.skip() // boundary is 1
		const sourceResult = sourceBeforeBoundary.move('a', 2)
		expect(sourceResult.success).toBe(false)
		if (sourceResult.success) throw new Error('expected source move to fail')
		expect(sourceResult.error.code).toBe('MUTATION')

		const destBeforeBoundary = buildWorkflowPhases()
		destBeforeBoundary.phase('a')?.skip() // boundary is 1
		const destResult = destBeforeBoundary.move('c', 0)
		expect(destResult.success).toBe(false)
		if (destResult.success) throw new Error('expected destination move to fail')
		expect(destResult.error.code).toBe('MUTATION')
	})

	it('applies a valid update patch to a suffix phase and returns it', () => {
		const workflow = buildWorkflowPhases()
		const result = workflow.update('a', { name: 'Renamed', concurrency: 2 })
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected update to succeed')
		expect(result.value.name).toBe('Renamed')
		expect(workflow.phase('a')?.name).toBe('Renamed')
	})

	it('fails MUTATION on update for missing id, phase before boundary, or terminal workflow', () => {
		const missing = buildWorkflowPhases()
		expect(missing.update('nope', { name: 'x' }).success).toBe(false)

		const beforeBoundary = buildWorkflowPhases()
		beforeBoundary.phase('a')?.skip() // boundary is 1
		const boundaryResult = beforeBoundary.update('a', { name: 'x' })
		expect(boundaryResult.success).toBe(false)
		if (boundaryResult.success) throw new Error('expected boundary update to fail')
		expect(boundaryResult.error.code).toBe('MUTATION')

		const terminal = buildWorkflowPhases()
		terminal.stop()
		const terminalResult = terminal.update('b', { name: 'x' })
		expect(terminalResult.success).toBe(false)
		if (terminalResult.success) throw new Error('expected terminal update to fail')
		expect(terminalResult.error.code).toBe('MUTATION')
	})

	it('emits add/move/remove/update only on success', () => {
		const workflow = buildWorkflowPhases()
		const events: string[] = []
		workflow.emitter.on('add', () => events.push('add'))
		workflow.emitter.on('move', () => events.push('move'))
		workflow.emitter.on('remove', () => events.push('remove'))
		workflow.emitter.on('update', () => events.push('update'))

		workflow.add({ id: 'd', name: 'D', tasks: [] })
		workflow.move('a', 1)
		workflow.update('b', { name: 'x' })
		workflow.remove('c')
		expect(events).toEqual(['add', 'move', 'update', 'remove'])

		// A failing call (dup id) emits nothing further.
		workflow.add({ id: 'd', name: 'Dup', tasks: [] })
		expect(events).toEqual(['add', 'move', 'update', 'remove'])
	})
})
