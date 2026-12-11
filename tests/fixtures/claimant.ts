// Runs one writer of the cross-process claim proof in tests/src/server/integration.test.ts.
// Arguments: the SQLite file path, the writer's owner token, the key count, and the write mode,
// `add` through the journal store or `set` through the table as the control. The writer prints
// `ready`, waits for one stdin line, writes one opening entry per key, and prints one JSON line.
// A write the database refuses as retryable leaves its outcome unknown, so the writer repeats it
// until the outcome is known; after a `CLAIM` refusal it reads the run to recognize its own entry.
import type { WorkflowEntry } from '../../src/core/index.ts'
import { registerHooks } from 'node:module'
import { createInterface } from 'node:readline'

// Core sources import each other by their emitted `.js` names; the child runs the `.ts` sources.
const SOURCES = new URL('../../src/', import.meta.url).href
registerHooks({
	resolve: (specifier, context, nextResolve) =>
		specifier.startsWith('.') &&
		specifier.endsWith('.js') &&
		context.parentURL?.startsWith(SOURCES) === true
			? nextResolve(`${specifier.slice(0, -3)}.ts`, context)
			: nextResolve(specifier, context),
})

// Bounds the repeats of one write, so a write that never settles reports `exhausted`.
const ATTEMPTS = 100_000
const [path = '', owner = '', count = '0', mode = 'add'] = process.argv.slice(2)
const { createDatabase, isDatabaseError } = await import('@orkestrel/database')
const { createSQLiteDriver } = await import('@orkestrel/database/server')
const {
	buildEntryId,
	createWorkflowStorage,
	definitionToSnapshot,
	isWorkflowError,
	WORKFLOW_TABLES,
} = await import('../../src/core/index.ts')

const database = createDatabase({ driver: createSQLiteDriver({ path }), tables: WORKFLOW_TABLES })
await database.open()
const { journal } = createWorkflowStorage({ database })
const entries = database.table('entries')
const lines = createInterface({ input: process.stdin })
const go = new Promise<void>((resolve) => lines.once('line', () => resolve()))
process.stdout.write('ready\n')
await go
lines.close()

const outcomes: string[] = []
const escaped: string[] = []
const retries: string[] = []
for (let key = 0; key < Number(count); key += 1) {
	const run = `run-${key}`
	const entry: WorkflowEntry = {
		id: buildEntryId(run, 0),
		run,
		sequence: 0,
		event: 'execute',
		owner,
		timestamp: key,
		path: [],
		snapshot: definitionToSnapshot({ id: run, name: 'Run', phases: [] }, key),
	}
	for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
		const write =
			mode === 'set' ? entries.set({ id: entry.id, run, sequence: 0, entry }) : journal.save(entry)
		const outcome = await write.then(
			() => 'won',
			async (error: unknown) => {
				if (isWorkflowError(error) && error.code === 'CLAIM') {
					const stored = await journal.load(run).catch(() => undefined)
					if (stored === undefined) return 'retry'
					return stored[0]?.owner === owner ? 'recognized' : 'CLAIM'
				}
				const cause: unknown = isWorkflowError(error) ? error.cause : error
				const known = isWorkflowError(error) || mode === 'set'
				if (known && isDatabaseError(cause) && cause.context?.retryable === true) {
					retries.push(isWorkflowError(error) ? error.code : cause.code)
					return 'retry'
				}
				escaped.push(String(error))
				return 'escaped'
			},
		)
		if (outcome !== 'retry') {
			outcomes.push(outcome)
			break
		}
	}
	if (outcomes.length === key) outcomes.push('exhausted')
}
await database.close()
const refusals = Object.groupBy(retries, (code) => code)
process.stdout.write(`${JSON.stringify({ owner, outcomes, refusals, escaped })}\n`)
