/** Describes one module specifier a module imports or re-exports. */
export interface ImportFinding {
	readonly specifier: string
	readonly typeOnly: boolean
	readonly reexport: boolean
}

/** Matches an `import` or `export` statement that names a module specifier, across lines. */
export const IMPORT_PATTERN = /^(import|export)\s+(type\s+)?[^;'"]*?\sfrom\s+['"]([^'"]+)['"]/gmu

/** Matches the host globals a host-independent module must not read. */
export const HOST_GLOBAL_PATTERN =
	/\b(?:setTimeout|setInterval|setImmediate|clearTimeout|queueMicrotask|performance|process|globalThis|window|document|navigator|crypto|fetch|Date)\b/gu

/** Matches a block comment, a line comment, or a quoted string, none of which holds code. */
export const INERT_PATTERN = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/gu

/**
 * Reads the module specifiers one module imports or re-exports.
 *
 * @param source - The text of one module.
 * @returns One finding per statement, in source order, with its type-only and re-export flags.
 */
export function scanImports(source: string): readonly ImportFinding[] {
	return [...source.matchAll(IMPORT_PATTERN)].map((match) => ({
		specifier: match[3] ?? '',
		typeOnly: match[2] !== undefined,
		reexport: match[1] === 'export',
	}))
}

/**
 * Reads the host globals one module references in code.
 *
 * @param source - The text of one module; comments and quoted strings are skipped, and template text is read.
 * @returns The referenced host global names, in source order, one entry per reference.
 */
export function scanHostGlobals(source: string): readonly string[] {
	return [...source.replace(INERT_PATTERN, ' ').matchAll(HOST_GLOBAL_PATTERN)].map(
		(match) => match[0],
	)
}
