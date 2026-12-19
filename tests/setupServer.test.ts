import { integerShape, stringShape } from '@orkestrel/contract'
import { createDatabase, StorageRecorder, tallyCalls } from '@orkestrel/database'
import { createScratch } from '@orkestrel/test/server'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, onTestFinished } from 'vitest'
import {
	PERSISTENT_DRIVERS,
	scanHostGlobals,
	scanImports,
	SCAN_DRIVERS,
	STORE_DRIVERS,
	TLA_CASES,
	TLA_FIXTURES_DIRECTORY,
	UNTYPED_DRIVERS,
	WORKSPACE_ROOT,
} from './setupServer.js'

const ITEM_TABLES = {
	items: { id: stringShape({ min: 1 }), count: integerShape({ min: 0, max: 1_000 }) },
}
const ITEM_ROWS = Array.from({ length: 8 }, (_, count) => ({ id: `item:${count}`, count }))

describe('scanImports', () => {
	it('reports a value import with both flags false', () => {
		expect(scanImports("import { Queue } from '@orkestrel/queue'\n")).toStrictEqual([
			{ specifier: '@orkestrel/queue', typeOnly: false, reexported: false },
		])
	})

	it('reports a type-only import with its flag set', () => {
		expect(scanImports("import type { PoolOptions } from '@orkestrel/pool'\n")).toStrictEqual([
			{ specifier: '@orkestrel/pool', typeOnly: true, reexported: false },
		])
	})

	it('reports a re-export of a list, of everything, and of a type', () => {
		const source = [
			"export { Runner } from './Runner.js'",
			"export * from './types.js'",
			"export type { Shape } from './shapes.js'",
		].join('\n')
		expect(scanImports(source)).toStrictEqual([
			{ specifier: './Runner.js', typeOnly: false, reexported: true },
			{ specifier: './types.js', typeOnly: false, reexported: true },
			{ specifier: './shapes.js', typeOnly: true, reexported: true },
		])
	})

	it('reports a value re-export that follows an `export type` declaration as a value statement', () => {
		const source = "export type Shape = Foo\nexport * from '@orkestrel/queue'"
		expect(scanImports(source)).toStrictEqual([
			{ specifier: '@orkestrel/queue', typeOnly: false, reexported: true },
		])
	})

	it('reports a value import that follows an `export type` declaration as a plain import', () => {
		const source = "export type Shape = Foo\nimport { Queue } from '@orkestrel/queue'"
		expect(scanImports(source)).toStrictEqual([
			{ specifier: '@orkestrel/queue', typeOnly: false, reexported: false },
		])
	})

	it('reports a side-effect import that names no binding', () => {
		expect(scanImports("import '@orkestrel/queue'\n")).toStrictEqual([
			{ specifier: '@orkestrel/queue', typeOnly: false, reexported: false },
		])
	})

	it('reports a multi-line import once and keeps statement order', () => {
		const source =
			"import {\n\tAlpha,\n\tBeta,\n} from './pair.js'\nimport { Gamma } from 'gamma'\n"
		expect(scanImports(source).map((finding) => finding.specifier)).toStrictEqual([
			'./pair.js',
			'gamma',
		])
	})

	it('reports nothing for an export declaration that names no module', () => {
		expect(
			scanImports("export const SOURCE = 'from here'\nexport { SOURCE as ALIAS }\n"),
		).toStrictEqual([])
	})

	it('reports every planted forbidden import that a weakened pattern would miss', () => {
		const planted = [
			"import type { PoolOptions } from '@orkestrel/pool'",
			"import { Queue } from '@orkestrel/queue'",
			"export * from './Runner.js'",
		].join('\n')
		expect(scanImports(planted).map((finding) => finding.specifier)).toStrictEqual([
			'@orkestrel/pool',
			'@orkestrel/queue',
			'./Runner.js',
		])
	})
})

describe('scanHostGlobals', () => {
	it('reports a host global read in code, in source order', () => {
		expect(
			scanHostGlobals('const deadline = Date.now() + 5\nsetTimeout(() => undefined, 5)\n'),
		).toStrictEqual(['Date', 'setTimeout'])
	})

	it('skips a host global named in a line comment, a block comment, or a string', () => {
		const source = [
			'// Date is read by the caller',
			'/* setTimeout stays outside */',
			"const label = 'process starts'",
			'const note = "fetch later"',
			'const total = 1',
		].join('\n')
		expect(scanHostGlobals(source)).toStrictEqual([])
	})

	it('reports a host global after a string that holds a comment marker', () => {
		expect(scanHostGlobals("const url = 'a//b'\nconst now = Date.now()\n")).toStrictEqual(['Date'])
	})

	it('skips a name that only contains a host global as a part', () => {
		expect(
			scanHostGlobals('const dateOfBirth = updated + processed\nconst reprocess = mydocument\n'),
		).toStrictEqual([])
	})

	it('reports a host global read in a template expression that follows a comment marker', () => {
		expect(scanHostGlobals('const url = `http://${Date.now()}`\n')).toStrictEqual(['Date'])
	})

	it('reports a host global read in a template expression that follows an apostrophe', () => {
		expect(scanHostGlobals("const text = `it's ${Date.now()} ok's`\n")).toStrictEqual(['Date'])
	})

	it('skips a host global named in template text and reads a template expression body', () => {
		expect(
			scanHostGlobals('const text = `process ${setTimeout} done ${{ a: fetch }.a}`\n'),
		).toStrictEqual(['setTimeout', 'fetch'])
	})

	it('reports every planted host global that a weakened pattern would miss', () => {
		const planted = [
			'const a = globalThis',
			'const b = performance.now()',
			'queueMicrotask(() => undefined)',
			'void fetch',
		].join('\n')
		expect(scanHostGlobals(planted)).toStrictEqual([
			'globalThis',
			'performance',
			'queueMicrotask',
			'fetch',
		])
	})
})

