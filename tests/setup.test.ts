import {
	buildCollectionEntry,
	createSubstitutedReason,
	DEFINITION_FIXTURE,
	LIFECYCLE_FIXTURE,
	TestClock,
} from './setup.js'
import {
	createAtom,
	createLogicalDefinition,
	createLogicalReasoner,
	createReason,
	createRule,
} from '@orkestrel/reason'
import {
	createWorkflow,
	isLifecycle,
	Lifecycle,
	phaseDefinitionContract,
	taskDefinitionContract,
	workflowDefinitionContract,
} from '@src/core'
import { createRecorder } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

describe('createSubstitutedReason', () => {
	const lamp = createLogicalDefinition('lamp', 'Lamp', [
		createRule(
			'lampAuthored',
			[createAtom('switch', 'equals', 'on')],
			createAtom('light', 'equals', 'bright'),
		),
	])
	const substitute = createLogicalDefinition('lamp', 'Lamp substitute', [
		createRule(
			'lampSubstitute',
			[createAtom('switch', 'equals', 'on')],
			createAtom('light', 'equals', 'dim'),
		),
	])
	const bell = createLogicalDefinition('bell', 'Bell', [
		createRule(
			'bellAuthored',
			[createAtom('switch', 'equals', 'on')],
			createAtom('sound', 'equals', 'ring'),
		),
	])

	it('answers the definition with the matching id from the substitute', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reason({ switch: 'on' }, lamp)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'lampSubstitute', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('answers the same definition from its authored rules on an engine without the substitute', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()], bail: false })
		expect(reason.reason({ switch: 'on' }, lamp)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'lampAuthored', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('answers a definition with another id from its authored rules', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reason({ switch: 'on' }, bell)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'bellAuthored', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('registers one logical reasoner under the `substituted` id', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reasoners().map((reasoner) => [reasoner.id, reasoner.reasoning])).toStrictEqual([
			['substituted', 'logical'],
		])
		reason.destroy()
	})
})

describe('DEFINITION_FIXTURE', () => {
	it('holds a frozen definition at each level that its contract admits, each level nesting the one before', () => {
		const { task, phase, workflow } = DEFINITION_FIXTURE
		expect([
			taskDefinitionContract.audit(task),
			phaseDefinitionContract.audit(phase),
			workflowDefinitionContract.audit(workflow),
		]).toStrictEqual([[], [], []])
		expect(phase.tasks).toStrictEqual([task])
		expect(phase.tasks[0]).toBe(task)
		expect(workflow.phases[0]).toBe(phase)
		expect(
			[DEFINITION_FIXTURE, task, phase, phase.tasks, workflow, workflow.phases].every((value) =>
				Object.isFrozen(value),
			),
		).toBe(true)
	})

	it('declares a `bail` field at no level', () => {
		const { task, phase, workflow } = DEFINITION_FIXTURE
		expect([task, phase, workflow].map((definition) => 'bail' in definition)).toStrictEqual([
			false,
			false,
			false,
		])
	})
})

describe('LIFECYCLE_FIXTURE', () => {
	it('holds one built `Lifecycle` evaluator that answers a task transition and that every tree reads', () => {
		expect(LIFECYCLE_FIXTURE).toBeInstanceOf(Lifecycle)
		expect(isLifecycle(LIFECYCLE_FIXTURE)).toBe(true)
		expect(
			LIFECYCLE_FIXTURE.transition({ from: 'pending', event: 'start', retryable: true }),
		).toStrictEqual({ accepted: true, to: 'running', rule: 'taskLifecycle-1' })
		const workflow = createWorkflow(DEFINITION_FIXTURE.workflow, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.status).toBe('running')
	})
})

describe('TestClock', () => {
	it('reads the held time, replaces it through the `set` method, and moves it forward through the `advance` method', () => {
		const clock = new TestClock(1_000)
		expect(clock.now()).toBe(1_000)
		clock.advance(250)
		expect(clock.now()).toBe(1_250)
		clock.set(500)
		expect(clock.now()).toBe(500)
		clock.advance(0)
		expect(clock.now()).toBe(500)
	})

	it('keeps the time of each clock apart', () => {
		const first = new TestClock(10)
		const second = new TestClock(10)
		first.advance(5)
		expect([first.now(), second.now()]).toStrictEqual([15, 10])
	})

	it('stamps a tree with each time the test sets through the `now` option', () => {
		const clock = new TestClock(2_000)
		const workflow = createWorkflow(DEFINITION_FIXTURE.workflow, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		clock.advance(1_000)
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.snapshot()).toMatchObject({ created: 2_000, updated: 3_000 })
	})
})

describe('buildCollectionEntry', () => {
	it('builds a pending entry by default and hands each patch to the handler', () => {
		const patches = createRecorder<readonly [{ readonly name?: string }]>()
		const entry = buildCollectionEntry('build', undefined, patches.handler)
		const patch = { name: 'Build again' }
		entry.patch(patch)
		expect([entry.id, entry.status]).toStrictEqual(['build', 'pending'])
		expect(patches.calls).toStrictEqual([[patch]])
		expect(patches.calls[0]?.[0]).toBe(patch)
	})

	it('carries the given status and drops a patch when no handler is given', () => {
		const entry = buildCollectionEntry('test', 'running')
		expect([entry.id, entry.status]).toStrictEqual(['test', 'running'])
		expect(entry.patch({ name: 'Test again' })).toBeUndefined()
	})
})
