import {
	phaseContract,
	phaseUpdateContract,
	silenceContract,
	taskDefinitionContract,
	taskUpdateContract,
	workflowContract,
} from '@src/core'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'

const TASK = { id: 'compile', name: 'Compile', behavior: 'tsc', retries: 2, timeout: 5000 }
const PHASE = { id: 'build', name: 'Build', tasks: [TASK], concurrency: 2, bail: true }
const WORKFLOW = { id: 'release', name: 'Release', phases: [PHASE], bail: false }

describe('workflowContract', () => {
	it('admits a definition whose task carries `retries` and `timeout`', () => {
		expect(workflowContract.is(WORKFLOW)).toBe(true)
		expect(workflowContract.audit(WORKFLOW)).toStrictEqual([])
	})

	it('reports an undeclared key as an `extra` fault at its path', () => {
		expect(workflowContract.audit({ ...WORKFLOW, bails: true })).toStrictEqual([
			{ reason: 'extra', path: ['bails'] },
		])
	})

	it('reports a `timeout` past the `MAX_TIMEOUT_MS` constant at the task path', () => {
		const definition = {
			...WORKFLOW,
			phases: [{ ...PHASE, tasks: [{ ...TASK, timeout: MAX_TIMEOUT_MS + 1 }] }],
		}
		expect(workflowContract.audit(definition)).toStrictEqual([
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
		expect(workflowContract.audit(definition)).toMatchObject([
			{ reason: 'constraint', constraint: 'max', limit: Number.MAX_SAFE_INTEGER },
		])
	})

	it('reports a `bail` of the wrong type as a `type` fault expecting a boolean', () => {
		expect(workflowContract.audit({ ...WORKFLOW, bail: 'yes' })).toStrictEqual([
			{ reason: 'type', path: ['bail'], expected: 'boolean', received: '"yes"' },
		])
	})
})

describe('phaseContract', () => {
	it('admits a phase and refuses a zero `concurrency`', () => {
		expect(phaseContract.is(PHASE)).toBe(true)
		expect(phaseContract.is({ ...PHASE, concurrency: 0 })).toBe(false)
	})
})

describe('taskDefinitionContract', () => {
	it('admits each bound of `timeout` and refuses a zero `timeout`, a negative `retries`, and an empty `behavior`', () => {
		expect(taskDefinitionContract.is({ ...TASK, timeout: 1 })).toBe(true)
		expect(taskDefinitionContract.is({ ...TASK, timeout: MAX_TIMEOUT_MS })).toBe(true)
		expect(taskDefinitionContract.is({ ...TASK, timeout: 0 })).toBe(false)
		expect(taskDefinitionContract.is({ ...TASK, retries: -1 })).toBe(false)
		expect(taskDefinitionContract.is({ ...TASK, behavior: '' })).toBe(false)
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
	it('admits a `concurrency` and `bail` patch and refuses a `tasks` patch', () => {
		expect(phaseUpdateContract.is({ concurrency: 4, bail: true })).toBe(true)
		expect(phaseUpdateContract.is({ concurrency: 0 })).toBe(false)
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
