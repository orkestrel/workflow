import { definitionToSnapshot, InMemoryWorkflowSnapshotStore } from '@src/core'
import { describe, expect, it } from 'vitest'
import { DEFINITION_FIXTURE } from '../../../setup.js'

const SNAPSHOT = definitionToSnapshot(DEFINITION_FIXTURE.workflow, 1_000)
const HOTFIX = definitionToSnapshot({ ...DEFINITION_FIXTURE.workflow, id: 'hotfix' }, 2_000)
const PAUSED = { ...SNAPSHOT, paused: true, sequence: 4, updated: 1_500 }

describe('InMemoryWorkflowSnapshotStore', () => {
	it('resolves `undefined` for an id it never stored', async () => {
		expect(await new InMemoryWorkflowSnapshotStore().get('release')).toBeUndefined()
	})

	it('stores each snapshot under its own id and reads back an equal deeply frozen copy', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		await store.set(SNAPSHOT)
		await store.set(HOTFIX)
		const read = await store.get('release')
		expect([read, await store.get('hotfix')]).toStrictEqual([SNAPSHOT, HOTFIX])
		expect([Object.isFrozen(read), Object.isFrozen(read?.phases[0]?.tasks)]).toStrictEqual([
			true,
			true,
		])
	})

	it('replaces the stored snapshot of the same id on `set`', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		await store.set(SNAPSHOT)
		await store.set(PAUSED)
		expect(await store.get('release')).toStrictEqual(PAUSED)
	})

	it('drops one snapshot on `delete` and resolves an absent id as a no-op', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		await store.set(SNAPSHOT)
		await store.set(HOTFIX)
		await store.delete('release')
		await expect(store.delete('release')).resolves.toBeUndefined()
		expect([await store.get('release'), await store.get('hotfix')]).toStrictEqual([
			undefined,
			HOTFIX,
		])
	})

	it('keeps the stored value unchanged when the caller edits the snapshot it passed', async () => {
		const store = new InMemoryWorkflowSnapshotStore()
		const draft = { ...SNAPSHOT, phases: [...SNAPSHOT.phases] }
		await store.set(draft)
		draft.phases.pop()
		const [first, second] = [await store.get('release'), await store.get('release')]
		expect(first).toStrictEqual(SNAPSHOT)
		expect(first === second).toBe(false)
	})

	it.each([
		['a missing name', { ...SNAPSHOT, name: undefined }],
		['an empty id', { ...SNAPSHOT, id: '' }],
		['an undeclared member', { ...SNAPSHOT, owner: 'writer-a' }],
		['a value that is not JSON data', { ...SNAPSHOT, created: Number.NaN }],
	])('rejects a snapshot carrying %s with `INVARIANT` and stores nothing', async (_, snapshot) => {
		const store = new InMemoryWorkflowSnapshotStore()
		const refused: unknown = Reflect.apply(store.set, store, [snapshot])
		await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		expect(await store.get('release')).toBeUndefined()
	})

	it.each([
		['an empty id', ''],
		['an id that is not a string', 42],
	])('rejects %s on `get` and `delete` with `INVARIANT`', async (_, id) => {
		const store = new InMemoryWorkflowSnapshotStore()
		const reading: unknown = Reflect.apply(store.get, store, [id])
		const deleting: unknown = Reflect.apply(store.delete, store, [id])
		await expect(reading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		await expect(deleting).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
	})
})
