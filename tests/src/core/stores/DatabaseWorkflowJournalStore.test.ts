import type { StorageMember } from '@orkestrel/database'
import type { WorkflowEntry } from '@src/core'
import {
	buildEntryId,
	DatabaseWorkflowJournalStore,
	definitionToSnapshot,
	isWorkflowError,
	WORKFLOW_TABLES,
} from '@src/core'
import {
	createDatabase,
	createInMemoryDriver,
	isDatabaseError,
	StorageRecorder,
	tallyCalls,
} from '@orkestrel/database'
import { createSQLiteDriver } from '@orkestrel/database/server'
import { createRecorder, waitForCondition } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterAll, describe, expect, it, onTestFinished } from 'vitest'
import { DEFINITION_FIXTURE, ENTRY_FIXTURE } from '../../../setup.js'
import {
	PERSISTENT_DRIVERS,
	SCAN_DRIVERS,
	STORE_DRIVERS,
	UNTYPED_DRIVERS,
} from '../../../setupServer.js'

const READ_MEMBERS: readonly StorageMember[] = [
	'read',
	'scan',
	'records',
	'stream',
	'keys',
	'aggregate',
]
const WORKFLOW_CONTEXT = { id: 'release', name: 'Release' }
const PHASE_CONTEXT = { id: 'build', name: 'Build', workflow: WORKFLOW_CONTEXT }
const TASK_CONTEXT = { id: 'compile', name: 'Compile', phase: PHASE_CONTEXT }
const CLAIM_WRITERS = 16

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
const START_ENTRY: WorkflowEntry = {
	id: buildEntryId('release', 1),
	run: 'release',
	sequence: 1,
	event: 'start',
	rule: 'taskLifecycle-1',
	owner: 'writer-a',
	timestamp: 1_001,
	path: ['build', 'compile'],
	attempt: 1,
}
const COMPLETE_ENTRY: WorkflowEntry = {
	id: buildEntryId('release', 2),
	run: 'release',
	sequence: 2,
	event: 'complete',
	rule: 'taskLifecycle-2',
	owner: 'writer-a',
	timestamp: 1_002,
	path: ['build', 'compile'],
	result: {
		task: TASK_CONTEXT,
		phase: PHASE_CONTEXT,
		workflow: WORKFLOW_CONTEXT,
		status: 'completed',
		result: { success: true, value: { files: ['ä.js', 'b😀.js'], nested: [[1.5, null, true]] } },
		timestamp: 1_002,
	},
}
const ADD_ENTRY: WorkflowEntry = {
	id: buildEntryId('release', 3),
	run: 'release',
	sequence: 3,
	event: 'add',
	owner: 'writer-a',
	timestamp: 1_003,
	path: ['verify'],
	definition: { id: 'verify', name: 'Verify', tasks: [{ id: 'lint', name: 'Lint' }] },
	index: 1,
}
const UPDATE_ENTRY: WorkflowEntry = {
	id: buildEntryId('release', 4),
	run: 'release',
	sequence: 4,
	event: 'update',
	owner: 'writer-a',
	timestamp: 1_004,
	path: ['build', 'compile'],
	patch: { name: 'Compile again' },
}
const PAUSE_ENTRY: WorkflowEntry = { ...ENTRY_FIXTURE, owner: 'writer-b' }
const RESUME_ENTRY: WorkflowEntry = {
	...PAUSE_ENTRY,
	id: buildEntryId('release', 10),
	sequence: 10,
	event: 'resume',
	timestamp: 1_010,
}
const LATE_ENTRY: WorkflowEntry = {
	...PAUSE_ENTRY,
	id: buildEntryId('release', 100),
	sequence: 100,
	timestamp: 1_100,
}
const SUFFIXED_ENTRY: WorkflowEntry = {
	...PAUSE_ENTRY,
	id: buildEntryId('release:x', 9),
	run: 'release:x',
	owner: 'writer-c',
}
const NUMBERED_ENTRY: WorkflowEntry = {
	...PAUSE_ENTRY,
	id: buildEntryId('release:1', 9),
	run: 'release:1',
	owner: 'writer-d',
}
const CONFORMANCE_CASES: readonly WorkflowEntry[] = [
	OPENING_ENTRY,
	START_ENTRY,
	COMPLETE_ENTRY,
	ADD_ENTRY,
	UPDATE_ENTRY,
	PAUSE_ENTRY,
	RESUME_ENTRY,
	LATE_ENTRY,
]
const SEEDED_ROWS = [
	{ run: 'release', count: 12 },
	{ run: 'beta', count: 30 },
	{ run: 'release:x', count: 7 },
	{ run: 'release:1', count: 7 },
].flatMap(({ run, count }) =>
	[...Array(count).keys()].map((sequence) => {
		const entry: WorkflowEntry = {
			...PAUSE_ENTRY,
			id: buildEntryId(run, sequence),
			run,
			sequence,
			timestamp: 1_000 + sequence,
		}
		return { id: entry.id, run, sequence, entry }
	}),
)
const RELEASE_ROWS = SEEDED_ROWS.filter((row) => row.run === 'release')
const MALFORMED_ROWS = [
	{
		fault: 'unknown-event',
		title: 'an unknown event',
		row: { ...PAUSE_ENTRY, event: 'resend' },
	},
	{
		fault: 'missing-owner',
		title: 'a missing owner',
		row: Object.fromEntries(Object.entries(PAUSE_ENTRY).filter(([key]) => key !== 'owner')),
	},
]
const MISMATCHED_ROWS = [
	{
		column: 'sequence',
		row: { id: PAUSE_ENTRY.id, run: 'release', sequence: 10, entry: PAUSE_ENTRY },
		value: PAUSE_ENTRY.sequence,
	},
	{
		column: 'run',
		row: { id: NUMBERED_ENTRY.id, run: 'release', sequence: 9, entry: NUMBERED_ENTRY },
		value: NUMBERED_ENTRY.run,
	},
	{
		column: 'id',
		row: { id: buildEntryId('release', 8), run: 'release', sequence: 9, entry: PAUSE_ENTRY },
		value: PAUSE_ENTRY.id,
	},
]

