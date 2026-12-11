import type { DriverInterface } from '@orkestrel/database'
import {
	DatabaseWorkflowSnapshotStore,
	definitionToSnapshot,
	isWorkflowError,
	WORKFLOW_TABLES,
} from '@src/core'
import { createDatabase, createInMemoryDriver, isDatabaseError } from '@orkestrel/database'
import { createJSONDriver, createSQLiteDriver } from '@orkestrel/database/server'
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
const SNAPSHOT = definitionToSnapshot(
	{ ...DEFINITION_FIXTURE.workflow, description: 'Ships the build, ä 😀' },
	1_000,
)
const HOTFIX = definitionToSnapshot({ ...DEFINITION_FIXTURE.workflow, id: 'hotfix' }, 2_000)
const PAUSED = { ...SNAPSHOT, paused: true, sequence: 4, updated: 1_500 }

describe('DatabaseWorkflowSnapshotStore', () => {
	const scratch = createScratch({ prefix: 'wf-snapshots-' })
	afterAll(() => scratch.destroy())

	it.each(DRIVERS)(
		'keeps point access under each snapshot`s own id on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `point-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			const absent = await store.get('release')
			await store.set(SNAPSHOT)
			await store.set(HOTFIX)
			await store.set(PAUSED)
			const stored = [await store.get('release'), await store.get('hotfix')]
			await store.delete('hotfix')
			await expect(store.delete('hotfix')).resolves.toBeUndefined()
			expect([absent, ...stored, await store.get('hotfix')]).toEqual([
				undefined,
				PAUSED,
				HOTFIX,
				undefined,
			])
			expect((await database.table('snapshots').keys()).toSorted()).toEqual(['release'])
		},
	)

	it.each(DRIVERS)(
		'reads back the snapshot it stored unchanged and deeply frozen on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `conformance-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(SNAPSHOT)
			const read = await store.get('release')
			expect(read).toEqual(SNAPSHOT)
			expect([Object.isFrozen(read), Object.isFrozen(read?.phases[0]?.tasks)]).toEqual([true, true])
		},
	)

	it.each(DRIVERS.slice(1))(
		'reads back the snapshot it stored unchanged across a reopen on the $name driver',
		async ({ name, open }) => {
			const path = join(scratch.path, `reopen-${name}`)
			const database = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			await new DatabaseWorkflowSnapshotStore(database.table('snapshots')).set(SNAPSHOT)
			await database.close()
			const reopened = createDatabase({ driver: open(path), tables: WORKFLOW_TABLES })
			onTestFinished(() => reopened.close())
			expect(
				await new DatabaseWorkflowSnapshotStore(reopened.table('snapshots')).get('release'),
			).toEqual(SNAPSHOT)
		},
	)

	it.each(
		DRIVERS.flatMap((driver) =>
			[
				{
					fault: 'a snapshot missing its `paused` member',
					row: {
						id: 'release',
						snapshot: Object.fromEntries(
							Object.entries(SNAPSHOT).filter(([key]) => key !== 'paused'),
						),
					},
				},
				{
					fault: 'a snapshot whose own id differs from the key',
					row: { id: 'release', snapshot: HOTFIX },
				},
				{ fault: 'a snapshot that is no record', row: { id: 'release', snapshot: 'release' } },
			].map((planted) => ({ ...driver, ...planted })),
		),
	)(
		'rejects `get` with `RESTORE` when the row holds $fault on the $name driver',
		async ({ name, open, fault, row }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `corrupt-${name}-${fault.length}`)),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => database.close())
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(SNAPSHOT)
			const clean = await store.get('release')
			await database.table('snapshots').set(row)
			expect(clean).toEqual(SNAPSHOT)
			await expect(store.get('release')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
			})
		},
	)

	it.each(DRIVERS.slice(0, 2))(
		'rejects `get` with `RESTORE`, keeping the database refusal as cause, when the row fails the table contract on the $name driver',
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
				cause: expect.toSatisfy(
					(cause: unknown) => isDatabaseError(cause) && cause.code === 'DRIVER',
				),
			})
		},
	)

	it.each(DRIVERS)(
		'rejects every method of a closed database with `STORAGE` and lets no database error escape on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `closed-${name}`)),
				tables: WORKFLOW_TABLES,
			})
			const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
			await store.set(SNAPSHOT)
			await database.close()
			const refusals = await Promise.all(
				[store.get('release'), store.set(HOTFIX), store.delete('release')].map((call) =>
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
			).toEqual([true, true, true])
		},
	)

	it('rejects a malformed snapshot with `INVARIANT` before any row is written', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
		const refused: unknown = Reflect.apply(store.set, store, [{ ...SNAPSHOT, sequence: -1 }])
		await expect(refused).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		expect(await database.table('snapshots').records()).toEqual([])
	})

	it.each([
		['an empty id', ''],
		['an id that is not a string', 42],
	])('rejects %s on `get` and `delete` with `INVARIANT`', async (_, id) => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		onTestFinished(() => database.close())
		const store = new DatabaseWorkflowSnapshotStore(database.table('snapshots'))
		const reading: unknown = Reflect.apply(store.get, store, [id])
		const deleting: unknown = Reflect.apply(store.delete, store, [id])
		await expect(reading).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		await expect(deleting).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
	})
})
