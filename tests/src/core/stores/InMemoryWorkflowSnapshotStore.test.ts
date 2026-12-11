import { definitionToSnapshot, InMemoryWorkflowSnapshotStore } from '@src/core'
import { describe, expect, it } from 'vitest'
import { DEFINITION_FIXTURE } from '../../../setup.js'

const RELEASE_SNAPSHOT = definitionToSnapshot(DEFINITION_FIXTURE.workflow, 1_000)
const HOTFIX_SNAPSHOT = definitionToSnapshot(
	{ ...DEFINITION_FIXTURE.workflow, id: 'hotfix' },
	2_000,
)
const PAUSED_SNAPSHOT = { ...RELEASE_SNAPSHOT, paused: true, sequence: 4, updated: 1_500 }

describe('InMemoryWorkflowSnapshotStore', () => {
	it('resolves to an `undefined` value for an id it never stored', async () => {
		expect(await new InMemoryWorkflowSnapshotStore().get('release')).toBeUndefined()
	})

	it('stores each snapshot under its own id and reads back an equal deeply frozen copy', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		await store.set(RELEASE_SNAPSHOT)
		await store.set(HOTFIX_SNAPSHOT)
		const read = await store.get('release')
		expect([read, await store.get('hotfix')]).toEqual([RELEASE_SNAPSHOT, HOTFIX_SNAPSHOT])
		expect(Object.keys(read ?? {})).toStrictEqual(Object.keys(RELEASE_SNAPSHOT))
		expect([Object.isFrozen(read), Object.isFrozen(read?.phases[0]?.tasks)]).toStrictEqual([
			true,
			true,
		])
	})

	it('replaces the stored snapshot of the same id on a `set` call', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		await store.set(RELEASE_SNAPSHOT)
		await store.set(PAUSED_SNAPSHOT)
		expect(await store.get('release')).toEqual(PAUSED_SNAPSHOT)
	})

	it('drops one snapshot on a `delete` call and resolves an absent id as a no-op', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		await store.set(RELEASE_SNAPSHOT)
		await store.set(HOTFIX_SNAPSHOT)
		await store.delete('release')
		await expect(store.delete('release')).resolves.toBeUndefined()
		expect([await store.get('release'), await store.get('hotfix')]).toEqual([
			undefined,
			HOTFIX_SNAPSHOT,
		])
	})

	it('keeps the stored value unchanged when the caller edits the snapshot it passed', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		const draft = { ...RELEASE_SNAPSHOT, phases: [...RELEASE_SNAPSHOT.phases] }
		await store.set(draft)
		draft.phases.pop()
		const [first, second] = [await store.get('release'), await store.get('release')]
		expect(first).toEqual(RELEASE_SNAPSHOT)
		expect(first === second).toBe(false)
	})

	it.each([
		['a missing name', { ...RELEASE_SNAPSHOT, name: undefined }],
		['an empty id', { ...RELEASE_SNAPSHOT, id: '' }],
		['an undeclared member', { ...RELEASE_SNAPSHOT, owner: 'writer-a' }],
		['a value that is not JSON data', { ...RELEASE_SNAPSHOT, created: Number.NaN }],
	])(
		'rejects a snapshot carrying %s with an `INVARIANT` error and stores nothing',
		async (_, snapshot) => {
			const store = new InMemoryWorkflowSnapshotStore()
			const refused: unknown = Reflect.apply(store.set, store, [snapshot])
			await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
			expect(await store.get('release')).toBeUndefined()
		},
	)

	it.each([
		['an empty id', ''],
		['an id that is not a string', 42],
	])('rejects %s on a `get` call and a `delete` call with an `INVARIANT` error', async (_, id) => {
		const store = new InMemoryWorkflowSnapshotStore()
		const reading: unknown = Reflect.apply(store.get, store, [id])
		const deleting: unknown = Reflect.apply(store.delete, store, [id])
		await expect(reading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		await expect(deleting).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
	})
})
