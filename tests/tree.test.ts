import type { LogicalDefinition } from '@orkestrel/reason'
import type { Matrix, MatrixDefinition } from '@orkestrel/test'
import { createNarrator, renderAccount } from '@orkestrel/interpret'
import {
	ADMISSION_SUBJECTS,
	ATTEMPT_SETTLEMENTS,
	createLifecycle,
	LIFECYCLE_EVENTS,
	LIFECYCLE_STATUSES,
	PRESENCE_SUBJECTS,
	RUN_ADMISSIONS,
	RUN_CLAIMS,
	RUN_READINESSES,
	SETTLEMENT_SUBJECTS,
	STATUS_DERIVATIONS,
	TASK_TRANSITIONS,
	TRANSITION_SUBJECTS,
} from '@src/core'
import { createLogicalReasoner, extractConclusions } from '@orkestrel/reason'
import {
	appendMatrixConflict,
	buildMatrixDefinition,
	collectMatrixOwed,
	dropMatrixRow,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixTransitions,
	scanMatrixUnlisted,
	traceMatrix,
} from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('lifecycle matrices', () => {
	const directory = new URL('./fixtures/matrices/', import.meta.url)
	const lifecycle = createLifecycle()

	describe('taskLifecycle', () => {
		const matrix = readMatrix(directory, 'taskLifecycle')
		const domain = LIFECYCLE_STATUSES.flatMap((from) =>
			LIFECYCLE_EVENTS.flatMap((event) =>
				[true, false].map((retryable) => ({ from, event, retryable })),
			),
		)
		const cases = domain.map((subject) => {
			const answer = lifecycle.transition(subject)
			return {
				subject: { ...subject, retryable: subject.retryable ? 'yes' : 'no' },
				observed: { to: answer.to, decision: answer.accepted ? 'accepted' : 'refused' },
				rule: answer.rule,
			}
		})

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'taskLifecycle-1', 'to', 'stopped')),
			).not.toStrictEqual([])
		})

		it('answers each of the 60 subjects once with the outcome of its row', () => {
			expect(TRANSITION_SUBJECTS).toHaveLength(60)
			expect(TRANSITION_SUBJECTS).toEqual(expect.arrayContaining(domain))
			expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, cases, 'today')).toStrictEqual([])
			expect(
				scanMatrixCases(
					matrix,
					cases.map((entry, index) =>
						index === 0 ? { ...entry, observed: { ...entry.observed, to: 'failed' } } : entry,
					),
					'ruled',
				),
			).toHaveLength(1)
		})

		it('cites the one row each subject matches', () => {
			const citations = cases.map((entry) => ({
				rows: traceMatrix(matrix, entry.subject, 'ruled').matched.map((row) => row.id),
				rule: entry.rule,
			}))
			expect(citations.filter((citation) => citation.rows.join() !== citation.rule)).toStrictEqual(
				[],
			)
			expect(
				citations.filter((citation) => citation.rows.join() !== 'taskLifecycle-1'),
			).toHaveLength(58)
		})

		it('holds a complete, deterministic, terminal-closed machine reachable from pending', () => {
			const options = {
				states: LIFECYCLE_STATUSES,
				events: LIFECYCLE_EVENTS,
				initial: ['pending'],
				terminal: ['completed', 'failed', 'skipped', 'stopped'],
				guards: [{ retryable: 'yes' }, { retryable: 'no' }],
			}
			expect(scanMatrixTransitions(matrix, options)).toStrictEqual([])
			expect(scanMatrixTransitions(matrix, { ...options, time: 'today' })).toStrictEqual([])
			expect(
				scanMatrixTransitions(dropMatrixRow(matrix, 'taskLifecycle-1'), options),
			).not.toStrictEqual([])
		})

		it('lists every status and event of the catalogs', () => {
			expect([
				...scanMatrixUnlisted(matrix, 'from', LIFECYCLE_STATUSES),
				...scanMatrixUnlisted(matrix, 'event', LIFECYCLE_EVENTS),
				...scanMatrixUnlisted(matrix, 'retryable', ['yes', 'no']),
			]).toStrictEqual([])
			expect(scanMatrixUnlisted(matrix, 'from', [...LIFECYCLE_STATUSES, 'paused'])).toHaveLength(1)
		})

		it('leaves no row idle over the domain', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'today')).toStrictEqual([])
			expect(
				scanMatrixIdle(
					matrix,
					subjects.filter((subject) => subject.from !== 'stopped'),
					'ruled',
				),
			).toHaveLength(5)
		})
	})

	describe('statusDerivation', () => {
		const matrix = readMatrix(directory, 'statusDerivation')
		const flags = [true, false]
		const phases = flags.flatMap((started) =>
			flags.flatMap((open) =>
				flags.flatMap((failed) =>
					flags.flatMap((stopped) =>
						flags.map((completed) => ({
							level: 'phase' as const,
							started,
							open,
							failed,
							stopped,
							completed,
						})),
					),
				),
			),
		)
		const workflows = flags.flatMap((halted) =>
			flags.flatMap((started) =>
				flags.flatMap((open) =>
					flags.flatMap((stopped) =>
						flags.map((completed) => ({
							level: 'workflow' as const,
							halted,
							started,
							open,
							stopped,
							completed,
						})),
					),
				),
			),
		)
		const cases = [...phases, ...workflows].map((presence) => {
			const answer = lifecycle.derive(presence)
			return {
				subject: Object.fromEntries(
					Object.entries(presence).map(([key, value]) => [
						key,
						value === true ? 'yes' : value === false ? 'no' : value,
					]),
				),
				observed: { status: answer.status },
				rule: answer.rule,
			}
		})

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'statusDerivation-1', 'status', 'running')),
			).not.toStrictEqual([])
		})

		it('answers each of the 64 subjects once with the outcome of its row', () => {
			expect(PRESENCE_SUBJECTS).toHaveLength(64)
			expect(PRESENCE_SUBJECTS).toEqual(expect.arrayContaining([...phases, ...workflows]))
			expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, cases, 'today')).toStrictEqual([])
			expect(
				scanMatrixCases(
					matrix,
					cases.map((entry, index) =>
						index === 0 ? { ...entry, observed: { status: 'stopped' } } : entry,
					),
					'today',
				),
			).toHaveLength(1)
		})

		it('cites the one row each subject matches', () => {
			expect(
				cases.filter(
					(entry) =>
						traceMatrix(matrix, entry.subject, 'ruled')
							.matched.map((row) => row.id)
							.join() !== entry.rule,
				),
			).toStrictEqual([])
		})

		it('lists both levels and leaves no row idle over the domain', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect(scanMatrixUnlisted(matrix, 'level', ['phase', 'workflow'])).toStrictEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'today')).toStrictEqual([])
			expect(
				scanMatrixIdle(
					matrix,
					subjects.filter((subject) => subject.level === 'phase'),
					'today',
				),
			).toHaveLength(6)
		})
	})

	describe('runAdmission', () => {
		const matrix = readMatrix(directory, 'runAdmission')
		const domain = RUN_READINESSES.flatMap((tree) =>
			[true, false].flatMap((valid) =>
				RUN_CLAIMS.flatMap((claim) =>
					[true, false].map((aborted) => ({ tree, valid, claim, aborted })),
				),
			),
		)
		const cases = domain.map((subject) => {
			const answer = lifecycle.admit(subject)
			return {
				subject: {
					...subject,
					valid: subject.valid ? 'yes' : 'no',
					aborted: subject.aborted ? 'yes' : 'no',
				},
				observed: {
					admitted: answer.admitted ? 'yes' : 'no',
					stopped: answer.stopped ? 'yes' : 'no',
					...(answer.code === undefined ? {} : { code: answer.code }),
				},
				rule: answer.rule,
			}
		})

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'runAdmission-10', 'stopped', 'yes')),
			).not.toStrictEqual([])
		})

		it('answers each of the 72 subjects once with the outcome of its row', () => {
			expect(ADMISSION_SUBJECTS).toHaveLength(72)
			expect(ADMISSION_SUBJECTS).toEqual(expect.arrayContaining(domain))
			expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, cases, 'today')).toStrictEqual([])
			expect(
				scanMatrixCases(
					matrix,
					cases.map((entry, index) =>
						index === 0 ? { ...entry, observed: { ...entry.observed, admitted: 'no' } } : entry,
					),
					'ruled',
				),
			).toHaveLength(1)
		})

		it('cites the one row each subject matches', () => {
			expect(
				cases.filter(
					(entry) =>
						traceMatrix(matrix, entry.subject, 'ruled')
							.matched.map((row) => row.id)
							.join() !== entry.rule,
				),
			).toStrictEqual([])
		})

		it('lists every readiness and claim and leaves no row idle', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect([
				...scanMatrixUnlisted(matrix, 'tree', RUN_READINESSES),
				...scanMatrixUnlisted(matrix, 'claim', RUN_CLAIMS),
			]).toStrictEqual([])
			expect(scanMatrixUnlisted(matrix, 'claim', [...RUN_CLAIMS, 'stale'])).toHaveLength(1)
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])
			expect(
				scanMatrixIdle(
					matrix,
					subjects.filter((subject) => subject.claim !== 'unknown'),
					'ruled',
				),
			).toHaveLength(1)
		})
	})

	describe('attemptSettlement', () => {
		const matrix = readMatrix(directory, 'attemptSettlement')
		const flags = [true, false]
		const domain = flags.flatMap((aborted) =>
			flags.flatMap((expired) =>
				flags.flatMap((rejected) =>
					flags.map((retryable) => ({ aborted, expired, rejected, retryable })),
				),
			),
		)
		const cases = domain.map((subject) => {
			const answer = lifecycle.settle(subject)
			return {
				subject: Object.fromEntries(
					Object.entries(subject).map(([key, value]) => [key, value ? 'yes' : 'no']),
				),
				observed: {
					event: answer.event,
					...(answer.origin === undefined ? {} : { origin: answer.origin }),
				},
				rule: answer.rule,
			}
		})

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'attemptSettlement-6', 'event', 'stop')),
			).not.toStrictEqual([])
		})

		it('answers each of the 16 subjects once with the outcome of its row', () => {
			expect(SETTLEMENT_SUBJECTS).toHaveLength(16)
			expect(SETTLEMENT_SUBJECTS).toEqual(expect.arrayContaining(domain))
			expect(scanMatrixCases(matrix, cases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, cases, 'today')).toStrictEqual([])
			expect(
				scanMatrixCases(
					matrix,
					cases.map((entry, index) =>
						index === 0 ? { ...entry, observed: { event: 'fail', origin: 'handler' } } : entry,
					),
					'ruled',
				),
			).not.toStrictEqual([])
		})

		it('cites the one row each subject matches', () => {
			expect(
				cases.filter(
					(entry) =>
						traceMatrix(matrix, entry.subject, 'ruled')
							.matched.map((row) => row.id)
							.join() !== entry.rule,
				),
			).toStrictEqual([])
		})

		it('lists both flag values and leaves no row idle', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect(
				['aborted', 'expired', 'rejected', 'retryable'].flatMap((column) =>
					scanMatrixUnlisted(matrix, column, ['yes', 'no']),
				),
			).toStrictEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toStrictEqual([])
			expect(
				scanMatrixIdle(
					matrix,
					subjects.filter((subject) => subject.aborted === 'yes'),
					'ruled',
				),
			).toHaveLength(5)
		})
	})

	it('holds each table rule for rule equal to its matrix in ids, premises, and conclusions', () => {
		const pairs: Array<[LogicalDefinition, Matrix]> = [
			[TASK_TRANSITIONS, readMatrix(directory, 'taskLifecycle')],
			[STATUS_DERIVATIONS, readMatrix(directory, 'statusDerivation')],
			[RUN_ADMISSIONS, readMatrix(directory, 'runAdmission')],
			[ATTEMPT_SETTLEMENTS, readMatrix(directory, 'attemptSettlement')],
			[
				{
					...ATTEMPT_SETTLEMENTS,
					rules: ATTEMPT_SETTLEMENTS.rules.map((rule) =>
						rule.id === 'attemptSettlement-2'
							? { ...rule, premises: rule.premises.slice(1) }
							: rule,
					),
				},
				readMatrix(directory, 'attemptSettlement'),
			],
		]
		const readings = pairs.map(([table, matrix]) => {
			const bridge: MatrixDefinition = buildMatrixDefinition(matrix, 'ruled')
			return [
				[
					table.id,
					table.rules.map((rule) => [
						rule.id,
						rule.premises.map((premise) =>
							premise.form === 'atom'
								? [
										premise.check.field,
										premise.check.operator,
										premise.check.value === true
											? 'yes'
											: premise.check.value === false
												? 'no'
												: premise.check.value,
									]
								: [premise.form],
						),
						extractConclusions(rule.conclusion),
					]),
				],
				[
					matrix.scope,
					bridge.rules.map((rule) => [
						rule.id,
						rule.premises.map((premise) => [
							premise.check.field,
							premise.check.operator,
							premise.check.value,
						]),
						extractConclusions(rule.conclusion),
					]),
				],
			]
		})
		expect(
			readings.map(([table, bridge]) => JSON.stringify(table) === JSON.stringify(bridge)),
		).toStrictEqual([true, true, true, true, false])
	})

	it('owes no row to any unit', () => {
		const matrices = ['taskLifecycle', 'statusDerivation', 'runAdmission', 'attemptSettlement'].map(
			(scope) => readMatrix(directory, scope),
		)
		expect(collectMatrixOwed(matrices)).toStrictEqual([])
	})
})

