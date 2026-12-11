import {
	cloneTaskActivity,
	cloneWorkflowSnapshot,
	definitionToSnapshot,
	isWorkflowError,
	stampTaskActivity,
} from '@src/core'
import { describe, expect, it } from 'vitest'

const SNAPSHOT = definitionToSnapshot(
	{
		id: 'release',
		name: 'Release',
		phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
	},
	7,
)
const SPANS = [{ id: 'emit', name: 'Emit files', started: 10 }]
const PROGRESS = { progress: 2, total: 5, message: 'Two of five files' }

describe('cloneWorkflowSnapshot', () => {
	it('returns a deeply frozen copy that shares no object with its input', () => {
		const owned = cloneWorkflowSnapshot(SNAPSHOT)
		const task = owned.phases[0]?.tasks[0]
		expect(owned).toEqual(SNAPSHOT)
		expect(owned).not.toBe(SNAPSHOT)
		expect(owned.phases[0]).not.toBe(SNAPSHOT.phases[0])
		expect(task?.metadata).not.toBe(SNAPSHOT.phases[0]?.tasks[0]?.metadata)
		expect([
			Object.isFrozen(owned),
			Object.isFrozen(owned.phases),
			Object.isFrozen(task),
			Object.isFrozen(task?.metadata),
		]).toStrictEqual([true, true, true, true])
	})

	it('round-trips a snapshot through JSON text', () => {
		const owned = cloneWorkflowSnapshot(JSON.parse(JSON.stringify(SNAPSHOT)))
		expect(owned).toEqual(SNAPSHOT)
	})

	it('throws a `RESTORE` error naming the malformed phase and task', () => {
		const phase = SNAPSHOT.phases[0]
		const task = phase?.tasks[0]
		expect(() =>
			cloneWorkflowSnapshot({
				...SNAPSHOT,
				phases: [{ ...phase, tasks: [{ ...task, status: 'running' }] }],
			}),
		).toThrow(
			expect.objectContaining({
				code: 'RESTORE',
				context: { phase: 'build', task: 'compile' },
			}),
		)
	})

	it('throws a `RESTORE` error carrying the cause for a value that is not plain JSON data', () => {
		const throwing = Object.defineProperty({ ...SNAPSHOT }, 'phases', {
			enumerable: true,
			get: () => {
				throw new Error('unreadable')
			},
		})
		const expected = expect.objectContaining({ code: 'RESTORE', cause: expect.any(Error) })
		expect(() => cloneWorkflowSnapshot(throwing)).toThrow(expected)
		expect(() => cloneWorkflowSnapshot({ ...SNAPSHOT, created: Number.NaN })).toThrow(expected)
	})

	it('throws an error the `isWorkflowError` guard recognizes', () => {
		expect(() => cloneWorkflowSnapshot('release')).toThrow(
			expect.toSatisfy((error: unknown) => isWorkflowError(error)),
		)
	})
})

describe('cloneTaskActivity', () => {
	it('returns a frozen copy of a stored frame that keeps its own `updated` stamp', () => {
		const stored = {
			note: 'Compiling',
			progress: PROGRESS,
			operations: SPANS,
			constraints: [],
			updated: 12,
		}
		const activity = cloneTaskActivity(stored)
		expect(activity).toEqual(stored)
		expect(activity).not.toBe(stored)
		expect(activity.operations).not.toBe(SPANS)
		expect([Object.isFrozen(activity), Object.isFrozen(activity.progress)]).toStrictEqual([
			true,
			true,
		])
	})

	it.for<[string, unknown]>([
		['a reported frame with no stamp', { operations: [], constraints: [] }],
		['a frame with no span lists', { updated: 12 }],
		[
			'an operation and a constraint sharing one id',
			{ operations: SPANS, constraints: SPANS, updated: 12 },
		],
		['a `NaN` stamp', { operations: [], constraints: [], updated: Number.NaN }],
		['a value that is not plain JSON data', { note: Symbol('note') }],
		['a value that is no record', 'compiling'],
	])('throws a `MUTATION` error for %s', ([, input]) => {
		expect(() => cloneTaskActivity(input)).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'MUTATION' }),
		)
	})
})

describe('stampTaskActivity', () => {
	it('stamps a reported frame with the `updated` time and fills each omitted span list', () => {
		const input = { note: 'Compiling', progress: PROGRESS, operations: SPANS }
		const activity = stampTaskActivity(input, 12)
		expect(activity).toEqual({
			note: 'Compiling',
			progress: PROGRESS,
			operations: SPANS,
			constraints: [],
			updated: 12,
		})
		expect(activity.operations).not.toBe(SPANS)
		expect(activity.progress).not.toBe(PROGRESS)
		expect([
			Object.isFrozen(activity),
			Object.isFrozen(activity.progress),
			Object.isFrozen(activity.constraints),
			Object.isFrozen(stampTaskActivity({}, 12).operations),
		]).toStrictEqual([true, true, true, true])
	})

	it.for<[string, unknown, number]>([
		['a frame carrying an `updated` stamp', { operations: SPANS, updated: 3 }, 12],
		['a repeated span id within one list', { operations: [...SPANS, ...SPANS] }, 12],
		['an operation and a constraint sharing one id', { operations: SPANS, constraints: SPANS }, 12],
		['a negative stamp', {}, -1],
		['a `NaN` stamp', {}, Number.NaN],
		['a value that is not plain JSON data', { note: Symbol('note') }, 12],
		['a value that is no record', 'compiling', 12],
	])('throws a `MUTATION` error for %s', ([, input, updated]) => {
		expect(() => stampTaskActivity(input, updated)).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'MUTATION' }),
		)
	})
})
