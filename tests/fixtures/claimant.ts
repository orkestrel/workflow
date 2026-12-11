// Runs one writer of the cross-process claim proof in tests/src/server/integration.test.ts.
// Arguments: the SQLite file path, the writer's owner token, the key count, and the write mode,
// `add` through the journal store or `set` through the table as the control. The writer prints
// `ready`, waits for one stdin line, writes one opening entry per key, and prints one JSON line.
import type { WorkflowEntry } from '../../src/core/index.ts'
import { registerHooks } from 'node:module'
import { createInterface } from 'node:readline'

// Core sources import each other by their emitted `.js` names; the child runs the `.ts` sources.
registerHooks({
	resolve: (specifier, context, nextResolve) =>
		specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')
			? nextResolve(`${specifier.slice(0, -3)}.ts`, context)
			: nextResolve(specifier, context),
})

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
const retryable: boolean[] = []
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
	try {
		await (mode === 'set'
			? entries.set({ id: entry.id, run, sequence: 0, entry })
			: journal.save(entry))
		outcomes.push('won')
	} catch (error) {
		const cause: unknown = isWorkflowError(error) ? error.cause : error
		retryable.push(isDatabaseError(cause) && cause.context?.retryable === true)
		const known = (mode === 'set' && isDatabaseError(error)) || isWorkflowError(error)
		outcomes.push(isWorkflowError(error) ? error.code : 'refused')
		if (!known) escaped.push(String(error))
	}
}
await database.close()
process.stdout.write(
	`${JSON.stringify({ owner, outcomes, retryable: retryable.filter(Boolean).length, escaped })}\n`,
)
