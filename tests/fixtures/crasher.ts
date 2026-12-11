// Runs the killed writer of the crash proof in tests/src/server/integration.test.ts.
// Arguments: the SQLite file path, the writer's owner token, and the run id. The writer prints a
// `writing` line, saves the run's opening entry through the journal store, and sends itself a
// `SIGKILL` signal from the table's `write` event, which the table emits after the driver commits
// the row and before `add` returns; a `returned` line means the save settled before the kill.
import type { WorkflowEntry } from '../../src/core/index.ts'
import { registerHooks } from 'node:module'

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

const [path = '', owner = '', run = ''] = process.argv.slice(2)
const { createDatabase } = await import('@orkestrel/database')
const { createSQLiteDriver } = await import('@orkestrel/database/server')
const { buildEntryId, DatabaseWorkflowJournalStore, definitionToSnapshot, WORKFLOW_TABLES } =
	await import('../../src/core/index.ts')

const database = createDatabase({ driver: createSQLiteDriver({ path }), tables: WORKFLOW_TABLES })
await database.open()
const journal = new DatabaseWorkflowJournalStore(
	database.table('entries', { on: { write: () => process.kill(process.pid, 'SIGKILL') } }),
)
const entry: WorkflowEntry = {
	id: buildEntryId(run, 0),
	run,
	sequence: 0,
	event: 'execute',
	owner,
	timestamp: 0,
	path: [],
	snapshot: definitionToSnapshot({ id: run, name: 'Run', phases: [] }, 0),
}
process.stdout.write('writing\n')
await journal.save(entry)
process.stdout.write('returned\n')
