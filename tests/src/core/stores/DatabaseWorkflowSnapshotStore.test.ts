import {
	DatabaseWorkflowSnapshotStore,
	definitionToSnapshot,
	isWorkflowError,
	WORKFLOW_TABLES,
} from '@src/core'
import {
	createDatabase,
	createInMemoryDriver,
	isDatabaseError,
	StorageRecorder,
} from '@orkestrel/database'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterAll, describe, expect, it, onTestFinished } from 'vitest'
import { DEFINITION_FIXTURE } from '../../../setup.js'
import { PERSISTENT_DRIVERS, STORE_DRIVERS, UNTYPED_DRIVERS } from '../../../setupServer.js'

const RELEASE_SNAPSHOT = definitionToSnapshot(
	{ ...DEFINITION_FIXTURE.workflow, description: 'Ships the build, ä 😀' },
	1_000,
)
const HOTFIX_SNAPSHOT = definitionToSnapshot(
	{ ...DEFINITION_FIXTURE.workflow, id: 'hotfix' },
	2_000,
)
const PAUSED_SNAPSHOT = { ...RELEASE_SNAPSHOT, paused: true, sequence: 4, updated: 1_500 }
const CORRUPT_ROWS = [
	{
		fault: 'missing-paused',
		title: 'a snapshot missing its `paused` member',
		row: {
			id: 'release',
			snapshot: Object.fromEntries(
				Object.entries(RELEASE_SNAPSHOT).filter(([key]) => key !== 'paused'),
			),
		},
	},
	{
		fault: 'foreign-id',
		title: 'a snapshot whose own id differs from the key',
		row: { id: 'release', snapshot: HOTFIX_SNAPSHOT },
	},
	{
		fault: 'no-record',
		title: 'a snapshot that is no record',
		row: { id: 'release', snapshot: 'release' },
	},
]

describe('DatabaseWorkflowSnapshotStore', () => {
	const scratch = createScratch({ prefix: 'wf-snapshots-' })
	afterAll(() => scratch.destroy())

	it.each(STORE_DRIVERS)(
		'keeps point access under the own id of each snapshot on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `point-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			const absent = await store.get('release')
			await store.set(RELEASE_SNAPSHOT)
			await store.set(HOTFIX_SNAPSHOT)
			await store.set(PAUSED_SNAPSHOT)
			const stored = [await store.get('release'), await store.get('hotfix')]
			await store.delete('hotfix')
			await expect(store.delete('hotfix')).resolves.toBeUndefined()
			expect([absent, ...stored, await store.get('hotfix')]).toEqual([
				undefined,
				PAUSED_SNAPSHOT,
				HOTFIX_SNAPSHOT,
				undefined,
			])
			expect((await database.table('snapshots').keys()).toSorted()).toStrictEqual(['release'])
		},
	)

	it.each(STORE_DRIVERS)(
		'reads back the snapshot it stored unchanged and deeply frozen on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `conformance-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(RELEASE_SNAPSHOT)
			const read = await store.get('release')
			expect(read).toEqual(RELEASE_SNAPSHOT)
			expect(Object.keys(read ?? {})).toStrictEqual(Object.keys(RELEASE_SNAPSHOT))
			expect([Object.isFrozen(read), Object.isFrozen(read?.phases[0]?.tasks)]).toStrictEqual([
				true,
				true,
			])
		},
	)

	it.each(STORE_DRIVERS)(
		'reads 1 row on a `get` call on the $name driver',
		async ({ name, open }) => {
			const recorder = new StorageRecorder(open(join(scratch.path, `bound-${name}`)))
			const database = createDatabase({ driver: recorder.driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(RELEASE_SNAPSHOT)
			await store.set(HOTFIX_SNAPSHOT)
			const { value, calls } = await recorder.measure(() => store.get('release'))
			expect(value).toEqual(RELEASE_SNAPSHOT)
			expect(calls.reduce((total, call) => total + call.rows, 0)).toBe(1)
		},
	)

	it.each(PERSISTENT_DRIVERS)(
		'reads back the snapshot it stored unchanged across a reopen on the $name driver',
		async ({ name, open }) => {
			const path = join(scratch.path, `reopen-${name}`)
			const database = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			await new DatabaseWorkflowSnapshotStore(database.table('snapshots')).set(RELEASE_SNAPSHOT)
			await database.close()
			const reopened = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			onTestFinished(() => reopened.close())
			expect(
				await new DatabaseWorkflowSnapshotStore(reopened.table('snapshots')).get('release'),
			).toEqual(RELEASE_SNAPSHOT)
		},
	)

	it.each(
		STORE_DRIVERS.flatMap((driver) => CORRUPT_ROWS.map((planted) => ({ ...driver, ...planted }))),
	)(
		'rejects a `get` call with a `RESTORE` error when the row holds $title on the $name driver',
		async ({ name, open, fault, row }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `corrupt-${name}-${fault}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(RELEASE_SNAPSHOT)
			const before = await store.get('release')
			await database.table('snapshots').set(row)
			expect(before).toEqual(RELEASE_SNAPSHOT)
			await expect(store.get('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
			})
		},
	)

	it.each(STORE_DRIVERS)(
		'names the snapshot column and the foreign id in the `RESTORE` error on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `mismatch-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await database.table('snapshots').set({ id: 'release', snapshot: HOTFIX_SNAPSHOT })
			await expect(store.get('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
				context: { key: 'release', column: 'snapshot', value: 'hotfix' },
			})
		},
	)

	it.each(UNTYPED_DRIVERS)(
		'rejects a `get` call with a `RESTORE` error keeping the database refusal as cause when the row fails the table contract on the $name driver',
		async ({ name, open }) => {
			const driver = open(join(scratch.path, `column-${name}`))
			const database = createDatabase({ driver, tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await database.open()
			await driver.write('snapshots', 'release', { id: 'release' })
			await expect(store.get('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
				context: { id: 'release' },
				cause: expect.toSatisfy(
					(cause: unknown) => isDatabaseError(cause) && cause.code === 'DRIVER',
				),
			})
		},
	)

	it.each(STORE_DRIVERS)(
		'rejects every method of a closed database with a `STORAGE` error and lets no database error out on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `closed-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(RELEASE_SNAPSHOT)
			await database.close()
			const refusals = await Promise.all(
				[store.get('release'), store.set(HOTFIX_SNAPSHOT), store.delete('release')].map((call) =>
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
			).toStrictEqual([true, true, true])
			expect(refusals.map((refusal) => isWorkflowError(refusal) && refusal.context)).toStrictEqual([
				{ operation: 'get', id: 'release' },
				{ operation: 'set', id: 'hotfix' },
				{ operation: 'delete', id: 'release' },
			])
		},
	)

	it('rejects a malformed snapshot with an `INVARIANT` error before any row is written', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
		const refused: unknown = Reflect.apply(store.set, store, [
			{ ...RELEASE_SNAPSHOT, sequence: -1 },
		])
		await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		expect(await database.table('snapshots').records()).toStrictEqual([])
	})

	it.each([
		['an empty id', ''],
		['an id that is not a string', 42],
	])('rejects %s on a `get` call and a `delete` call with an `INVARIANT` error', async (_, id) => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
		const reading: unknown = Reflect.apply(store.get, store, [id])
		const deleting: unknown = Reflect.apply(store.delete, store, [id])
		await expect(reading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		await expect(deleting).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
	})
})
