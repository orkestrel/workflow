import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { isWorkflowEntry, WORKFLOW_TABLES } from '@src/core'
import { arrayOf, isRecord, isString, objectOf } from '@orkestrel/contract'
import { createDatabase } from '@orkestrel/database'
import { createSQLiteDriver } from '@orkestrel/database/server'
import { createRecorder, waitForEvent } from '@orkestrel/test'
import { createScratch, terminateChild } from '@orkestrel/test/server'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, onTestFinished } from 'vitest'

const CLAIMANT_PATH = fileURLToPath(new URL('../../fixtures/claimant.ts', import.meta.url))
const CRASHER_PATH = fileURLToPath(new URL('../../fixtures/crasher.ts', import.meta.url))
// Enough processes to contend on every key, and enough keys that one lost claim surfaces.
const WRITER_COUNT = 4
const KEY_COUNT = 300
const READY_BUDGET_MS = 30_000
const EXIT_BUDGET_MS = 170_000
// A killed or restarted single-key writer exits in well under a second; the budget covers a contended full run.
const CRASH_BUDGET_MS = 30_000
const SUITE_TIMEOUT_MS = 180_000

const isReport = objectOf({
	owner: isString,
	outcomes: arrayOf(isString),
	refusals: isRecord,
	escaped: arrayOf(isString),
})

describe('cross-process journal claim', { timeout: SUITE_TIMEOUT_MS }, () => {
	const scratch = createScratch({ prefix: 'wf-claim-' })
	afterAll(() => scratch.destroy())

	it.each([
		{ mode: 'add', pattern: 'CLAIM,CLAIM,CLAIM,won', shared: false },
		{ mode: 'set', pattern: 'won,won,won,won', shared: true },
	])(
		'settles every key with the $pattern outcome pattern and stores, for each key, an owner that won it when the writers write through $mode calls over one SQLite file',
		async ({ mode, pattern, shared }) => {
			const path = join(scratch.path, `claim-${mode}.sqlite`)
			const schema = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			await schema.open()
			await schema.close()
			const writers: Array<{
				child: ChildProcessByStdio<Writable, Readable, null>
				exit: Promise<{ code: number | null; text: string }>
			}> = []
			for (const index of Array(WRITER_COUNT).keys()) {
				const child = spawn(
					process.execPath,
					[CLAIMANT_PATH, path, `writer-${index}`, String(KEY_COUNT), mode],
					{ stdio: ['pipe', 'pipe', 'inherit'] },
				)
				onTestFinished(() => terminateChild(child))
				child.stdout.setEncoding('utf8')
				const chunks = createRecorder<[string]>()
				child.stdout.on('data', chunks.handler)
				// A writer that exits before its ready line closes its input; the ready wait then fails on its budget and names that writer.
				child.stdin.on('error', () => undefined)
				const exit = waitForEvent(
					(listener: (code: number | null) => void) => {
						child.once('close', listener)
						return () => child.off('close', listener)
					},
					`the exit of writer-${index}`,
					{ budget: EXIT_BUDGET_MS },
				).then(([code]) => ({ code, text: chunks.calls.map(([chunk]) => chunk).join('') }))
				// SQLite refuses an open that overlaps another as busy, so writers open one at a time.
				await waitForEvent(
					(listener: (chunk: string) => void) => {
						child.stdout.once('data', listener)
						return () => child.stdout.off('data', listener)
					},
					`the ready line of writer-${index}`,
					{ budget: READY_BUDGET_MS },
				)
				writers.push({ child, exit })
			}
			writers.forEach(({ child }) => child.stdin.end('go\n'))
			const exits = await Promise.all(writers.map((writer) => writer.exit))
			const reports = exits.flatMap((exit) => {
				const report: unknown =
					exit.code === 0 ? JSON.parse(exit.text.trim().split('\n').at(-1) ?? 'null') : null
				return isReport(report) ? [report] : []
			})
			const reader = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => reader.close())
			const rows = await reader.table('entries').records()
			const patterns = new Set(
				[...Array(KEY_COUNT).keys()].map((key) =>
					reports
						.map((report) => report.outcomes[key])
						.toSorted()
						.join(','),
				),
			)
			const winners = new Map(
				[...Array(KEY_COUNT).keys()].map((key) => [
					`run-${key}`,
					reports.flatMap((report) => (report.outcomes[key] === 'won' ? [report.owner] : [])),
				]),
			)
			const sharedKeys = [...winners.values()].filter((owners) => owners.length > 1).length
			const strays = rows.filter(
				(row) =>
					!isWorkflowEntry(row.entry) || !(winners.get(row.run) ?? []).includes(row.entry.owner),
			).length
			expect(reports.map((report) => report.escaped)).toStrictEqual(Array(WRITER_COUNT).fill([]))
			expect({ mode, patterns: [...patterns], shared: sharedKeys > 0, strays }).toStrictEqual({
				mode,
				patterns: [pattern],
				shared,
				strays: 0,
			})
			expect(rows).toHaveLength(KEY_COUNT)
		},
	)
})

