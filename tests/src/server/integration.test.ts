import { isWorkflowEntry, WORKFLOW_TABLES } from '@src/core'
import { arrayOf, isNumber, isString, objectOf } from '@orkestrel/contract'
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
		{ mode: 'add', doubled: false },
		{ mode: 'set', doubled: true },
	])(
		'stores one owner per key and counts a double winner exactly when the writers write through $mode over one SQLite file',
		async ({ mode, doubled }) => {
			const isReport = objectOf({
				owner: isString,
				outcomes: arrayOf(isString),
				retryable: isNumber,
				escaped: arrayOf(isString),
			})
			const path = join(scratch.path, `claim-${mode}.sqlite`)
			const schema = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			await schema.open()
			await schema.close()
			const writers = Array.from({ length: WRITERS }, (_, index) => {
				const child = spawn(
					process.execPath,
					[CLAIMANT, path, `writer-${index}`, String(KEYS), mode],
					{ stdio: ['pipe', 'pipe', 'inherit'] },
				)
				child.stdout.setEncoding('utf8')
				const chunks: string[] = []
				child.stdout.on('data', (chunk: string) => chunks.push(chunk))
				const ready = once(child.stdout, 'data')
				const closed = once(child, 'close').then(([code]: unknown[]) => ({
					code,
					text: chunks.join(''),
				}))
				return { child, ready, closed }
			})
			await Promise.all(writers.map((writer) => writer.ready))
			writers.forEach((writer) => writer.child.stdin.end('go\n'))
			const exits = await Promise.all(writers.map((writer) => writer.closed))
			const reports = exits.flatMap((exit) => {
				const report: unknown = JSON.parse(exit.text.trim().split('\n').at(-1) ?? 'null')
				return exit.code === 0 && isReport(report) ? [report] : []
			})
			const reader = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			const rows = await reader.table('entries').records()
			await reader.close()
			const winners = new Map(
				Array.from({ length: KEYS }, (_, key) => [
					`run-${key}`,
					reports.flatMap((report) => (report.outcomes[key] === 'won' ? [report.owner] : [])),
				]),
			)
			const claimed = [...winners.values()].filter((owners) => owners.length > 0).length
			const doubles = [...winners.values()].filter((owners) => owners.length > 1).length
			const strays = rows.filter(
				(row) =>
					!isWorkflowEntry(row.entry) || !(winners.get(row.run) ?? []).includes(row.entry.owner),
			).length
			expect(reports.map((report) => [report.outcomes.length, report.escaped])).toEqual(
				Array.from({ length: WRITERS }, () => [KEYS, []]),
			)
			expect({ mode, doubled: doubles > 0, strays, stored: rows.length }).toEqual({
				mode,
				doubled,
				strays: 0,
				stored: claimed,
			})
			expect(claimed).toBeGreaterThan(0)
		},
	)
})
