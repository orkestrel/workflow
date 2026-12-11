import type { DriverInterface } from '@orkestrel/database'
import { createInMemoryDriver } from '@orkestrel/database'
import { createJSONDriver, createSQLiteDriver } from '@orkestrel/database/server'

/** Describes one module specifier a module imports or re-exports. */
export interface ImportFinding {
	readonly specifier: string
	readonly typeOnly: boolean
	readonly reexported: boolean
}

/**
 * Matches one `import` or `export` statement that names a module specifier, across lines.
 *
 * @remarks
 * The binding clause stops at a line that opens another `import` or `export` statement, so a
 * declaration such as `export type Shape = Foo` never lends its `type` flag to the next statement.
 * The `from` clause is optional so a side-effect `import 'module'` statement reads as a finding.
 */
const IMPORT_PATTERN =
	/^(import|export)\s+(type\s+)?(?:(?:(?!^(?:import|export)\b)[^;'"])*?\sfrom\s+)?['"]([^'"]+)['"]/gmu

/** Matches the host globals a host-independent module must not read. */
const HOST_GLOBAL_PATTERN =
	/\b(?:setTimeout|setInterval|setImmediate|clearTimeout|queueMicrotask|performance|process|globalThis|window|document|navigator|crypto|fetch|Date)\b/gu

/**
 * Matches a template literal, a block comment, a line comment, or a quoted string, none of whose
 * text holds code.
 *
 * @remarks
 * The template alternative comes first so a comment marker or an apostrophe inside template text
 * never opens a comment or a string. An expression body holds at most one level of braces and no
 * nested template; text outside that shape reads as code.
 */
const INERT_PATTERN =
	/`(?:[^`\\$]|\\.|\$(?!\{)|\$\{(?:[^{}`]|\{[^{}`]*\})*\})*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/gu

/** Matches one `${...}` expression body inside a template literal. */
const EXPRESSION_PATTERN = /\$\{((?:[^{}`]|\{[^{}`]*\})*)\}/gu

/**
 * Reads the module specifiers one module imports or re-exports with a `from` clause or as a
 * side-effect statement.
 *
 * @remarks
 * A dynamic `import()` expression is outside the pattern and reads as no finding.
 *
 * @param source - The text of one module.
 * @returns One finding per statement, in source order, with its type-only and re-export flags.
 */
export function scanImports(source: string): readonly ImportFinding[] {
	return [...source.matchAll(IMPORT_PATTERN)].map((match) => ({
		specifier: match[3] ?? '',
		typeOnly: match[2] !== undefined,
		reexported: match[1] === 'export',
	}))
}

/**
 * Reads the host globals one module references in code.
 *
 * @param source - The text of one module; comments, quoted strings, and template text are skipped,
 * and the `${...}` expressions of a template are read.
 * @returns The referenced host global names, in source order, one entry per reference.
 */
export function scanHostGlobals(source: string): readonly string[] {
	const code = source.replace(INERT_PATTERN, (inert) =>
		inert.startsWith('`')
			? [...inert.matchAll(EXPRESSION_PATTERN)].map((match) => match[1] ?? '').join(' ')
			: ' ',
	)
	return [...code.matchAll(HOST_GLOBAL_PATTERN)].map((match) => match[0])
}

/** Describes one database driver a store case runs on: its name and its factory. */
export interface StoreDriver {
	readonly name: string
	/** Opens the driver over a scratch path stem; a file driver appends its own extension. */
	readonly open: (path: string) => DriverInterface
}

const MEMORY_DRIVER: StoreDriver = Object.freeze({
	name: 'memory',
	open: () => createInMemoryDriver(),
})

const JSON_DRIVER: StoreDriver = Object.freeze({
	name: 'json',
	open: (path: string) => createJSONDriver(`${path}.json`),
})

const SQLITE_DRIVER: StoreDriver = Object.freeze({
	name: 'sqlite',
	open: (path: string) => createSQLiteDriver({ path: `${path}.sqlite` }),
})

/**
 * Lists every database driver a store case runs on: the in-memory driver, the JSON file driver,
 * and the SQLite driver.
 *
 * @example
 * ```ts
 * it.each(STORE_DRIVERS)('stores a row on the $name driver', ({ open }) => {
 * 	const database = createDatabase({ driver: open(join(scratch.path, 'rows')), tables })
 * })
 * ```
 */
export const STORE_DRIVERS: readonly StoreDriver[] = Object.freeze([
	MEMORY_DRIVER,
	JSON_DRIVER,
	SQLITE_DRIVER,
])

/** Lists the drivers whose rows outlive a close and a reopen over the same path: JSON and SQLite. */
export const PERSISTENT_DRIVERS: readonly StoreDriver[] = Object.freeze([
	JSON_DRIVER,
	SQLITE_DRIVER,
])

/**
 * Lists the drivers that answer a ranged read by scanning every row of the table: the in-memory
 * driver and the JSON file driver. The SQLite driver answers it through its primary-key index.
 */
export const SCAN_DRIVERS: readonly StoreDriver[] = Object.freeze([MEMORY_DRIVER, JSON_DRIVER])

/**
 * Lists the drivers that store a raw driver write whose column value fails the declared column
 * type: the in-memory driver and the JSON file driver. The SQLite driver refuses that write, so a
 * case planting a column fault runs on these drivers only.
 */
export const UNTYPED_DRIVERS: readonly StoreDriver[] = Object.freeze([MEMORY_DRIVER, JSON_DRIVER])