describe('DatabaseWorkflowJournalStore', () => {
	const scratch = createScratch({ prefix: 'wf-journal-' })
	afterAll(() => scratch.destroy())

	it.each(STORE_DRIVERS)(
		'admits exactly 1 of 16 concurrent saves of one entry id on the $name driver and rejects the rest with a `CLAIM` error',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `claim-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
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
			expect(
				reasons.map(
					(reason) =>
						isWorkflowError(reason) &&
						reason.code === 'CLAIM' &&
						isDatabaseError(reason.cause) &&
						reason.cause.code === 'CONFLICT',
				),
			).toStrictEqual(Array(CLAIM_WRITERS - 1).fill(true))
			expect((await store.load('release')).map((entry) => entry.owner)).toStrictEqual(winners)
		},
	)

	it.each(STORE_DRIVERS)(
		'counts 16 winners when the same contention writes through a `set` call on the $name driver, the control of the claim count',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `control-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const entries = database.table('entries')
			const settled = await Promise.allSettled(
				[...Array(CLAIM_WRITERS).keys()].map((index) =>
					entries.set({
						id: OPENING_ENTRY.id,
						run: 'release',
						sequence: 0,
						entry: { owner: index },
					}),
				),
			)
			expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(
				CLAIM_WRITERS,
			)
		},
	)

	it.each(STORE_DRIVERS)(
		'rejects a root save inside a `database.transaction` call with a `STORAGE` error and a duplicate save with a `CLAIM` error on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `scope-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING_ENTRY)
			const duplicate = await store.save(OPENING_ENTRY).then(
				() => undefined,
				(error: unknown) => error,
			)
			const scoped = await database.transaction(async () =>
				store.save(START_ENTRY).then(
					() => undefined,
					(error: unknown) => error,
				),
			)
			expect(duplicate).toMatchObject({
				name: 'WorkflowError',
				code: 'CLAIM',
				cause: expect.toSatisfy(
					(cause: unknown) =>
						isDatabaseError(cause) &&
						cause.code === 'CONFLICT' &&
						cause.context?.duplicate === true,
				),
			})
			expect(scoped).toMatchObject({
				name: 'WorkflowError',
				code: 'STORAGE',
				cause: expect.toSatisfy(
					(cause: unknown) =>
						isDatabaseError(cause) &&
						cause.code === 'CONFLICT' &&
						cause.context?.duplicate === undefined,
				),
			})
			expect(await store.load('release')).toEqual([OPENING_ENTRY])
		},
	)

	it.each(STORE_DRIVERS)(
		'reads back every entry it saved, the `owner` token included, unchanged and deeply frozen on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `conformance-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await Promise.all(CONFORMANCE_CASES.toReversed().map((entry) => store.save(entry)))
			const loaded = await store.load('release')
			expect(loaded).toEqual(CONFORMANCE_CASES)
			expect(loaded.map((entry) => Object.keys(entry))).toStrictEqual(
				CONFORMANCE_CASES.map((entry) => Object.keys(entry)),
			)
			expect(loaded.map((entry) => entry.owner)).toStrictEqual(
				CONFORMANCE_CASES.map((entry) => entry.owner),
			)
			expect([
				Object.isFrozen(loaded),
				loaded.every((entry) => Object.isFrozen(entry) && Object.isFrozen(entry.path)),
			]).toStrictEqual([true, true])
		},
	)

	it.each(PERSISTENT_DRIVERS)(
		'reads back every entry it saved unchanged across a reopen on the $name driver',
		async ({ name, open }) => {
			const path = join(scratch.path, `reopen-${name}`)
			const database = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await Promise.all(CONFORMANCE_CASES.map((entry) => store.save(entry)))
			await database.close()
			const reopened = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			onTestFinished(() => reopened.close())
			expect(
				await new DatabaseWorkflowJournalStore(reopened.table('entries')).load('release', 0),
			).toEqual(CONFORMANCE_CASES.slice(1))
		},
	)

	it.each(STORE_DRIVERS)(
		'lists entries in ascending sequence across the single-digit and double-digit boundary and excludes every entry up to the `after` bound on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `order-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(LATE_ENTRY)
			await store.save(PAUSE_ENTRY)
			await store.save(SUFFIXED_ENTRY)
			await store.save(NUMBERED_ENTRY)
			await store.save(OPENING_ENTRY)
			await store.save(RESUME_ENTRY)
			expect([
				(await store.load('release')).map((entry) => entry.sequence),
				(await store.load('release', 0)).map((entry) => entry.sequence),
				(await store.load('release', 9)).map((entry) => entry.sequence),
				(await store.load('release', 10)).map((entry) => entry.sequence),
				(await store.load('release', 100)).map((entry) => entry.sequence),
				(await store.load('release:x')).map((entry) => entry.owner),
				(await store.load('release:1')).map((entry) => entry.owner),
				await store.load('absent'),
			]).toStrictEqual([
				[0, 9, 10, 100],
				[9, 10, 100],
				[10, 100],
				[100],
				[],
				['writer-c'],
				['writer-d'],
				[],
			])
		},
	)

	it.each(STORE_DRIVERS)(
		'drops only the named run on a `remove` call and every run on a `clear` call, each a no-op when empty, on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `remove-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await expect(store.remove('release')).resolves.toBeUndefined()
			await expect(store.clear()).resolves.toBeUndefined()
			await store.save(OPENING_ENTRY)
			await store.save(PAUSE_ENTRY)
			await store.save(SUFFIXED_ENTRY)
			await store.save(NUMBERED_ENTRY)
			await store.remove('release')
			const remaining = [
				await store.load('release'),
				await store.load('release:x'),
				await store.load('release:1'),
			]
			await store.save(OPENING_ENTRY)
			await store.clear()
			expect(remaining).toEqual([[], [SUFFIXED_ENTRY], [NUMBERED_ENTRY]])
			expect([await store.load('release'), await store.load('release:x')]).toStrictEqual([[], []])
		},
	)

	it.each(STORE_DRIVERS)(
		'reads no row value on a `remove` call and deletes the keys of the run and no other on the $name driver',
		async ({ name, open }) => {
			const recorder = new StorageRecorder(open(join(scratch.path, `remove-bound-${name}`)))
			const database = createDatabase({ driver: recorder.driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			await database.table('entries').add(SEEDED_ROWS)
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			const { calls } = await recorder.measure(() => store.remove('release'))
			expect([
				READ_MEMBERS.reduce((total, member) => total + tallyCalls(calls, member).rows, 0),
				tallyCalls(calls, 'delete').keys,
				(await database.table('entries').keys()).length,
			]).toStrictEqual([0, RELEASE_ROWS.length, SEEDED_ROWS.length - RELEASE_ROWS.length])
		},
	)

	it.each(UNTYPED_DRIVERS)(
		'drops a run holding a row the table contract refuses on a `remove` call, so the next `save` call of its sequence fulfils on the $name driver',
		async ({ name, open }) => {
			const driver = open(join(scratch.path, `remove-corrupt-${name}`))
			const database = createDatabase({ driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING_ENTRY)
			await store.save(NUMBERED_ENTRY)
			await driver.write('entries', PAUSE_ENTRY.id, {
				id: PAUSE_ENTRY.id,
				run: 'release',
				sequence: 'nine',
				entry: PAUSE_ENTRY,
			})
			await expect(store.load('release')).rejects.toMatchObject({ code: 'RESTORE' })
			await expect(store.remove('release')).resolves.toBeUndefined()
			await expect(store.save(PAUSE_ENTRY)).resolves.toBeUndefined()
			expect([await store.load('release'), await store.load('release:1')]).toEqual([
				[PAUSE_ENTRY],
				[NUMBERED_ENTRY],
			])
		},
	)

	it.each(
		STORE_DRIVERS.flatMap((driver) => MALFORMED_ROWS.map((planted) => ({ ...driver, ...planted }))),
	)(
		'rejects a `load` call with a `RESTORE` error when a row carries $title on the $name driver',
		async ({ name, open, fault, row }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `malformed-${name}-${fault}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING_ENTRY)
			const before = await store.load('release')
			await database
				.table('entries')
				.set({ id: PAUSE_ENTRY.id, run: 'release', sequence: 9, entry: row })
			expect(before).toEqual([OPENING_ENTRY])
			await expect(store.load('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
				message: 'Journal entry is malformed',
			})
		},
	)

	it.each(
		STORE_DRIVERS.flatMap((driver) =>
			MISMATCHED_ROWS.map((planted) => ({ ...driver, ...planted })),
		),
	)(
		'rejects a `load` call with a `RESTORE` error naming the $column column alone when only that column disagrees with its entry on the $name driver',
		async ({ name, open, column, row, value }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `mismatch-${name}-${column}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING_ENTRY)
			await database.table('entries').set(row)
			await expect(store.load('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
				context: { key: row.id, column, value },
			})
		},
	)

	it.each(UNTYPED_DRIVERS)(
		'rejects a `load` call with a `RESTORE` error keeping the database refusal as cause when a key column fails the table contract on the $name driver',
		async ({ name, open }) => {
			const driver = open(join(scratch.path, `column-${name}`))
			const database = createDatabase({ driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING_ENTRY)
			await driver.write('entries', PAUSE_ENTRY.id, {
				id: PAUSE_ENTRY.id,
				run: 'release',
				sequence: 'nine',
				entry: PAUSE_ENTRY,
			})
			await expect(store.load('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
				context: { id: 'release' },
				cause: expect.toSatisfy(
					(cause: unknown) => isDatabaseError(cause) && cause.code === 'DRIVER',
				),
			})
		},
	)

	it('rejects a save refused by a held write lock with a `STORAGE` error, keeping the retryable refusal as cause, and never with a `CLAIM` error', async () => {
		const path = join(scratch.path, 'busy.sqlite')
		const holder = createDatabase({ driver: createSQLiteDriver({ path }), tables: WORKFLOW_TABLES })
		const waiter = createDatabase({ driver: createSQLiteDriver({ path }), tables: WORKFLOW_TABLES })
		onTestFinished(() => waiter.close())
		onTestFinished(() => holder.close())
		await holder.open()
		await waiter.open()
		const held = createRecorder()
		const released = createRecorder()
		const holding = holder.transaction(async (scope) => {
			await scope.table('entries').add({ id: 'lock', run: 'lock', sequence: 0, entry: {} })
			held.handler()
			await waitForCondition('the refused save', () => released.count > 0, { budget: 10_000 })
		})
		await waitForCondition('the held write lock', () => held.count > 0, { budget: 10_000 })
		const store = new DatabaseWorkflowJournalStore(waiter.table('entries'))
		const refused = await store.save(OPENING_ENTRY).then(
			() => undefined,
			(error: unknown) => error,
		)
		released.handler()
		await holding
		expect(refused).toMatchObject({
			name: 'WorkflowError',
			code: 'STORAGE',
			cause: expect.toSatisfy(
				(cause: unknown) =>
					isDatabaseError(cause) && cause.code === 'DRIVER' && cause.context?.retryable === true,
			),
		})
		await expect(store.save(OPENING_ENTRY)).resolves.toBeUndefined()
		expect(await store.load('release')).toEqual([OPENING_ENTRY])
	})

	it.each(STORE_DRIVERS)(
		'rejects every method of a closed database with a `STORAGE` error and never with a raw database error on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `closed-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING_ENTRY)
			await database.close()
			const refusals = await Promise.all(
				[
					store.save(PAUSE_ENTRY),
					store.load('release'),
					store.remove('release'),
					store.clear(),
				].map((call) =>
					call.then(
						() => undefined,
						(error: unknown) => error,
					),
				),
			)
			expect(
				refusals.map(
					(refusal) =>
						isWorkflowError(refusal) &&
						refusal.code === 'STORAGE' &&
						isDatabaseError(refusal.cause) &&
						refusal.cause.code === 'CLOSED',
				),
			).toStrictEqual([true, true, true, true])
			expect(refusals.filter((refusal) => isDatabaseError(refusal))).toStrictEqual([])
		},
	)

	it('rejects a malformed entry with an `INVARIANT` error before any row is written', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowJournalStore(database.table('entries'))
		const refused: unknown = Reflect.apply(store.save, store, [{ ...PAUSE_ENTRY, owner: '' }])
		await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		expect(await database.table('entries').records()).toStrictEqual([])
	})

	it.each([
		['an empty run id', ''],
		['a run id that is not a string', 42],
	])(
		'rejects %s on a `load` call and a `remove` call with an `INVARIANT` error',
		async (_, run) => {
			const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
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
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowJournalStore(database.table('entries'))
		await expect(store.load('release', after)).rejects.toMatchObject({
			name: 'WorkflowError',
			code: 'INVARIANT',
			context: { door: 'Journal store load', argument: 'after' },
		})
	})

	it.each(SCAN_DRIVERS)(
		'reads each row of the table once on the $name driver, which answers a range read with a `scan` call',
		async ({ name, open }) => {
			const recorder = new StorageRecorder(open(join(scratch.path, `bound-${name}`)))
			const database = createDatabase({ driver: recorder.driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			await database.table('entries').add(SEEDED_ROWS)
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			const { value, calls } = await recorder.measure(() => store.load('release', 4))
			expect(value.map((entry) => entry.sequence)).toStrictEqual([5, 6, 7, 8, 9, 10, 11])
			expect(READ_MEMBERS.map((member) => tallyCalls(calls, member).rows)).toStrictEqual([
				0,
				SEEDED_ROWS.length,
				0,
				0,
				0,
				0,
			])
		},
	)

	it('reads exactly the rows it returns on the SQLite driver, while a whole-table read counts every row', async () => {
		const recorder = new StorageRecorder(
			createSQLiteDriver({ path: join(scratch.path, 'bound.sqlite') }),
		)
		const database = createDatabase({ driver: recorder.driver, tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		await database.table('entries').add(SEEDED_ROWS)
		const store = new DatabaseWorkflowJournalStore(database.table('entries'))
		const bounded = await recorder.measure(() => store.load('release', 4))
		const control = await recorder.measure(() => database.table('entries').records())
		const [read, whole] = [bounded.calls, control.calls].map((calls) =>
			READ_MEMBERS.reduce((total, member) => total + tallyCalls(calls, member).rows, 0),
		)
		expect(bounded.value.map((entry) => entry.sequence)).toStrictEqual([5, 6, 7, 8, 9, 10, 11])
		expect([read, whole]).toStrictEqual([bounded.value.length, SEEDED_ROWS.length])
	})
})
