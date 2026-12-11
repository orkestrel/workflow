import type { LifecycleStatus, TaskUpdate } from '@src/core'
import { Collection, isWorkflowError, taskUpdateContract } from '@src/core'
import { describe, expect, it } from 'vitest'

describe('Collection', () => {
	it('exposes exactly the members of the `CollectionInterface` interface', () => {
		expect(Object.getOwnPropertyNames(Collection.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'count',
				'append',
				'add',
				'remove',
				'move',
				'update',
				'entry',
				'entries',
			].toSorted(),
		)
	})

	it('appends entries in order and looks each one up by id', () => {
		const tasks = new Collection(taskUpdateContract)
		const entries = ['build', 'test'].map((id) => ({
			id,
			status: 'pending' as const,
			patch: () => undefined,
		}))
		entries.forEach((entry) => tasks.append(entry))
		expect(tasks.count).toBe(2)
		expect(tasks.entries()).toStrictEqual(entries)
		expect(tasks.entry('test')).toBe(entries[1])
		expect(tasks.entry('ship')).toBeUndefined()
	})

	it('throws a `MUTATION` error from `append` for a repeated id and keeps the first entry', () => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append({ id: 'build', status: 'pending', patch: () => undefined })
		const first = tasks.entry('build')
		expect(() => tasks.append({ id: 'build', status: 'running', patch: () => undefined })).toThrow(
			expect.objectContaining({ code: 'MUTATION', context: { id: 'build' } }),
		)
		expect(tasks.count).toBe(1)
		expect(tasks.entry('build')).toBe(first)
		expect(tasks.entry('build')?.status).toBe('pending')
	})

	it('returns a fresh list from `entries` on each call', () => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append({ id: 'build', status: 'pending', patch: () => undefined })
		expect(tasks.entries()).not.toBe(tasks.entries())
		expect(tasks.count).toBe(1)
	})

	it('inserts with `add` at each bound and at the end by default', () => {
		const tasks = new Collection(taskUpdateContract)
		const results = [
			tasks.add({ id: 'build', status: 'pending', patch: () => undefined }),
			tasks.add({ id: 'test', status: 'pending', patch: () => undefined }, 0),
			tasks.add({ id: 'lint', status: 'pending', patch: () => undefined }, 2),
			tasks.add({ id: 'ship', status: 'pending', patch: () => undefined }, 1),
		]
		expect(results.map((result) => result.success)).toStrictEqual([true, true, true, true])
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual([
			'test',
			'ship',
			'build',
			'lint',
		])
	})

	it.for<[string, number]>([
		['a negative index', -1],
		['an index past the count', 2],
		['a fractional index', 0.5],
		['a `NaN` index', Number.NaN],
	])('refuses `add` at %s with a `MUTATION` failure and changes nothing', ([, index]) => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append({ id: 'build', status: 'pending', patch: () => undefined })
		const result = tasks.add({ id: 'test', status: 'pending', patch: () => undefined }, index)
		expect(!result.success && isWorkflowError(result.error) && result.error.code).toBe('MUTATION')
		expect(!result.success && result.error.context).toStrictEqual({ index })
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build'])
	})

	it('refuses `add` for a repeated id with a `MUTATION` failure', () => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append({ id: 'build', status: 'pending', patch: () => undefined })
		const result = tasks.add({ id: 'build', status: 'pending', patch: () => undefined }, 0)
		expect(!result.success && result.error.context).toStrictEqual({ id: 'build' })
		expect(tasks.count).toBe(1)
	})

	it('removes a pending entry and keeps the order of the rest', () => {
		const tasks = new Collection(taskUpdateContract)
		const entries = ['build', 'test', 'ship'].map((id) => ({
			id,
			status: 'pending' as const,
			patch: () => undefined,
		}))
		entries.forEach((entry) => tasks.append(entry))
		expect(tasks.remove('test')).toStrictEqual({ success: true, value: entries[1] })
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'ship'])
		expect(tasks.entry('test')).toBeUndefined()
	})

	it('moves a pending entry to each bound', () => {
		const tasks = new Collection(taskUpdateContract)
		;['build', 'test', 'ship'].forEach((id) =>
			tasks.append({ id, status: 'pending', patch: () => undefined }),
		)
		expect(tasks.move('build', 2).success).toBe(true)
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['test', 'ship', 'build'])
		expect(tasks.move('build', 0).success).toBe(true)
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'test', 'ship'])
		expect(tasks.move('ship', 1).success).toBe(true)
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'ship', 'test'])
	})

	it.for<[string, number]>([
		['a negative index', -1],
		['the count', 2],
		['a fractional index', 0.5],
		['a `NaN` index', Number.NaN],
	])('refuses `move` to %s with a `MUTATION` failure and changes nothing', ([, index]) => {
		const tasks = new Collection(taskUpdateContract)
		;['build', 'test'].forEach((id) =>
			tasks.append({ id, status: 'pending', patch: () => undefined }),
		)
		const result = tasks.move('build', index)
		expect(!result.success && result.error.code).toBe('MUTATION')
		expect(!result.success && result.error.context).toStrictEqual({ index })
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'test'])
	})

	it('applies an admitted patch to a pending entry through its `patch` method', () => {
		const tasks = new Collection(taskUpdateContract)
		const patches: TaskUpdate[] = []
		tasks.append({
			id: 'build',
			status: 'pending',
			patch: (value: TaskUpdate) => {
				patches.push(value)
			},
		})
		const build = tasks.entry('build')
		const patch = { name: 'Build again' }
		expect(tasks.update('build', patch)).toStrictEqual({ success: true, value: build })
		expect(patches).toEqual([patch])
		expect(patches[0]).not.toBe(patch)
	})

	it('refuses an `update` patch the contract refuses and never calls `patch`', () => {
		const tasks = new Collection(taskUpdateContract)
		const patches: TaskUpdate[] = []
		tasks.append({
			id: 'build',
			status: 'pending',
			patch: (value: TaskUpdate) => {
				patches.push(value)
			},
		})
		const results = [tasks.update('build', {}), tasks.update('build', { name: '' })]
		expect(results.map((result) => !result.success && result.error.code)).toStrictEqual([
			'MUTATION',
			'MUTATION',
		])
		expect(patches).toStrictEqual([])
	})

	it.for<[string, LifecycleStatus]>([
		['running', 'running'],
		['completed', 'completed'],
		['skipped', 'skipped'],
	])('refuses `remove`, `move`, and `update` for a %s entry and names its status', ([, status]) => {
		const tasks = new Collection(taskUpdateContract)
		const patches: TaskUpdate[] = []
		tasks.append({
			id: 'build',
			status,
			patch: (value: TaskUpdate) => {
				patches.push(value)
			},
		})
		tasks.append({ id: 'test', status: 'pending', patch: () => undefined })
		const results = [
			tasks.remove('build'),
			tasks.move('build', 1),
			tasks.update('build', { name: 'Again' }),
		]
		expect(results.map((result) => !result.success && result.error.code)).toStrictEqual([
			'MUTATION',
			'MUTATION',
			'MUTATION',
		])
		expect(results.map((result) => !result.success && result.error.context)).toStrictEqual([
			{ id: 'build', status },
			{ id: 'build', status },
			{ id: 'build', status },
		])
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'test'])
		expect(patches).toStrictEqual([])
	})

	it('refuses `remove`, `move`, and `update` for an absent id', () => {
		const tasks = new Collection(taskUpdateContract)
		const results = [
			tasks.remove('ship'),
			tasks.move('ship', 0),
			tasks.update('ship', { name: 'Ship' }),
		]
		expect(results.map((result) => !result.success && result.error.context)).toStrictEqual([
			{ id: 'ship' },
			{ id: 'ship' },
			{ id: 'ship' },
		])
	})
})
