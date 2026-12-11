import type { TaskUpdate } from '@src/core'
import { Collection, isWorkflowError, LIFECYCLE_STATUSES, taskUpdateContract } from '@src/core'
import { createRecorder } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { buildCollectionEntry } from '../../setup.js'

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
		const entries = ['build', 'test'].map((id) => buildCollectionEntry(id))
		entries.forEach((entry) => tasks.append(entry))
		expect(tasks.count).toBe(2)
		expect(tasks.entries()).toStrictEqual(entries)
		expect(tasks.entry('test')).toBe(entries[1])
		expect(tasks.entry('ship')).toBeUndefined()
	})

	it('throws a `MUTATION` error from the `append` method for a repeated id and keeps the first entry', () => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append(buildCollectionEntry('build'))
		const first = tasks.entry('build')
		expect(() => tasks.append(buildCollectionEntry('build', 'running'))).toThrow(
			expect.objectContaining({ code: 'MUTATION', context: { id: 'build' } }),
		)
		expect(tasks.count).toBe(1)
		expect(tasks.entry('build')).toBe(first)
		expect(tasks.entry('build')?.status).toBe('pending')
	})

	it('returns a fresh list from the `entries` method on each call', () => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append(buildCollectionEntry('build'))
		expect(tasks.entries()).not.toBe(tasks.entries())
		expect(tasks.count).toBe(1)
	})

	it('inserts with the `add` method at each bound and at the end by default', () => {
		const tasks = new Collection(taskUpdateContract)
		const results = [
			tasks.add(buildCollectionEntry('build')),
			tasks.add(buildCollectionEntry('test'), 0),
			tasks.add(buildCollectionEntry('lint'), 2),
			tasks.add(buildCollectionEntry('ship'), 1),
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
	])(
		'refuses the `add` method at %s with a `MUTATION` failure and changes nothing',
		([, index]) => {
			const tasks = new Collection(taskUpdateContract)
			tasks.append(buildCollectionEntry('build'))
			const result = tasks.add(buildCollectionEntry('test'), index)
			expect(!result.success && isWorkflowError(result.error) && result.error.code).toBe('MUTATION')
			expect(!result.success && result.error.context).toStrictEqual({ index })
			expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build'])
		},
	)

	it('refuses the `add` method for a repeated id with a `MUTATION` failure', () => {
		const tasks = new Collection(taskUpdateContract)
		tasks.append(buildCollectionEntry('build'))
		const result = tasks.add(buildCollectionEntry('build'), 0)
		expect(!result.success && result.error.code).toBe('MUTATION')
		expect(!result.success && result.error.context).toStrictEqual({ id: 'build' })
		expect(tasks.count).toBe(1)
	})

	it('removes a pending entry and keeps the order of the rest', () => {
		const tasks = new Collection(taskUpdateContract)
		const entries = ['build', 'test', 'ship'].map((id) => buildCollectionEntry(id))
		entries.forEach((entry) => tasks.append(entry))
		expect(tasks.remove('test')).toStrictEqual({ success: true, value: entries[1] })
		expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'ship'])
		expect(tasks.entry('test')).toBeUndefined()
	})

	it('moves a pending entry to each bound', () => {
		const tasks = new Collection(taskUpdateContract)
		;['build', 'test', 'ship'].forEach((id) => tasks.append(buildCollectionEntry(id)))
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
	])(
		'refuses the `move` method to %s with a `MUTATION` failure and changes nothing',
		([, index]) => {
			const tasks = new Collection(taskUpdateContract)
			;['build', 'test'].forEach((id) => tasks.append(buildCollectionEntry(id)))
			const result = tasks.move('build', index)
			expect(!result.success && result.error.code).toBe('MUTATION')
			expect(!result.success && result.error.context).toStrictEqual({ index })
			expect(tasks.entries().map((entry) => entry.id)).toStrictEqual(['build', 'test'])
		},
	)

	it('applies an admitted patch to a pending entry through its `patch` method', () => {
		const tasks = new Collection(taskUpdateContract)
		const patches = createRecorder<readonly [TaskUpdate]>()
		tasks.append(buildCollectionEntry('build', 'pending', patches.handler))
		const build = tasks.entry('build')
		const patch = { name: 'Build again' }
		expect(tasks.update('build', patch)).toStrictEqual({ success: true, value: build })
		expect(patches.calls).toEqual([[patch]])
		expect(patches.calls[0]?.[0]).not.toBe(patch)
	})

	it('refuses an `update` patch the contract refuses and never calls the `patch` method', () => {
		const tasks = new Collection(taskUpdateContract)
		const patches = createRecorder<readonly [TaskUpdate]>()
		tasks.append(buildCollectionEntry('build', 'pending', patches.handler))
		const results = [tasks.update('build', {}), tasks.update('build', { name: '' })]
		expect(results.map((result) => !result.success && result.error.code)).toStrictEqual([
			'MUTATION',
			'MUTATION',
		])
		expect(patches.calls).toStrictEqual([])
	})

	it.for(LIFECYCLE_STATUSES.filter((status) => status !== 'pending'))(
		'refuses the `remove`, `move`, and `update` methods for a %s entry and names its status',
		(status) => {
			const tasks = new Collection(taskUpdateContract)
			const patches = createRecorder<readonly [TaskUpdate]>()
			tasks.append(buildCollectionEntry('build', status, patches.handler))
			tasks.append(buildCollectionEntry('test'))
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
			expect(patches.calls).toStrictEqual([])
		},
	)

	it('refuses the `remove`, `move`, and `update` methods for an absent id', () => {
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
