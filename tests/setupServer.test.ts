import { describe, expect, it } from 'vitest'
import { scanHostGlobals, scanImports } from './setupServer.js'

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
