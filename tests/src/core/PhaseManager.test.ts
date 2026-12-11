import type { PhaseInterface, WorkflowDefinition } from '@src/core'
import { createWorkflow, isWorkflowError, PhaseManager } from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE } from '../../setup.js'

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
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const build = requireValue(workflow.phase('build'))
		const test = requireValue(workflow.phase('test'))
		const phases = new PhaseManager()
		expect(phases.count).toBe(0)
		phases.append(build)
		phases.append(test)
		expect(phases.phases().map((phase) => phase.id)).toStrictEqual(['build', 'test'])
		expect(phases.phase('build')).toBe(build)
		expect(phases.phase('test')).toBe(test)
		expect(phases.phase('ship')).toBeUndefined()
		const repeated = captureError(() => phases.append(build))
		expect(isWorkflowError(repeated) && repeated.code).toBe('MUTATION')
		expect(phases.phases().map((phase) => phase.id)).toStrictEqual(['build', 'test'])
	})

	it('inserts, moves, updates, and removes by position and id', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const build = requireValue(workflow.phase('build'))
		const test = requireValue(workflow.phase('test'))
		const ship = requireValue(workflow.phase('ship'))
		const phases = new PhaseManager()
		phases.append(build)
		expect(phases.add(ship).success).toBe(true)
		expect(phases.add(test, 0).success).toBe(true)
		expect(phases.phases().map((phase) => phase.id)).toStrictEqual(['test', 'build', 'ship'])
		expect(phases.move('test', 2).success).toBe(true)
		expect(phases.update('ship', { name: 'Ship it', concurrency: 2 }).success).toBe(true)
		expect(phases.phases().map((phase) => [phase.id, phase.name])).toStrictEqual([
			['build', 'Build'],
			['ship', 'Ship it'],
			['test', 'Test'],
		])
		expect(ship.concurrency).toBe(2)
		const removed = phases.remove('build')
		if (!removed.success) throw removed.error
		expect(removed.value).toBe(build)
		expect(phases.phases().map((phase) => phase.id)).toStrictEqual(['ship', 'test'])
	})

	it.for<readonly [string, (phases: PhaseManager, build: PhaseInterface) => unknown]>([
		['an occupied id', (phases, build) => phases.add(build)],
		['an unknown id on the `remove` method', (phases) => phases.remove('ship')],
		['an unknown id on the `move` method', (phases) => phases.move('ship', 0)],
		['an unknown id on the `update` method', (phases) => phases.update('ship', { name: 'Ship' })],
		[
			'a `concurrency` patch of zero',
			(phases) => Reflect.apply(phases.update, phases, ['build', { concurrency: 0 }]),
		],
		[
			'a task-level `retries` patch',
			(phases) => Reflect.apply(phases.update, phases, ['build', { retries: 1 }]),
		],
	])('returns a `MUTATION` failure for %s and keeps the entry unchanged', ([, refuse]) => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE })
		const build = requireValue(workflow.phase('build'))
		const phases = new PhaseManager()
		phases.append(build)
		expect(refuse(phases, build)).toMatchObject({ success: false, error: { code: 'MUTATION' } })
		expect(phases.phases().map((phase) => [phase.id, phase.name])).toStrictEqual([
			['build', 'Build'],
		])
		expect(phases.phase('build')).toBe(build)
		expect(build.concurrency).toBeUndefined()
	})
})
