import { isWorkflowEntry, WORKFLOW_TABLES } from '@src/core'
import { arrayOf, isRecord, isString, objectOf } from '@orkestrel/contract'
import { createDatabase } from '@orkestrel/database'
import { createSQLiteDriver } from '@orkestrel/database/server'
import { createScratch } from '@orkestrel/test/server'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const CLAIMANT = fileURLToPath(new URL('../../fixtures/claimant.ts', import.meta.url))
// Enough processes to contend on every key, and enough keys that one lost claim surfaces.
const WRITERS = 4
const KEYS = 300

describe('cross-process journal claim', { timeout: 180_000 }, () => {
	const scratch = createScratch({ prefix: 'wf-claim-' })
	afterAll(() => scratch.destroy())

	it.each([
		{ mode: 'add', settled: 'CLAIM,CLAIM,CLAIM,won', doubled: false },
		{ mode: 'set', settled: 'won,won,won,won', doubled: true },
	])(
		'settles every key as $settled and stores one owner the writer that won it, when the writers write through $mode over one SQLite file',
		async ({ mode, settled, doubled }) => {
			const isReport = objectOf({
				owner: isString,
				outcomes: arrayOf(isString),
				refusals: isRecord,
				escaped: arrayOf(isString),
			})
			const path = join(scratch.path, `claim-${mode}.sqlite`)
			const schema = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			await schema.open()
			await schema.close()
			const writers: Array<{
				start: () => void
				closed: Promise<{ code: unknown; text: string }>
			}> = []
			for (let index = 0; index < WRITERS; index += 1) {
				const child = spawn(
					process.execPath,
					[CLAIMANT, path, `writer-${index}`, String(KEYS), mode],
					{ stdio: ['pipe', 'pipe', 'inherit'] },
				)
				child.stdout.setEncoding('utf8')
				const chunks: string[] = []
				child.stdout.on('data', (chunk: string) => chunks.push(chunk))
				// A writer that exits before the start line refuses that write; its exit code reports it.
				child.stdin.on('error', () => undefined)
				const closed = once(child, 'close').then(([code]: unknown[]) => ({
					code,
					text: chunks.join(''),
				}))
				// SQLite refuses an open that overlaps another as busy, so writers open one at a time.
				await Promise.race([once(child.stdout, 'data'), closed])
				writers.push({ start: () => child.stdin.end('go\n'), closed })
			}
			writers.forEach((writer) => writer.start())
			const exits = await Promise.all(writers.map((writer) => writer.closed))
			const reports = exits.flatMap((exit) => {
				const report: unknown =
					exit.code === 0 ? JSON.parse(exit.text.trim().split('\n').at(-1) ?? 'null') : null
				return isReport(report) ? [report] : []
			})
			const reader = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			const rows = await reader.table('entries').records()
			await reader.close()
			const patterns = new Set(
				Array.from({ length: KEYS }, (_, key) =>
					reports
						.map((report) => report.outcomes[key])
						.toSorted()
						.join(','),
				),
			)
			const winners = new Map(
				Array.from({ length: KEYS }, (_, key) => [
					`run-${key}`,
					reports.flatMap((report) => (report.outcomes[key] === 'won' ? [report.owner] : [])),
				]),
			)
			const doubles = [...winners.values()].filter((owners) => owners.length > 1).length
			const strays = rows.filter(
				(row) =>
					!isWorkflowEntry(row.entry) || !(winners.get(row.run) ?? []).includes(row.entry.owner),
			).length
			expect(reports.map((report) => report.escaped)).toEqual(
				Array.from({ length: WRITERS }, () => []),
			)
			expect({ mode, patterns: [...patterns], doubled: doubles > 0, strays }).toEqual({
				mode,
				patterns: [settled],
				doubled,
				strays: 0,
			})
			expect(rows).toHaveLength(KEYS)
		},
	)
})
