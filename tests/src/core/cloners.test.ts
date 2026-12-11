import {
	cloneTaskActivity,
	cloneWorkflowSnapshot,
	definitionToSnapshot,
	isWorkflowError,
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

describe('cloneWorkflowSnapshot', () => {
	it('returns a frozen copy that shares no object with its input', () => {
		const owned = cloneWorkflowSnapshot(SNAPSHOT)
		expect(owned).toEqual(SNAPSHOT)
		expect(owned).not.toBe(SNAPSHOT)
		expect(owned.phases[0]).not.toBe(SNAPSHOT.phases[0])
		expect(owned.phases[0]?.tasks[0]?.metadata).not.toBe(SNAPSHOT.phases[0]?.tasks[0]?.metadata)
		expect(Object.isFrozen(owned.phases[0]?.tasks[0])).toBe(true)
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
	it('stamps an input frame with `updated` and fills each omitted span list', () => {
		const input = { note: 'Compiling', operations: SPANS }
		const activity = cloneTaskActivity(input, 12)
		expect(activity).toEqual({
			note: 'Compiling',
			operations: SPANS,
			constraints: [],
			updated: 12,
		})
		expect(activity.operations).not.toBe(SPANS)
		expect(Object.isFrozen(activity)).toBe(true)
		expect(Object.isFrozen(activity.constraints)).toBe(true)
		expect(Object.isFrozen(cloneTaskActivity({}, 12).operations)).toBe(true)
	})

	it('restores a stored frame with its own `updated` stamp', () => {
		const stored = { operations: SPANS, constraints: [], updated: 12 }
		const activity = cloneTaskActivity(stored)
		expect(activity).toEqual(stored)
		expect(activity).not.toBe(stored)
	})

	it.for<[string, unknown, number | undefined]>([
		['an input frame carrying `updated`', { operations: SPANS, updated: 3 }, 12],
		['an input frame with a repeated span id', { operations: [...SPANS, ...SPANS] }, 12],
		['an input frame and a negative stamp', {}, -1],
		['a stored frame with no stamp', { operations: [], constraints: [] }, undefined],
		['a value that is not plain JSON data', { note: Symbol('note') }, 12],
		['a value that is no record', 'compiling', 12],
	])('throws a `MUTATION` error for %s', ([, input, updated]) => {
		expect(() => cloneTaskActivity(input, updated)).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'MUTATION' }),
		)
	})
})
