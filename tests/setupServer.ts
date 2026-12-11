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