describe('STORE_DRIVERS', () => {
	const scratch = createScratch({ prefix: 'setup-drivers-' })
	afterAll(() => scratch.destroy())

	it('lists the in-memory, JSON, and SQLite drivers in a frozen table, and names each subset from it', () => {
		expect(
			[STORE_DRIVERS, PERSISTENT_DRIVERS, SCAN_DRIVERS, UNTYPED_DRIVERS].map((table) =>
				table.map((driver) => driver.name),
			),
		).toStrictEqual([
			['memory', 'json', 'sqlite'],
			['json', 'sqlite'],
			['memory', 'json'],
			['memory', 'json'],
		])
		expect(
			[STORE_DRIVERS, PERSISTENT_DRIVERS, SCAN_DRIVERS, UNTYPED_DRIVERS].every((table) =>
				Object.isFrozen(table),
			),
		).toBe(true)
	})

	it.each(STORE_DRIVERS)(
		'opens a driver that stores and reads back a row on the $name driver',
		async ({ name, open }) => {
			const database = createDatabase({
				driver: open(join(scratch.path, `rows-${name}`)),
				tables: ITEM_TABLES,
			})
			onTestFinished(() => database.close())
			await database.table('items').add(ITEM_ROWS)
			expect(await database.table('items').get('item:3')).toStrictEqual({ id: 'item:3', count: 3 })
		},
	)
})

describe('PERSISTENT_DRIVERS', () => {
	const scratch = createScratch({ prefix: 'setup-persistent-' })
	afterAll(() => scratch.destroy())

	it.each(STORE_DRIVERS)(
		'keeps the rows across a close and a reopen on the $name driver exactly when the table lists it',
		async (driver) => {
			const path = join(scratch.path, `reopen-${driver.name}`)
			const database = createDatabase({ driver: driver.open(path), tables: ITEM_TABLES })
			await database.table('items').add(ITEM_ROWS)
			await database.close()
			const reopened = createDatabase({ driver: driver.open(path), tables: ITEM_TABLES })
			onTestFinished(() => reopened.close())
			const kept = (await reopened.table('items').keys()).length === ITEM_ROWS.length
			expect(kept).toBe(PERSISTENT_DRIVERS.includes(driver))
		},
	)
})

describe('SCAN_DRIVERS', () => {
	const scratch = createScratch({ prefix: 'setup-scan-' })
	afterAll(() => scratch.destroy())

	it.each(STORE_DRIVERS)(
		'scans every row for a ranged read on the $name driver exactly when the table lists it',
		async (driver) => {
			const recorder = new StorageRecorder(driver.open(join(scratch.path, `scan-${driver.name}`)))
			const database = createDatabase({ driver: recorder.driver, tables: ITEM_TABLES })
			onTestFinished(() => database.close())
			await database.table('items').add(ITEM_ROWS)
			const { value, calls } = await recorder.measure(() =>
				database.table('items').records({
					conditions: [{ column: 'id', operator: 'from', values: ['item:6'], connector: 'and' }],
				}),
			)
			expect(value.map((row) => row.id)).toStrictEqual(['item:6', 'item:7'])
			expect(tallyCalls(calls, 'scan').rows === ITEM_ROWS.length).toBe(
				SCAN_DRIVERS.includes(driver),
			)
		},
	)
})

describe('UNTYPED_DRIVERS', () => {
	const scratch = createScratch({ prefix: 'setup-untyped-' })
	afterAll(() => scratch.destroy())

	it.each(STORE_DRIVERS)(
		'stores a raw write whose column value fails its type on the $name driver exactly when the table lists it',
		async (driver) => {
			const storage = driver.open(join(scratch.path, `untyped-${driver.name}`))
			const database = createDatabase({ driver: storage, tables: ITEM_TABLES })
			onTestFinished(() => database.close())
			await database.open()
			const stored = await storage.write('items', 'item:9', { id: 'item:9', count: 'nine' }).then(
				() => true,
				() => false,
			)
			expect(stored).toBe(UNTYPED_DRIVERS.includes(driver))
		},
	)
})

describe('TLA_CASES', () => {
	it('exposes the workflow root, fixtures directory, and frozen TLA-ts case list', () => {
		expect(existsSync(WORKSPACE_ROOT)).toBe(true)
		expect(existsSync(TLA_FIXTURES_DIRECTORY)).toBe(true)
		expect(Object.isFrozen(TLA_CASES)).toBe(true)
		expect(TLA_CASES).toHaveLength(2)
		expect(TLA_CASES.every((entry) => entry.controls.length > 0)).toBe(true)
	})
})