describe('lifecycle import set', () => {
	const source = new URL('../src/core/', import.meta.url)
	const logic = [
		'Lifecycle.ts',
		'constants.ts',
		'helpers.ts',
		'validators.ts',
		'errors.ts',
		'types.ts',
	]
	const allowed = ['@orkestrel/contract', '@orkestrel/emitter', '@orkestrel/reason']
	const IMPORT = /^import\s+(type\s+)?[^;]*?\sfrom\s+'([^']+)'/gmu
	const HOST =
		/\b(?:setTimeout|setInterval|setImmediate|clearTimeout|queueMicrotask|performance|process|globalThis|window|document|navigator|crypto|fetch|Date)\b/gu

	it('imports only contract, emitter, and reason at runtime and stays inside the logic modules', () => {
		const real = logic.map((path) => ({ path, text: readFileSync(new URL(path, source), 'utf8') }))
		const planted = [
			{
				path: 'planted.ts',
				text: "import type { PoolOptions } from '@orkestrel/pool'\nimport { Queue } from '@orkestrel/queue'\nimport { Runner } from './Runner.js'\n",
			},
		]
		const [findings, control] = [real, planted].map((entries) =>
			entries.flatMap((entry) =>
				[...entry.text.matchAll(IMPORT)].flatMap((match) => {
					const specifier = match[2] ?? ''
					const local = specifier.startsWith('./')
					const inside = logic.includes(specifier.slice(2).replace(/\.js$/u, '.ts'))
					const permitted = match[1] !== undefined || allowed.includes(specifier)
					return (local && inside) || (!local && permitted) ? [] : [`${entry.path} ${specifier}`]
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['planted.ts @orkestrel/queue', 'planted.ts ./Runner.js'])
		expect(real.map((entry) => [...entry.text.matchAll(IMPORT)].length)).not.toContain(0)
	})

	it('reads no host global in a module holding logic', () => {
		const [findings, control] = [
			logic
				.filter((path) => path !== 'types.ts')
				.map((path) => readFileSync(new URL(path, source), 'utf8')),
			['const deadline = Date.now() + 5\nsetTimeout(() => undefined, 5)\n'],
		].map((texts) => texts.flatMap((text) => [...text.matchAll(HOST)].map((match) => match[0])))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['Date', 'setTimeout'])
	})
})

