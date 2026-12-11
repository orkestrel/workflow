import type { WorkflowEntry } from '@src/core'
import {
	buildEntryId,
	definitionToSnapshot,
	InMemoryWorkflowJournalStore,
	isWorkflowError,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { DEFINITION_FIXTURE, ENTRY_FIXTURE } from '../../../setup.js'

const OPENING_ENTRY: WorkflowEntry = {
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
const RESUME_ENTRY: WorkflowEntry = {
	...ENTRY_FIXTURE,
	id: buildEntryId('release', 10),
	sequence: 10,
	event: 'resume',
	timestamp: 1_010,
}
const LATE_ENTRY: WorkflowEntry = {
	...ENTRY_FIXTURE,
	id: buildEntryId('release', 100),
	sequence: 100,
	timestamp: 1_100,
}
const SUFFIXED_ENTRY: WorkflowEntry = {
	...ENTRY_FIXTURE,
	id: buildEntryId('release:x', 9),
	run: 'release:x',
	owner: 'writer-b',
}
const NUMBERED_ENTRY: WorkflowEntry = {
	...ENTRY_FIXTURE,
	id: buildEntryId('release:1', 9),
	run: 'release:1',
	owner: 'writer-c',
}
const CLAIM_WRITERS = 16

describe('InMemoryWorkflowJournalStore', () => {
	it('admits exactly 1 of 16 concurrent saves of one entry id and rejects the rest with a `CLAIM` error', async () => {
		const store = new InMemoryWorkflowJournalStore()
		const settled = await Promise.allSettled(
			[...Array(CLAIM_WRITERS).keys()].map((index) =>
				store.save({ ...OPENING_ENTRY, owner: `writer-${index}` }),
			),
		)
		const reasons = settled.flatMap((outcome) =>
			outcome.status === 'rejected' ? [outcome.reason] : [],
		)
		const winners = settled.flatMap((outcome, index) =>
			outcome.status === 'fulfilled' ? [`writer-${index}`] : [],
		)
		expect(winners).toHaveLength(1)
		expect(reasons).toHaveLength(CLAIM_WRITERS - 1)
		expect(reasons.every((reason) => isWorkflowError(reason) && reason.code === 'CLAIM')).toBe(true)
		expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual(winners)
	})

	it('rejects a save of a stored id with a `CLAIM` error naming the id after the first save settles', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING_ENTRY)
		await expect(store.save({ ...OPENING_ENTRY, owner: 'writer-b' })).rejects.toMatchObject({
			name: 'WorkflowError',
			code: 'CLAIM',
			context: { id: OPENING_ENTRY.id },
		})
		expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual(['writer-a'])
	})

	it('reads back the `owner` token that each entry was saved with', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING_ENTRY)
		await store.save({ ...ENTRY_FIXTURE, owner: 'writer-b' })
		expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual([
			'writer-a',
			'writer-b',
		])
	})

	it('lists entries in ascending sequence across the single-digit and double-digit boundary', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(LATE_ENTRY)
		await store.save(ENTRY_FIXTURE)
		await store.save(OPENING_ENTRY)
		await store.save(RESUME_ENTRY)
		const expected = [OPENING_ENTRY, ENTRY_FIXTURE, RESUME_ENTRY, LATE_ENTRY]
		const read = await store.load('release')
		expect(read).toEqual(expected)
		expect(read.map((entry) => Object.keys(entry))).toStrictEqual(
			expected.map((entry) => Object.keys(entry)),
		)
	})

	it('excludes every entry up to and including the `after` bound', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING_ENTRY)
		await store.save(ENTRY_FIXTURE)
		await store.save(RESUME_ENTRY)
		await store.save(LATE_ENTRY)
		expect([
			(await store.load('release', 0)).map((entry) => entry.sequence),
			(await store.load('release', 9)).map((entry) => entry.sequence),
			(await store.load('release', 10)).map((entry) => entry.sequence),
			(await store.load('release', 100)).map((entry) => entry.sequence),
		]).toStrictEqual([[9, 10, 100], [10, 100], [100], []])
	})

	it('reads no entry of another run, even one whose id extends the run id', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(ENTRY_FIXTURE)
		await store.save(SUFFIXED_ENTRY)
		await store.save(NUMBERED_ENTRY)
		expect([
			await store.load('release'),
			await store.load('release:x'),
			await store.load('release:1'),
			await store.load('absent'),
		]).toEqual([[ENTRY_FIXTURE], [SUFFIXED_ENTRY], [NUMBERED_ENTRY], []])
	})

	it('drops only the named run on a `remove` call, so the run id takes a fresh opening entry', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING_ENTRY)
		await store.save(SUFFIXED_ENTRY)
		await store.save(NUMBERED_ENTRY)
		await store.remove('release')
		expect([
			await store.load('release'),
			await store.load('release:x'),
			await store.load('release:1'),
		]).toEqual([[], [SUFFIXED_ENTRY], [NUMBERED_ENTRY]])
		await expect(store.save(OPENING_ENTRY)).resolves.toBeUndefined()
	})

	it('drops every run on a `clear` call', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await store.save(OPENING_ENTRY)
		await store.save(SUFFIXED_ENTRY)
		await store.clear()
		expect([await store.load('release'), await store.load('release:x')]).toStrictEqual([[], []])
	})

	it('resolves a `remove` call and a `clear` call as no-ops on an empty store', async () => {
		const store = new InMemoryWorkflowJournalStore()
		await expect(store.remove('release')).resolves.toBeUndefined()
		await expect(store.clear()).resolves.toBeUndefined()
		expect(await store.load('release')).toStrictEqual([])
	})

	it('returns deeply frozen copies, so a caller edit reaches no stored entry', async () => {
		const store = new InMemoryWorkflowJournalStore()
		const draft = { ...ENTRY_FIXTURE, path: Array.of<string>() }
		await store.save(draft)
		draft.path.push('build')
		const [first] = await store.load('release')
		const [second] = await store.load('release')
		expect(first).toEqual(ENTRY_FIXTURE)
		expect([Object.isFrozen(first), Object.isFrozen(first?.path), first === second]).toStrictEqual([
			true,
			true,
			false,
		])
	})

	it.each([
		['an unknown event', { ...ENTRY_FIXTURE, event: 'resend' }],
		['a missing owner', { ...ENTRY_FIXTURE, owner: undefined }],
		['an id that disagrees with its run and sequence', { ...ENTRY_FIXTURE, id: 'release:9' }],
		['an undeclared member', { ...ENTRY_FIXTURE, note: 'extra' }],
		['a value that is not JSON data', { ...ENTRY_FIXTURE, path: [Symbol('build')] }],
		['a `pause` event that targets a phase', { ...ENTRY_FIXTURE, path: ['build'] }],
	])(
		'rejects an entry carrying %s with an `INVARIANT` error and stores nothing',
		async (_, entry) => {
			const store = new InMemoryWorkflowJournalStore()
			const refused: unknown = Reflect.apply(store.save, store, [entry])
			await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
			expect(await store.load('release')).toStrictEqual([])
		},
	)

	it.each([
		['an empty run id', ''],
		['a run id that is not a string', 42],
	])(
		'rejects %s on a `load` call and a `remove` call with an `INVARIANT` error',
		async (_, run) => {
			const store = new InMemoryWorkflowJournalStore()
			const loading: unknown = Reflect.apply(store.load, store, [run])
			const removing: unknown = Reflect.apply(store.remove, store, [run])
			await expect(loading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
			await expect(removing).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		},
	)

	it.each([
		['a negative sequence', -1],
		['a fractional sequence', 1.5],
		['a sequence past the safe integers', Number.MAX_SAFE_INTEGER + 1],
		['a `NaN` sequence', Number.NaN],
	])('rejects an `after` bound of %s with an `INVARIANT` error', async (_, after) => {
		await expect(new InMemoryWorkflowJournalStore().load('release', after)).rejects.toMatchObject({
			name: 'WorkflowError',
			code: 'INVARIANT',
			context: { door: 'Journal store load', argument: 'after' },
		})
	})
})
