import type { DriverInterface, StorageMember } from '@orkestrel/database'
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
import { createJSONDriver, createSQLiteDriver } from '@orkestrel/database/server'
import { waitForAbort } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterAll, describe, expect, it, onTestFinished } from 'vitest'
import { DEFINITION_FIXTURE } from '../../../setup.js'

const DRIVERS = [
	{ name: 'memory', open: (_path: string): DriverInterface => createInMemoryDriver() },
	{ name: 'json', open: (path: string): DriverInterface => createJSONDriver(`${path}.json`) },
	{
		name: 'sqlite',
		open: (path: string): DriverInterface => createSQLiteDriver({ path: `${path}.sqlite` }),
	},
]
const MEMBERS: readonly StorageMember[] = ['read', 'scan', 'records', 'stream', 'keys', 'aggregate']
const WORKFLOW = { id: 'release', name: 'Release' }
const PHASE = { id: 'build', name: 'Build', workflow: WORKFLOW }
const TASK = { id: 'compile', name: 'Compile', phase: PHASE }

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
const STARTED: WorkflowEntry = {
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
const COMPLETED: WorkflowEntry = {
	id: buildEntryId('release', 2),
	run: 'release',
	sequence: 2,
	event: 'complete',
	rule: 'taskLifecycle-2',
	owner: 'writer-a',
	timestamp: 1_002,
	path: ['build', 'compile'],
	result: {
		task: TASK,
		phase: PHASE,
		workflow: WORKFLOW,
		status: 'completed',
		result: { success: true, value: { files: ['ä.js', 'b😀.js'], nested: [[1.5, null, true]] } },
		timestamp: 1_002,
	},
}
const ADDED: WorkflowEntry = {
	id: buildEntryId('release', 3),
	run: 'release',
	sequence: 3,
	event: 'add',
	owner: 'writer-a',
	timestamp: 1_003,
	path: [],
	definition: { id: 'verify', name: 'Verify', tasks: [{ id: 'lint', name: 'Lint' }] },
	index: 1,
}
const UPDATED: WorkflowEntry = {
	id: buildEntryId('release', 4),
	run: 'release',
	sequence: 4,
	event: 'update',
	owner: 'writer-a',
	timestamp: 1_004,
	path: ['build', 'compile'],
	patch: { name: 'Compile again' },
}
const NINTH: WorkflowEntry = {
	id: buildEntryId('release', 9),
	run: 'release',
	sequence: 9,
	event: 'pause',
	owner: 'writer-b',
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
	owner: 'writer-c',
}
const CONFORMANCE: readonly WorkflowEntry[] = [
	OPENING,
	STARTED,
	COMPLETED,
	ADDED,
	UPDATED,
	NINTH,
	TENTH,
	HUNDREDTH,
]
const SEEDED = [
	{ run: 'release', count: 12 },
	{ run: 'beta', count: 30 },
	{ run: 'release:x', count: 7 },
].flatMap(({ run, count }) =>
	Array.from({ length: count }, (_, sequence) => {
		const entry: WorkflowEntry = {
			...NINTH,
			id: buildEntryId(run, sequence),
			run,
			sequence,
			timestamp: 1_000 + sequence,
		}
		return { id: entry.id, run, sequence, entry }
	}),
)

describe('DatabaseWorkflowJournalStore', () => {
	const scratch = createScratch({ prefix: 'wf-journal-' })
	afterAll(() => scratch.destroy())

	it.each(DRIVERS)(
		'admits exactly one of sixteen concurrent saves of one entry id on the $name driver and rejects the rest with `CLAIM`',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `claim-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			const settled = await Promise.allSettled(
				Array.from({ length: 16 }, (_, index) =>
					store.save({ ...OPENING, owner: `writer-${index}` }),
				),
			)
			const reasons = settled.flatMap((outcome) =>
				outcome.status === 'rejected' ? [outcome.reason] : [],
			)
			expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
			expect(
				reasons.map(
					(reason) =>
						isWorkflowError(reason) &&
						reason.code === 'CLAIM' &&
						isDatabaseError(reason.cause) &&
						reason.cause.code === 'CONFLICT',
				),
			).toEqual(Array.from({ length: 15 }, () => true))
			expect((await store.load('release')).map((entry) => entry.owner)).toEqual(['writer-0'])
		},
	)

	it.each(DRIVERS)(
		'counts sixteen winners when the same contention writes through `set` on the $name driver, the control of the claim count',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `control-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const entries = database.table('entries')
			const settled = await Promise.allSettled(
				Array.from({ length: 16 }, (_, index) =>
					entries.set({ id: OPENING.id, run: 'release', sequence: 0, entry: { owner: index } }),
				),
			)
			expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(16)
		},
	)

	it.each(DRIVERS)(
		'reads back every entry it saved, `owner` included, unchanged on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `conformance-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await Promise.all(CONFORMANCE.toReversed().map((entry) => store.save(entry)))
			const loaded = await store.load('release')
			expect(loaded).toEqual(CONFORMANCE)
			expect(loaded.map((entry) => entry.owner)).toEqual(CONFORMANCE.map((entry) => entry.owner))
		},
	)

	it.each(DRIVERS.slice(1))(
		'reads back every entry it saved unchanged across a reopen on the $name driver',
		async ({ name, open }) => {
			const path = join(scratch.path, `reopen-${name}`)
			const database = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await Promise.all(CONFORMANCE.map((entry) => store.save(entry)))
			await database.close()
			const reopened = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			onTestFinished(() => reopened.close())
			expect(
				await new DatabaseWorkflowJournalStore(reopened.table('entries')).load('release', 0),
			).toEqual(CONFORMANCE.slice(1))
		},
	)

	it.each(DRIVERS)(
		'lists entries in ascending sequence across the padded id boundary and excludes every entry up to `after` on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `order-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(HUNDREDTH)
			await store.save(NINTH)
			await store.save(NEIGHBOR)
			await store.save(OPENING)
			await store.save(TENTH)
			expect([
				(await store.load('release')).map((entry) => entry.sequence),
				(await store.load('release', 0)).map((entry) => entry.sequence),
				(await store.load('release', 9)).map((entry) => entry.sequence),
				(await store.load('release', 10)).map((entry) => entry.sequence),
				(await store.load('release', 100)).map((entry) => entry.sequence),
				(await store.load('release:x')).map((entry) => entry.owner),
				await store.load('absent'),
			]).toEqual([[0, 9, 10, 100], [9, 10, 100], [10, 100], [100], [], ['writer-c'], []])
		},
	)

	it.each(DRIVERS)(
		'drops only the named run on `remove` and every run on `clear`, each a no-op when empty, on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `remove-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await expect(store.remove('release')).resolves.toBeUndefined()
			await expect(store.clear()).resolves.toBeUndefined()
			await store.save(OPENING)
			await store.save(NINTH)
			await store.save(NEIGHBOR)
			await store.remove('release')
			const afterRemove = [await store.load('release'), await store.load('release:x')]
			await store.save(OPENING)
			await store.clear()
			expect(afterRemove).toEqual([[], [NEIGHBOR]])
			expect([await store.load('release'), await store.load('release:x')]).toEqual([[], []])
		},
	)

	it.each(
		DRIVERS.flatMap((driver) =>
			[
				{
					fault: 'an unknown event',
					row: { id: NINTH.id, run: 'release', sequence: 9, entry: { ...NINTH, event: 'resend' } },
				},
				{
					fault: 'a missing owner',
					row: {
						id: NINTH.id,
						run: 'release',
						sequence: 9,
						entry: Object.fromEntries(Object.entries(NINTH).filter(([key]) => key !== 'owner')),
					},
				},
				{
					fault: 'a sequence column that disagrees with its entry',
					row: { id: NINTH.id, run: 'release', sequence: 9, entry: TENTH },
				},
				{
					fault: 'an id column that disagrees with its entry',
					row: { id: 'release:9', run: 'release', sequence: 9, entry: NINTH },
				},
				{
					fault: 'a run column that disagrees with its entry',
					row: { id: NINTH.id, run: 'release', sequence: 9, entry: NEIGHBOR },
				},
			].map((planted) => ({ ...driver, ...planted })),
		),
	)(
		'rejects `load` with `RESTORE` when a row carries $fault on the $name driver',
		async ({ name, open, fault, row }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `corrupt-${name}-${fault.replaceAll(' ', '-')}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING)
			const clean = await store.load('release')
			await database.table('entries').set(row)
			expect(clean).toEqual([OPENING])
			await expect(store.load('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
			})
		},
	)

	it.each(DRIVERS.slice(0, 2))(
		'rejects `load` with `RESTORE`, keeping the database refusal as cause, when a key column fails the table contract on the $name driver',
		async ({ name, open }) => {
			const driver = open(join(scratch.path, `column-${name}`))
			const database = createDatabase({ driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING)
			await driver.write('entries', NINTH.id, {
				id: NINTH.id,
				run: 'release',
				sequence: 'nine',
				entry: NINTH,
			})
			await expect(store.load('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
				cause: expect.toSatisfy(
					(cause: unknown) => isDatabaseError(cause) && cause.code === 'DRIVER',
				),
			})
		},
	)

	it('rejects a save refused by a held write lock with `STORAGE`, keeping the retryable refusal as cause, and never `CLAIM`', async () => {
		const path = join(scratch.path, 'busy.sqlite')
		const holder = createDatabase({ driver: createSQLiteDriver({ path }), tables: WORKFLOW_TABLES })
		const waiter = createDatabase({ driver: createSQLiteDriver({ path }), tables: WORKFLOW_TABLES })
		onTestFinished(() => waiter.close())
		onTestFinished(() => holder.close())
		await holder.open()
		await waiter.open()
		const held = new AbortController()
		const release = new AbortController()
		const holding = holder.transaction(async (scope) => {
			await scope.table('entries').add({ id: 'lock', run: 'lock', sequence: 0, entry: {} })
			held.abort()
			await waitForAbort(release.signal)
		})
		await waitForAbort(held.signal)
		const store = new DatabaseWorkflowJournalStore(waiter.table('entries'))
		const refused = await store.save(OPENING).then(
			() => undefined,
			(error: unknown) => error,
		)
		release.abort()
		await holding
		expect(refused).toMatchObject({
			name: 'WorkflowError',
			code: 'STORAGE',
			cause: expect.toSatisfy(
				(cause: unknown) =>
					isDatabaseError(cause) && cause.code === 'DRIVER' && cause.context?.retryable === true,
			),
		})
		await expect(store.save(OPENING)).resolves.toBeUndefined()
		expect(await store.load('release')).toEqual([OPENING])
	})

	it.each(DRIVERS)(
		'rejects every method of a closed database with `STORAGE` and lets no database error escape on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `closed-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			await store.save(OPENING)
			await database.close()
			const refusals = await Promise.all(
				[store.save(NINTH), store.load('release'), store.remove('release'), store.clear()].map(
					(call) =>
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
			).toEqual([true, true, true, true])
			expect(refusals.filter((refusal) => isDatabaseError(refusal))).toEqual([])
		},
	)

	it('rejects a malformed entry with `INVARIANT` before any row is written', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowJournalStore(database.table('entries'))
		const refused: unknown = Reflect.apply(store.save, store, [{ ...NINTH, owner: '' }])
		await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		expect(await database.table('entries').records()).toEqual([])
	})

	it.each([
		['an empty run id', ''],
		['a run id that is not a string', 42],
	])('rejects %s on `load` and `remove` with `INVARIANT`', async (_, run) => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowJournalStore(database.table('entries'))
		const loading: unknown = Reflect.apply(store.load, store, [run])
		const removing: unknown = Reflect.apply(store.remove, store, [run])
		await expect(loading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		await expect(removing).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
	})

	it.each(DRIVERS.slice(0, 2))(
		'reads each row of the table once on the $name driver, which answers a range read over `scan`',
		async ({ name, open }) => {
			const recorder = new StorageRecorder(open(join(scratch.path, `bound-${name}`)))
			const database = createDatabase({ driver: recorder.driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			await database.table('entries').add(SEEDED)
			const store = new DatabaseWorkflowJournalStore(database.table('entries'))
			const { value, calls } = await recorder.measure(() => store.load('release', 4))
			expect(value.map((entry) => entry.sequence)).toEqual([5, 6, 7, 8, 9, 10, 11])
			expect(MEMBERS.map((member) => tallyCalls(calls, member).rows)).toEqual([
				0,
				SEEDED.length,
				0,
				0,
				0,
				0,
			])
		},
	)

	it('reads no row past the entries it returns on the SQLite driver, while a whole-table read counts every row', async () => {
		const recorder = new StorageRecorder(
			createSQLiteDriver({ path: join(scratch.path, 'bound.sqlite') }),
		)
		const database = createDatabase({ driver: recorder.driver, tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		await database.table('entries').add(SEEDED)
		const store = new DatabaseWorkflowJournalStore(database.table('entries'))
		const bounded = await recorder.measure(() => store.load('release', 4))
		const control = await recorder.measure(() => database.table('entries').records())
		const [rows, whole] = [bounded.calls, control.calls].map((calls) =>
			MEMBERS.reduce((sum, member) => sum + tallyCalls(calls, member).rows, 0),
		)
		expect(bounded.value.map((entry) => entry.sequence)).toEqual([5, 6, 7, 8, 9, 10, 11])
		expect(rows).toBeLessThanOrEqual(bounded.value.length + 1)
		expect(whole).toBe(SEEDED.length)
	})
})