describe('lifecycle readback', () => {
	const glossary = {
		labels: {
			from: 'Status',
			event: 'Event',
			retryable: 'Attempt left',
			level: 'Level',
			halted: 'Halted',
			started: 'Started',
			open: 'Open',
			failed: 'Failed',
			stopped: 'Stopped',
			completed: 'Completed',
			tree: 'Tree',
			valid: 'Bounds in range',
			claim: 'Claim',
			aborted: 'Aborted',
			expired: 'Expired',
			rejected: 'Rejected',
		},
	}
	const definitions = createLifecycle().definitions

	it('audits the four tables with no gap under the workflow glossary', () => {
		expect(createNarrator({ glossary }).audit(definitions)).toStrictEqual([])
		expect(
			createNarrator()
				.audit(definitions)
				.map((gap) => [gap.word, gap.field])
				.toSorted(),
		).toStrictEqual(
			Object.keys(glossary.labels)
				.map((field) => ['label', field])
				.toSorted(),
		)
	})

	it('describes every rule of every table by its name', () => {
		const narrator = createNarrator({ glossary })
		const accounts = definitions.map((definition) => renderAccount(narrator.describe(definition)))
		expect(
			definitions.flatMap((definition, index) =>
				[definition.name, ...definition.rules.map((rule) => rule.name)].filter(
					(name) => !(accounts[index] ?? '').split('\n').includes(name),
				),
			),
		).toStrictEqual([])
		expect(accounts.map((account) => account.split('\n').length)).toStrictEqual([63, 25, 21, 13])
	})

	it('narrates the met rule of one subject per table and verifies the account', () => {
		const narrator = createNarrator({ glossary })
		const reasoner = createLogicalReasoner()
		const readings = (
			[
				[
					TASK_TRANSITIONS,
					{ from: 'running', event: 'start', retryable: false },
					'taskLifecycle-7',
				],
				[
					STATUS_DERIVATIONS,
					{
						level: 'workflow',
						halted: true,
						started: true,
						open: true,
						stopped: false,
						completed: false,
					},
					'statusDerivation-7',
				],
				[
					RUN_ADMISSIONS,
					{ tree: 'ready', valid: true, claim: 'unknown', aborted: false },
					'runAdmission-8',
				],
				[
					ATTEMPT_SETTLEMENTS,
					{ aborted: false, expired: true, rejected: true, retryable: false },
					'attemptSettlement-3',
				],
			] as const
		).map(([definition, subject, id]) => {
			const result = reasoner.reason(subject, definition)
			const account = renderAccount(narrator.narrate(definition, result))
			return {
				named: account.includes(definition.rules.find((rule) => rule.id === id)?.name ?? id),
				passed: narrator.verify(account, definition, result).passed,
			}
		})
		expect(readings).toStrictEqual([
			{ named: true, passed: true },
			{ named: true, passed: true },
			{ named: true, passed: true },
			{ named: true, passed: true },
		])
	})

	it('explains a missing subject field in one line', () => {
		const line = createNarrator({ glossary }).explain({
			reason: 'missing',
			path: 'retryable',
			expected: 'boolean',
		})
		expect(line).toContain('Attempt left')
		expect(line.split('\n')).toHaveLength(1)
	})
})
