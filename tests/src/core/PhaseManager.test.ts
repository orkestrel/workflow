import type { WorkflowDefinition } from '@src/core'
import { createLifecycle, createWorkflow, isWorkflowError, PhaseManager } from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

const LIFECYCLE = createLifecycle()

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	phases: [
		{ id: 'build', name: 'Build', tasks: [] },
		{ id: 'test', name: 'Test', tasks: [] },
		{ id: 'ship', name: 'Ship', tasks: [] },
	],
}

describe('PhaseManager', () => {
	it('exposes exactly the members of the `PhaseManagerInterface` interface', () => {
		expect(Object.getOwnPropertyNames(PhaseManager.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'count',
				'append',
				'add',
				'remove',
				'move',
				'update',
				'phase',
				'phases',
			].toSorted(),
		)
	})

	it('appends phases in order, looks each one up by id, and refuses a repeated id', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const build = requireValue(workflow.phase('build'))
		const test = requireValue(workflow.phase('test'))
		const phases = new PhaseManager()
		expect(phases.count).toBe(0)
		phases.append(build)
		phases.append(test)
		expect(phases.phases()).toStrictEqual([build, test])
		expect(phases.phase('test')).toBe(test)
		expect(phases.phase('ship')).toBeUndefined()
		const repeated = captureError(() => phases.append(build))
		expect(isWorkflowError(repeated) && repeated.code).toBe('MUTATION')
		expect(phases.count).toBe(2)
	})

	it('inserts, moves, updates, and removes by position and id', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const build = requireValue(workflow.phase('build'))
		const test = requireValue(workflow.phase('test'))
		const ship = requireValue(workflow.phase('ship'))
		const phases = new PhaseManager()
		phases.append(build)
		expect(phases.add(ship).success).toBe(true)
		expect(phases.add(test, 0).success).toBe(true)
		expect(phases.move('test', 2).success).toBe(true)
		expect(phases.update('ship', { name: 'Ship it', concurrency: 2 }).success).toBe(true)
		expect(phases.phases().map((phase) => [phase.id, phase.name])).toStrictEqual([
			['build', 'Build'],
			['ship', 'Ship it'],
			['test', 'Test'],
		])
		expect(ship.concurrency).toBe(2)
		expect(phases.remove('build')).toStrictEqual({ success: true, value: build })
		expect(phases.phases()).toStrictEqual([ship, test])
	})

	it('returns a `MUTATION` failure for an unknown id, an occupied id, or a malformed patch', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE })
		const build = requireValue(workflow.phase('build'))
		const phases = new PhaseManager()
		phases.append(build)
		const malformed: unknown = { concurrency: 0 }
		const patched: unknown = Reflect.apply(phases.update, phases, ['build', malformed])
		for (const refused of [
			phases.add(build),
			phases.remove('ship'),
			phases.move('ship', 0),
			phases.update('ship', { name: 'Ship' }),
			patched,
		]) {
			expect(refused).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		}
		expect(phases.phases()).toStrictEqual([build])
		expect(build.concurrency).toBeUndefined()
	})
})
