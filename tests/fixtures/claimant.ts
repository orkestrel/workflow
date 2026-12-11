// Runs one writer of the cross-process claim proof in tests/src/server/integration.test.ts.
// Arguments: the SQLite file path, the writer's owner token, the key count, and the write mode,
// `add` through the journal store or `set` through the table as the control. The writer prints
// `ready`, waits for one stdin line, writes one opening entry per key, and prints one JSON line.
// A write the database refuses as retryable leaves its outcome unknown, so the writer repeats it
// until the outcome is known; after a `CLAIM` refusal it reads the run to recognize its own entry.
import type { WorkflowEntry } from '../../src/core/index.ts'
import { retryUntil } from '@orkestrel/test'
import { once } from 'node:events'
import { registerHooks } from 'node:module'
import { createInterface } from 'node:readline'

// Core sources import each other by their emitted `.js` names; the child runs the `.ts` sources.
const SOURCE_ROOT = new URL('../../src/', import.meta.url).href
registerHooks({
	resolve: (specifier, context, nextResolve) =>
		specifier.startsWith('.') &&
		specifier.endsWith('.js') &&
		context.parentURL?.startsWith(SOURCE_ROOT) === true
			? nextResolve(`${specifier.slice(0, -3)}.ts`, context)
			: nextResolve(specifier, context),
})

// Bounds the repeats of one write, so a write that never settles reports `exhausted`.
const CLAIM_ATTEMPTS = 100_000
const BUDGET_MS = 60_000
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
const input = createInterface({ input: process.stdin })
process.stdout.write('ready\n')
await once(input, 'line')
input.close()

const outcomes: string[] = []
const escaped: string[] = []
const refusals: string[] = []
for (const key of Array(Number(count)).keys()) {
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
	const outcome = await retryUntil(
		`the claim of ${run}`,
		async () => {
			const write =
				mode === 'set'
					? entries.set({ id: entry.id, run, sequence: 0, entry })
					: journal.save(entry)
			const record = await write.then(
				() => ({ outcome: 'won', refusal: [], failure: [] }),
				async (error: unknown) => {
					if (isWorkflowError(error) && error.code === 'CLAIM') {
						const stored = await journal.load(run).catch(() => undefined)
						if (stored === undefined) return { outcome: 'retry', refusal: [], failure: [] }
						const recognized = stored[0]?.owner === owner
						return { outcome: recognized ? 'recognized' : 'CLAIM', refusal: [], failure: [] }
					}
					const cause: unknown = isWorkflowError(error) ? error.cause : error
					const known = isWorkflowError(error) || mode === 'set'
					if (known && isDatabaseError(cause) && cause.context?.retryable === true) {
						const code = isWorkflowError(error) ? error.code : cause.code
						return { outcome: 'retry', refusal: [code], failure: [] }
					}
					return { outcome: 'escaped', refusal: [], failure: [String(error)] }
				},
			)
			refusals.push(...record.refusal)
			escaped.push(...record.failure)
			return record.outcome
		},
		(settled) => settled !== 'retry',
		{ attempts: CLAIM_ATTEMPTS, budget: BUDGET_MS, interval: 0 },
	).catch(() => 'exhausted')
	outcomes.push(outcome)
}
await database.close()
process.stdout.write(
	`${JSON.stringify({ owner, outcomes, refusals: Object.groupBy(refusals, (code) => code), escaped })}\n`,
)