describe(
	'writer killed between a journal add and its return',
	{ timeout: SUITE_TIMEOUT_MS },
	() => {
		const scratch = createScratch({ prefix: 'wf-crash-' })
		afterAll(() => scratch.destroy())

		it('leaves the opening entry stored, refuses a restarted writer with a `CLAIM` code, and shows the same owner its own entry while another owner finds none', async () => {
			const path = join(scratch.path, 'crash.sqlite')
			const schema = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			await schema.open()
			await schema.close()
			const crasher = spawn(process.execPath, [CRASHER_PATH, path, 'writer-0', 'run-0'], {
				stdio: ['ignore', 'pipe', 'inherit'],
			})
			onTestFinished(() => terminateChild(crasher))
			crasher.stdout.setEncoding('utf8')
			const crashOutput = createRecorder<[string]>()
			crasher.stdout.on('data', crashOutput.handler)
			const [crashCode, signal] = await waitForEvent(
				(listener: (code: number | null, signal: NodeJS.Signals | null) => void) => {
					crasher.once('close', listener)
					return () => crasher.off('close', listener)
				},
				'the exit of the killed writer',
				{ budget: CRASH_BUDGET_MS },
			)
			const reader = createDatabase({
				driver: createSQLiteDriver({ path }),
				tables: WORKFLOW_TABLES,
			})
			onTestFinished(() => reader.close())
			const rows = await reader.table('entries').records()
			const expectedExit =
				process.platform === 'win32' ? { code: 1, signal: null } : { code: null, signal: 'SIGKILL' }
			expect({
				code: crashCode,
				signal,
				text: crashOutput.calls.map(([chunk]) => chunk).join(''),
			}).toStrictEqual({
				...expectedExit,
				text: 'writing\n',
			})
			expect(rows.map((row) => (isWorkflowEntry(row.entry) ? row.entry.owner : ''))).toStrictEqual([
				'writer-0',
			])
			const restarts: Array<{ code: number | null; text: string }> = []
			// SQLite refuses an open that overlaps another as busy, so the restarted writers run one at a time.
			for (const owner of ['writer-0', 'writer-1']) {
				const child = spawn(process.execPath, [CLAIMANT_PATH, path, owner, '1', 'add'], {
					stdio: ['pipe', 'pipe', 'inherit'],
				})
				onTestFinished(() => terminateChild(child))
				child.stdout.setEncoding('utf8')
				const output = createRecorder<[string]>()
				child.stdout.on('data', output.handler)
				// A writer that exits before it reads its input closes the pipe; the exit wait then reports that writer.
				child.stdin.on('error', () => undefined)
				child.stdin.end('go\n')
				const [code] = await waitForEvent(
					(listener: (code: number | null) => void) => {
						child.once('close', listener)
						return () => child.off('close', listener)
					},
					`the exit of the restarted ${owner}`,
					{ budget: CRASH_BUDGET_MS },
				)
				restarts.push({ code, text: output.calls.map(([chunk]) => chunk).join('') })
			}
			const reports = restarts.map((restart) => {
				const report: unknown =
					restart.code === 0 ? JSON.parse(restart.text.trim().split('\n').at(-1) ?? 'null') : null
				return isReport(report) ? { owner: report.owner, outcomes: report.outcomes } : report
			})
			expect(reports).toStrictEqual([
				{ owner: 'writer-0', outcomes: ['recognized'] },
				{ owner: 'writer-1', outcomes: ['CLAIM'] },
			])
		})
	},
)
