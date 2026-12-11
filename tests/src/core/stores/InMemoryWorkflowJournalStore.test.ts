import type { WorkflowEntry } from '@src/core'
import {
	buildEntryId,
	definitionToSnapshot,
	InMemoryWorkflowJournalStore,
	isWorkflowError,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { DEFINITION_FIXTURE } from '../../../setup.js'

const OPENING: WorkflowEntry = {
	id: buildEntryId('release', 0),
	run: 'release',
	sequence: 0,
	event: 'execute',
	rule: 'runAdmission-10',
	owner: 'writer-a',
	timestamp: 1_000,
	path: [],
	snapshot: definitionToSnapshot(DEFINITION_FIXTURE.workflow, 1_000),
}
const NINTH: WorkflowEntry = {
	id: buildEntryId('release', 9),
	run: 'release',
	sequence: 9,
	event: 'pause',
	owner: 'writer-a',
	timestamp: 1_009,
	path: [],
}
const TENTH: WorkflowEntry = {
	...NINTH,
	id: buildEntryId('release', 10),
	sequence: 10,
	event: 'resume',
	timestamp: 1_010,
}
const HUNDREDTH: WorkflowEntry = {
	...NINTH,
	id: buildEntryId('release', 100),
	sequence: 100,
	timestamp: 1_100,
}
const NEIGHBOR: WorkflowEntry = {
	...NINTH,
	id: buildEntryId('release:x', 9),
	run: 'release:x',
	owner: 'writer-b',
}

describe('InMemoryWorkflowJournalStore', () => {
	it('admits exactly one of sixteen concurrent saves of one entry id and rejects the rest with `CLAIM`', async () => {
		const store = new InMemoryWorkflowJournalStore()
		const settled = await Promise.allSettled(
			Array.from({ length: 16 }, (_, index) =>
				store.save({ ...OPENING, owner: `writer-${index}` }),
			),
		)
		const reasons = settled.flatMap((outcome) =>
			outcome.status === 'rejected' ? [outcome.reason] : [],
		)
		expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
		expect(reasons).toHaveLength(15)
		expect(reasons.every((reason) => isWorkflowError(reason) && reason.code === 'CLAIM')).toBe(true)
		expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual(['writer-0'])
	})

	it('rejects a save of a stored id with `CLAIM` after the first save settles, naming the id', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING)
		await expect(store.save({ ...OPENING, owner: 'writer-b' })).rejects.toMatchObject({
			name: 'WorkflowError',
			code: 'CLAIM',
			context: { id: OPENING.id },
		})
		expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual(['writer-a'])
	})

	it('reads back the `owner` token each entry was saved with', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING)
		await store.save({ ...NINTH, owner: 'writer-b' })
		expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual([
			'writer-a',
			'writer-b',
		])
	})

	it('lists entries in ascending sequence across the padded id boundary', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(HUNDREDTH)
		await store.save(NINTH)
		await store.save(OPENING)
		await store.save(TENTH)
		expect(await store.load('release')).toStrictEqual([OPENING, NINTH, TENTH, HUNDREDTH])
	})

	it('excludes every entry up to and including `after`', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING)
		await store.save(NINTH)
		await store.save(TENTH)
		await store.save(HUNDREDTH)
		expect([
			(await store.load('release', 0)).map((entry) => entry.sequence),
			(await store.load('release', 9)).map((entry) => entry.sequence),
			(await store.load('release', 10)).map((entry) => entry.sequence),
			(await store.load('release', 100)).map((entry) => entry.sequence),
		]).toStrictEqual([[9, 10, 100], [10, 100], [100], []])
	})

	it('reads no entry of another run, even one whose id shares the run prefix', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(NINTH)
		await store.save(NEIGHBOR)
		expect([
			await store.load('release'),
			await store.load('release:x'),
			await store.load('absent'),
		]).toStrictEqual([[NINTH], [NEIGHBOR], []])
	})

	it('drops only the named run on `remove`, so the run id takes a fresh opening entry', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING)
		await store.save(NEIGHBOR)
		await store.remove('release')
		expect([await store.load('release'), await store.load('release:x')]).toStrictEqual([
			[],
			[NEIGHBOR],
		])
		await expect(store.save(OPENING)).resolves.toBeUndefined()
	})

	it('drops every run on `clear`', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING)
		await store.save(NEIGHBOR)
		await store.clear()
		expect([await store.load('release'), await store.load('release:x')]).toStrictEqual([[], []])
	})

	it('resolves `remove` and `clear` as no-ops on an empty store', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await expect(store.remove('release')).resolves.toBeUndefined()
		await expect(store.clear()).resolves.toBeUndefined()
		expect(await store.load('release')).toStrictEqual([])
	})

	it('returns deeply frozen copies, so a caller edit reaches no stored entry', async () => {
		const store = new InMemoryWorkflowJournalStore()
		const draft = { ...NINTH, path: Array.of<string>() }
		await store.save(draft)
		draft.path.push('build')
		const [first] = await store.load('release')
		const [second] = await store.load('release')
		expect(first).toStrictEqual(NINTH)
		expect([Object.isFrozen(first), Object.isFrozen(first?.path), first === second]).toStrictEqual([
			true,
			true,
			false,
		])
	})

	it.each([
		['an unknown event', { ...NINTH, event: 'resend' }],
		['a missing owner', { ...NINTH, owner: undefined }],
		['an id that disagrees with its run and sequence', { ...NINTH, id: 'release:9' }],
		['an undeclared member', { ...NINTH, note: 'extra' }],
		['a value that is not JSON data', { ...NINTH, path: [Symbol('build')] }],
		['a `pause` event that targets a phase', { ...NINTH, path: ['build'] }],
	])('rejects an entry carrying %s with `INVARIANT` and stores nothing', async (_, entry) => {
		const store = new InMemoryWorkflowJournalStore()
		const refused: unknown = Reflect.apply(store.save, store, [entry])
		await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		expect(await store.load('release')).toStrictEqual([])
	})

	it.each([
		['an empty run id', ''],
		['a run id that is not a string', 42],
	])('rejects %s on `load` and `remove` with `INVARIANT`', async (_, run) => {
		const store = new InMemoryWorkflowJournalStore()
		const loading: unknown = Reflect.apply(store.load, store, [run])
		const removing: unknown = Reflect.apply(store.remove, store, [run])
		await expect(loading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		await expect(removing).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
	})

	it.each([
		['a negative sequence', -1],
		['a fractional sequence', 1.5],
		['a sequence past the safe integers', Number.MAX_SAFE_INTEGER + 1],
	])('rejects an `after` of %s with `INVARIANT`', async (_, after) => {
		await expect(new InMemoryWorkflowJournalStore().load('release', after)).rejects.toMatchObject({
			name: 'WorkflowError',
			code: 'INVARIANT',
		})
	})
})
