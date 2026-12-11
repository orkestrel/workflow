import {
	phaseDefinitionContract,
	phaseUpdateContract,
	silenceContract,
	taskDefinitionContract,
	taskUpdateContract,
	workflowDefinitionContract,
} from '@src/core'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'
import { DEFINITION_FIXTURE } from '../../setup.js'

const { task: TASK, phase: PHASE, workflow: WORKFLOW } = DEFINITION_FIXTURE

describe('workflowDefinitionContract', () => {
	it('admits a definition whose task carries the `retries` and `timeout` fields', () => {
		expect(workflowDefinitionContract.is(WORKFLOW)).toBe(true)
		expect(workflowDefinitionContract.audit(WORKFLOW)).toStrictEqual([])
		expect(workflowDefinitionContract.is({ ...WORKFLOW, bail: true })).toBe(true)
	})

	it('reports an undeclared key as an `extra` fault at its path', () => {
		expect(workflowDefinitionContract.audit({ ...WORKFLOW, bails: true })).toStrictEqual([
			{ reason: 'extra', path: ['bails'] },
		])
	})

	it('reports a `timeout` value past the `MAX_TIMEOUT_MS` constant at the task path', () => {
		const definition = {
			...WORKFLOW,
			phases: [{ ...PHASE, tasks: [{ ...TASK, timeout: MAX_TIMEOUT_MS + 1 }] }],
		}
		expect(workflowDefinitionContract.audit(definition)).toStrictEqual([
			{
				reason: 'constraint',
				path: ['phases', '0', 'tasks', '0', 'timeout'],
				expected: 'integer',
				constraint: 'max',
				limit: MAX_TIMEOUT_MS,
				received: String(MAX_TIMEOUT_MS + 1),
			},
		])
	})

	it('reports a `retries` value past the largest safe integer', () => {
		const definition = {
			...WORKFLOW,
			phases: [{ ...PHASE, tasks: [{ ...TASK, retries: Number.MAX_SAFE_INTEGER + 1 }] }],
		}
		expect(workflowDefinitionContract.audit(definition)).toMatchObject([
			{ reason: 'constraint', constraint: 'max', limit: Number.MAX_SAFE_INTEGER },
		])
	})

	it('reports a `bail` value of the wrong type as a `type` fault expecting a boolean', () => {
		expect(workflowDefinitionContract.audit({ ...WORKFLOW, bail: 'yes' })).toStrictEqual([
			{ reason: 'type', path: ['bail'], expected: 'boolean', received: '"yes"' },
		])
	})

	it('refuses an empty `id` field and an empty `name` field', () => {
		expect([
			workflowDefinitionContract.is({ ...WORKFLOW, id: '' }),
			workflowDefinitionContract.is({ ...WORKFLOW, name: '' }),
		]).toStrictEqual([false, false])
	})
})

describe('phaseDefinitionContract', () => {
	it('admits a phase and refuses a zero `concurrency` value', () => {
		expect(phaseDefinitionContract.is(PHASE)).toBe(true)
		expect(phaseDefinitionContract.is({ ...PHASE, bail: true })).toBe(true)
		expect(phaseDefinitionContract.is({ ...PHASE, concurrency: 0 })).toBe(false)
	})

	it('refuses an empty `id` field and an empty `name` field', () => {
		expect([
			phaseDefinitionContract.is({ ...PHASE, id: '' }),
			phaseDefinitionContract.is({ ...PHASE, name: '' }),
		]).toStrictEqual([false, false])
	})
})

describe('taskDefinitionContract', () => {
	it('admits each bound of the `timeout` field and refuses a zero `timeout` value, a negative `retries` value, and an empty `behavior` value', () => {
		expect(taskDefinitionContract.is({ ...TASK, timeout: 1 })).toBe(true)
		expect(taskDefinitionContract.is({ ...TASK, timeout: MAX_TIMEOUT_MS })).toBe(true)
		expect(taskDefinitionContract.is({ ...TASK, timeout: 0 })).toBe(false)
		expect(taskDefinitionContract.is({ ...TASK, retries: -1 })).toBe(false)
		expect(taskDefinitionContract.is({ ...TASK, behavior: '' })).toBe(false)
	})

	it('refuses an empty `id` field and an empty `name` field', () => {
		expect([
			taskDefinitionContract.is({ ...TASK, id: '' }),
			taskDefinitionContract.is({ ...TASK, name: '' }),
		]).toStrictEqual([false, false])
	})
})

describe('taskUpdateContract', () => {
	it('admits a name patch and refuses an empty name and an `id` patch', () => {
		expect(taskUpdateContract.is({ name: 'Compile again' })).toBe(true)
		expect(taskUpdateContract.is({ name: '' })).toBe(false)
		expect(taskUpdateContract.audit({ id: 'other' })).toStrictEqual([
			{ reason: 'extra', path: ['id'] },
		])
	})
})

describe('phaseUpdateContract', () => {
	it('admits a `concurrency` and `bail` patch and refuses a zero `concurrency` value, an empty `name` value, and a `tasks` patch', () => {
		expect(phaseUpdateContract.is({ concurrency: 4, bail: true })).toBe(true)
		expect(phaseUpdateContract.is({ name: 'Build again' })).toBe(true)
		expect(phaseUpdateContract.is({ concurrency: 0 })).toBe(false)
		expect(phaseUpdateContract.is({ name: '' })).toBe(false)
		expect(phaseUpdateContract.is({ tasks: [] })).toBe(false)
	})
})

// === Entities

describe('silenceContract', () => {
	it('admits the bounds of the window and refuses each value past them', () => {
		expect([1, MAX_TIMEOUT_MS].map((value) => silenceContract.is(value))).toStrictEqual([
			true,
			true,
		])
		expect(
			[0, MAX_TIMEOUT_MS + 1, 1.5, Number.NaN, '5', undefined].map((value) =>
				silenceContract.is(value),
			),
		).toStrictEqual([false, false, false, false, false, false])
	})
})
