import type { LogicalDefinition } from '@orkestrel/reason'
import type { Matrix, MatrixDefinition, MatrixSubject, MatrixTime, TLACase } from '@orkestrel/test'
import { createNarrator, renderAccount } from '@orkestrel/interpret'
import {
	ADMISSION_SUBJECTS,
	ATTEMPT_SETTLEMENTS,
	BOOLEAN_VALUES,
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
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	filterMatrixDistinct,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	renderTLAFindings,
	requireValue,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
	traceMatrix,
} from '@orkestrel/test'
import {
	listTLASpecs,
	readMatrix,
	readTLASpec,
	scanTLA,
	scanTLACitations,
} from '@orkestrel/test/server'
import { readFileSync } from 'node:fs'
import * as tla from 'tla'
import { describe, expect, it } from 'vitest'
import {
	scanHostGlobals,
	scanImports,
	TLA_CASES,
	TLA_FIXTURES_DIRECTORY,
	WORKSPACE_ROOT,
} from './setupServer.js'

function listUnconcluded(
	candidate: Matrix,
	subjects: readonly MatrixSubject[],
	keys: readonly string[],
	time: MatrixTime,
): readonly string[] {
	return keys
		.map((key) =>
			scanMatrixSilent(candidate, subjects, key, time).map((finding) =>
				finding.detail.slice(0, finding.detail.indexOf(': no row')),
			),
		)
		.reduce((common, silent) => common.filter((subject) => silent.includes(subject)))
}

describe('lifecycle matrices', () => {
	const matricesDirectory = new URL('./fixtures/matrices/', import.meta.url)
	const lifecycle = createLifecycle()

	describe('taskLifecycle', () => {
		const matrix = readMatrix(matricesDirectory, 'taskLifecycle')
		const cases = TRANSITION_SUBJECTS.map((subject) => {
			const answer = lifecycle.transition(subject)
			return {
				subject: { ...subject, retryable: subject.retryable ? 'yes' : 'no' },
				observed: {
					to: answer.to,
					...(answer.accepted ? { accepted: 'yes' } : { refused: 'yes' }),
				},
				rule: answer.rule,
			}
		})
		const unansweredSubject = { from: 'paused', event: 'start', retryable: 'no' }

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'taskLifecycle-1', 'to', 'stopped')).map(
					(finding) => finding.rule,
				),
			).toStrictEqual(['conflict', 'conflict'])
		})

		it('answers each subject one time with the outcome of its row', () => {
			const builtSubjects = buildMatrixSubjects({
				from: LIFECYCLE_STATUSES,
				event: LIFECYCLE_EVENTS,
				retryable: BOOLEAN_VALUES,
			})
			expect(TRANSITION_SUBJECTS).toHaveLength(builtSubjects.length)
			expect(TRANSITION_SUBJECTS).toEqual(expect.arrayContaining([...builtSubjects]))
			expect(TRANSITION_SUBJECTS.slice(1)).not.toEqual(expect.arrayContaining([...builtSubjects]))
			const distinctCases = filterMatrixDistinct(cases)
			expect(distinctCases).toHaveLength(cases.length)
			expect(scanMatrixCases(matrix, distinctCases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, distinctCases, 'today')).toStrictEqual([])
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

		it('concludes every outcome key for every subject', () => {
			const subjects = cases.map((entry) => entry.subject)
			const keys = matrix.axes.filter((axis) => axis.part === 'outcome').map((axis) => axis.column)
			expect(keys).toStrictEqual(['to', 'accepted', 'refused'])
			expect(scanMatrixSilent(matrix, subjects, 'to', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(matrix, subjects, 'to', 'today')).toStrictEqual([])
			expect(scanMatrixSilent(matrix, [...subjects, unansweredSubject], 'to', 'ruled').length).toBe(
				1,
			)
		})

		it('concludes exactly one of the `accepted` and `refused` flags for every subject', () => {
			const subjects = cases.map((entry) => entry.subject)
			const accepting = cases.filter((entry) => 'accepted' in entry.observed).length
			expect(accepting).not.toBe(0)
			expect(accepting).not.toBe(cases.length)
			expect(scanMatrixSilent(matrix, subjects, 'accepted', 'ruled')).toHaveLength(
				cases.length - accepting,
			)
			expect(scanMatrixSilent(matrix, subjects, 'refused', 'ruled')).toHaveLength(accepting)
			expect(listUnconcluded(matrix, subjects, ['accepted', 'refused'], 'ruled')).toStrictEqual([])
			expect(listUnconcluded(matrix, subjects, ['accepted', 'refused'], 'today')).toStrictEqual([])
			const silentRow = replaceMatrixRow(matrix, 'taskLifecycle-2', (row) => ({
				...row,
				outcomes: row.outcomes.filter((outcome) => outcome.key !== 'refused'),
			}))
			const covered = cases.filter((entry) => entry.rule === 'taskLifecycle-2').length
			expect(covered).not.toBe(0)
			expect(listUnconcluded(silentRow, subjects, ['accepted', 'refused'], 'ruled')).toHaveLength(
				covered,
			)
			expect(
				listUnconcluded(
					dropMatrixRow(matrix, 'taskLifecycle-2'),
					subjects,
					['accepted', 'refused'],
					'ruled',
				),
			).toHaveLength(covered)
		})

		it('grounds each retry word of a `why` cell in the `retryable` column', () => {
			expect(scanMatrixSpoken(matrix, [[/\bretr(?:y|ying|ies)\b/iu, ['retryable']]])).toStrictEqual(
				[],
			)
			expect(
				scanMatrixSpoken(
					replaceMatrixWhy(matrix, 'taskLifecycle-1', 'Retrying a `pending` leaf.'),
					[[/\bretr(?:y|ying|ies)\b/iu, ['retryable']]],
				).map((finding) => finding.id),
			).toStrictEqual(['taskLifecycle-1'])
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
			const droppedMatrix = dropMatrixRow(matrix, 'taskLifecycle-1')
			expect([
				...new Set(
					cases
						.filter(
							(entry) =>
								traceMatrix(droppedMatrix, entry.subject, 'ruled')
									.matched.map((row) => row.id)
									.join() !== entry.rule,
						)
						.map((entry) => entry.rule),
				),
			]).toStrictEqual(['taskLifecycle-1'])
		})

		const machine = {
			states: LIFECYCLE_STATUSES,
			events: LIFECYCLE_EVENTS,
			initial: ['pending'],
			terminal: ['completed', 'failed', 'skipped', 'stopped'],
			guards: [{ retryable: 'yes' }, { retryable: 'no' }],
		}

		it('holds a machine with a transition for every state, event, and guard', () => {
			expect(scanMatrixTransitions(matrix, machine)).toStrictEqual([])
			expect(scanMatrixTransitions(matrix, { ...machine, time: 'today' })).toStrictEqual([])
			expect(
				scanMatrixTransitions(dropMatrixRow(matrix, 'taskLifecycle-1'), machine)
					.map((finding) => finding.detail)
					.filter((detail) => detail.endsWith('missing transition cell')),
			).toStrictEqual(
				['yes', 'no'].map(
					(retryable) =>
						`{"retryable":"${retryable}","from":"pending","event":"start"}: missing transition cell`,
				),
			)
		})

		it('holds a deterministic machine with one target for each state, event, and guard', () => {
			expect(
				scanMatrixTransitions(
					appendMatrixConflict(matrix, 'taskLifecycle-1', 'to', 'stopped'),
					machine,
				)
					.map((finding) => finding.detail)
					.filter((detail) => detail.includes('conflicting transitions')),
			).toStrictEqual(
				['yes', 'no'].map(
					(retryable) =>
						`{"retryable":"${retryable}","from":"pending","event":"start"}: conflicting transitions taskLifecycle-1=running, taskLifecycle-999=stopped`,
				),
			)
		})

		it('holds a machine reaching every state from the `pending` status', () => {
			expect(
				scanMatrixTransitions(matrix, {
					...machine,
					states: [...LIFECYCLE_STATUSES, 'paused'],
				})
					.map((finding) => finding.detail)
					.filter((detail) => detail.includes('unreachable')),
			).toStrictEqual(['state is unreachable from initial'])
		})

		it('holds a machine whose terminal states have no exit and whose others have one', () => {
			expect(
				scanMatrixTransitions(matrix, {
					...machine,
					terminal: ['completed', 'failed', 'skipped'],
				}).map((finding) => finding.detail),
			).toStrictEqual(['reachable non-terminal state has no outgoing exit'])
			expect(
				scanMatrixTransitions(matrix, { ...machine, terminal: [...machine.terminal, 'pending'] })
					.map((finding) => finding.detail)
					.filter((detail) => detail.includes('terminal state transitions')),
			).toStrictEqual(
				[
					['start', 'running'],
					['skip', 'skipped'],
					['stop', 'stopped'],
				].flatMap(([event, to]) =>
					['yes', 'no'].map(
						(retryable) =>
							`{"retryable":"${retryable}","from":"pending","event":"${event}"}: terminal state transitions to ${to}`,
					),
				),
			)
		})

		it('lists every status and event of the catalogs', () => {
			expect([
				...scanMatrixUnlisted(matrix, 'from', LIFECYCLE_STATUSES),
				...scanMatrixUnlisted(matrix, 'event', LIFECYCLE_EVENTS),
				...scanMatrixUnlisted(matrix, 'retryable', ['yes', 'no']),
			]).toStrictEqual([])
			expect(
				scanMatrixUnlisted(matrix, 'from', [...LIFECYCLE_STATUSES, 'paused']).map(
					(finding) => finding.id,
				),
			).toStrictEqual(['paused'])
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
		const matrix = readMatrix(matricesDirectory, 'statusDerivation')
		const cases = PRESENCE_SUBJECTS.map((presence) => {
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
		const flags = ['halted', 'started', 'open', 'failed', 'stopped', 'completed']

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'statusDerivation-1', 'status', 'running')).map(
					(finding) => finding.rule,
				),
			).toStrictEqual(['conflict', 'conflict'])
		})

		it('answers each subject one time with the outcome of its row', () => {
			const phasePresences = buildMatrixSubjects({
				level: ['phase'],
				started: BOOLEAN_VALUES,
				open: BOOLEAN_VALUES,
				failed: BOOLEAN_VALUES,
				stopped: BOOLEAN_VALUES,
				completed: BOOLEAN_VALUES,
			})
			const workflowPresences = buildMatrixSubjects({
				level: ['workflow'],
				halted: BOOLEAN_VALUES,
				started: BOOLEAN_VALUES,
				open: BOOLEAN_VALUES,
				stopped: BOOLEAN_VALUES,
				completed: BOOLEAN_VALUES,
			})
			const builtSubjects = [...phasePresences, ...workflowPresences]
			expect(PRESENCE_SUBJECTS).toHaveLength(builtSubjects.length)
			expect(PRESENCE_SUBJECTS).toEqual(expect.arrayContaining([...builtSubjects]))
			expect(PRESENCE_SUBJECTS.slice(1)).not.toEqual(expect.arrayContaining([...builtSubjects]))
			const distinctCases = filterMatrixDistinct(cases)
			expect(distinctCases).toHaveLength(cases.length)
			expect(scanMatrixCases(matrix, distinctCases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, distinctCases, 'today')).toStrictEqual([])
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

		it('concludes the status for every subject', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect(
				matrix.axes.filter((axis) => axis.part === 'outcome').map((axis) => axis.column),
			).toStrictEqual(['status'])
			expect(scanMatrixSilent(matrix, subjects, 'status', 'ruled')).toStrictEqual([])
			expect(scanMatrixSilent(matrix, subjects, 'status', 'today')).toStrictEqual([])
			expect(
				scanMatrixSilent(matrix, [...subjects, { level: 'cohort' }], 'status', 'ruled'),
			).toHaveLength(1)
		})

		it('grounds each flag and level word of a `why` cell in its columns', () => {
			const spoken: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
				...flags.map((flag): readonly [RegExp, readonly string[]] => [
					new RegExp(`\`${flag}\`(?:(?:, | and |, and )\`\\w+\`)* flags? (?:yes|no)`, 'u'),
					[flag],
				]),
				[/\bphase\b/iu, ['level']],
				[/\bworkflow\b/iu, ['level']],
			]
			expect(scanMatrixSpoken(matrix, spoken)).toStrictEqual([])
			expect(
				scanMatrixSpoken(
					replaceMatrixWhy(
						matrix,
						'statusDerivation-1',
						'A phase with the `halted` flag yes derives the `pending` status.',
					),
					spoken,
				).map((finding) => finding.id),
			).toStrictEqual(['statusDerivation-1'])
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
			const droppedMatrix = dropMatrixRow(matrix, 'statusDerivation-1')
			expect([
				...new Set(
					cases
						.filter(
							(entry) =>
								traceMatrix(droppedMatrix, entry.subject, 'ruled')
									.matched.map((row) => row.id)
									.join() !== entry.rule,
						)
						.map((entry) => entry.rule),
				),
			]).toStrictEqual(['statusDerivation-1'])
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
		const matrix = readMatrix(matricesDirectory, 'runAdmission')
		const cases = ADMISSION_SUBJECTS.map((subject) => {
			const answer = lifecycle.admit(subject)
			return {
				subject: {
					...subject,
					valid: subject.valid ? 'yes' : 'no',
					aborted: subject.aborted ? 'yes' : 'no',
				},
				observed: {
					...(answer.admitted
						? { admitted: 'yes', ...(answer.stopped ? { stopped: 'yes' } : { dispatched: 'yes' }) }
						: { refused: 'yes' }),
					...(answer.code === undefined ? {} : { code: answer.code }),
				},
				rule: answer.rule,
			}
		})

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'runAdmission-10', 'admitted', 'no')).map(
					(finding) => finding.rule,
				),
			).toStrictEqual(['conflict', 'conflict'])
		})

		it('answers each subject one time with the outcome of its row', () => {
			const builtSubjects = buildMatrixSubjects({
				tree: RUN_READINESSES,
				valid: BOOLEAN_VALUES,
				claim: RUN_CLAIMS,
				aborted: BOOLEAN_VALUES,
			})
			expect(ADMISSION_SUBJECTS).toHaveLength(builtSubjects.length)
			expect(ADMISSION_SUBJECTS).toEqual(expect.arrayContaining([...builtSubjects]))
			expect(ADMISSION_SUBJECTS.slice(1)).not.toEqual(expect.arrayContaining([...builtSubjects]))
			const distinctCases = filterMatrixDistinct(cases)
			expect(distinctCases).toHaveLength(cases.length)
			expect(scanMatrixCases(matrix, distinctCases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, distinctCases, 'today')).toStrictEqual([])
			expect(
				scanMatrixCases(
					matrix,
					cases.map((entry, index) =>
						index === 0 ? { ...entry, observed: { ...entry.observed, code: 'CLAIM' } } : entry,
					),
					'ruled',
				),
			).toHaveLength(1)
		})

		it('concludes every outcome key for every subject', () => {
			const subjects = cases.map((entry) => entry.subject)
			const keys = matrix.axes.filter((axis) => axis.part === 'outcome').map((axis) => axis.column)
			expect(keys).toStrictEqual(['admitted', 'refused', 'stopped', 'dispatched', 'code'])
			const unansweredSubject = { tree: 'paused', valid: 'yes', claim: 'claimed', aborted: 'no' }
			expect(
				keys.map((key) => scanMatrixSilent(matrix, subjects, key, 'ruled').length),
			).toStrictEqual([
				cases.filter((entry) => !('admitted' in entry.observed)).length,
				cases.filter((entry) => !('refused' in entry.observed)).length,
				cases.filter((entry) => !('stopped' in entry.observed)).length,
				cases.filter((entry) => !('dispatched' in entry.observed)).length,
				cases.filter((entry) => !('code' in entry.observed)).length,
			])
			expect(
				scanMatrixSilent(matrix, [...subjects, unansweredSubject], 'code', 'ruled'),
			).toHaveLength(cases.filter((entry) => !('code' in entry.observed)).length + 1)
		})

		it('concludes exactly one flag of the `admitted` and `refused` pair and of the `stopped` and `dispatched` pair', () => {
			const subjects = cases.map((entry) => entry.subject)
			const unansweredSubject = { tree: 'paused', valid: 'yes', claim: 'claimed', aborted: 'no' }
			const entryKeys = ['admitted', 'refused']
			expect(listUnconcluded(matrix, subjects, entryKeys, 'ruled')).toStrictEqual([])
			expect(listUnconcluded(matrix, subjects, entryKeys, 'today')).toStrictEqual([])
			expect(
				listUnconcluded(matrix, [...subjects, unansweredSubject], entryKeys, 'ruled'),
			).toHaveLength(1)
			const departureKeys = ['stopped', 'dispatched', 'refused']
			expect(listUnconcluded(matrix, subjects, departureKeys, 'ruled')).toStrictEqual([])
			const silentRow = replaceMatrixRow(matrix, 'runAdmission-10', (row) => ({
				...row,
				outcomes: row.outcomes.filter((outcome) => outcome.key !== 'dispatched'),
			}))
			const dispatching = cases.filter((entry) => entry.rule === 'runAdmission-10').length
			expect(dispatching).not.toBe(0)
			expect(listUnconcluded(silentRow, subjects, departureKeys, 'ruled')).toHaveLength(dispatching)
			const refusalRow = replaceMatrixRow(matrix, 'runAdmission-1', (row) => ({
				...row,
				outcomes: row.outcomes.filter((outcome) => outcome.key !== 'refused'),
			}))
			const refusing = cases.filter((entry) => entry.rule === 'runAdmission-1').length
			expect(refusing).not.toBe(0)
			expect(listUnconcluded(refusalRow, subjects, entryKeys, 'ruled')).toHaveLength(refusing)
		})

		it('grounds each readiness, claim, and flag word of a `why` cell in its columns', () => {
			const spoken: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
				[/`(?:unresolved|running|terminal|destroyed|empty|ready)` readiness\b/iu, ['tree']],
				[/\bvalid\b/iu, ['valid']],
				[/`(?:claimed|lost|unknown)` claim\b/iu, ['claim']],
				[/\baborted\b/iu, ['aborted']],
			]
			expect(scanMatrixSpoken(matrix, spoken)).toStrictEqual([])
			expect(
				scanMatrixSpoken(
					replaceMatrixWhy(matrix, 'runAdmission-1', 'A tree with a `lost` claim is refused.'),
					spoken,
				).map((finding) => finding.id),
			).toStrictEqual(['runAdmission-1'])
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
			const droppedMatrix = dropMatrixRow(matrix, 'runAdmission-1')
			expect([
				...new Set(
					cases
						.filter(
							(entry) =>
								traceMatrix(droppedMatrix, entry.subject, 'ruled')
									.matched.map((row) => row.id)
									.join() !== entry.rule,
						)
						.map((entry) => entry.rule),
				),
			]).toStrictEqual(['runAdmission-1'])
		})

		it('lists every readiness and claim and leaves no row idle', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect([
				...scanMatrixUnlisted(matrix, 'tree', RUN_READINESSES),
				...scanMatrixUnlisted(matrix, 'claim', RUN_CLAIMS),
			]).toStrictEqual([])
			expect(
				scanMatrixUnlisted(matrix, 'claim', [...RUN_CLAIMS, 'stale']).map((finding) => finding.id),
			).toStrictEqual(['stale'])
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
		const matrix = readMatrix(matricesDirectory, 'attemptSettlement')
		const cases = SETTLEMENT_SUBJECTS.map((subject) => {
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
		const flags = ['aborted', 'expired', 'rejected', 'retryable']

		it('parses with no structural finding or static conflict', () => {
			expect(matrix.findings).toStrictEqual([])
			expect(scanMatrix(matrix)).toStrictEqual([])
			expect(
				scanMatrix(appendMatrixConflict(matrix, 'attemptSettlement-6', 'event', 'stop')).map(
					(finding) => finding.rule,
				),
			).toStrictEqual(['conflict', 'conflict'])
		})

		it('answers each subject one time with the outcome of its row', () => {
			const builtSubjects = buildMatrixSubjects({
				aborted: BOOLEAN_VALUES,
				expired: BOOLEAN_VALUES,
				rejected: BOOLEAN_VALUES,
				retryable: BOOLEAN_VALUES,
			})
			expect(SETTLEMENT_SUBJECTS).toHaveLength(builtSubjects.length)
			expect(SETTLEMENT_SUBJECTS).toEqual(expect.arrayContaining([...builtSubjects]))
			expect(SETTLEMENT_SUBJECTS.slice(1)).not.toEqual(expect.arrayContaining([...builtSubjects]))
			const distinctCases = filterMatrixDistinct(cases)
			expect(distinctCases).toHaveLength(cases.length)
			expect(scanMatrixCases(matrix, distinctCases, 'ruled')).toStrictEqual([])
			expect(scanMatrixCases(matrix, distinctCases, 'today')).toStrictEqual([])
			expect(
				scanMatrixCases(
					matrix,
					cases.map((entry, index) =>
						index === 0 ? { ...entry, observed: { event: 'start' } } : entry,
					),
					'ruled',
				),
			).toHaveLength(1)
		})

		it('concludes every outcome key for every subject', () => {
			const subjects = cases.map((entry) => entry.subject)
			const keys = matrix.axes.filter((axis) => axis.part === 'outcome').map((axis) => axis.column)
			expect(keys).toStrictEqual(['event', 'origin'])
			expect(
				keys.map((key) => scanMatrixSilent(matrix, subjects, key, 'ruled').length),
			).toStrictEqual([0, cases.filter((entry) => !('origin' in entry.observed)).length])
			expect(
				scanMatrixSilent(
					matrix,
					[...subjects, { aborted: 'maybe', expired: 'no', rejected: 'no', retryable: 'no' }],
					'event',
					'ruled',
				),
			).toHaveLength(1)
		})

		it('grounds each flag word of a `why` cell in its column', () => {
			const spoken: ReadonlyArray<readonly [RegExp, readonly string[]]> = flags.map(
				(flag): readonly [RegExp, readonly string[]] => [new RegExp(`\`${flag}\``, 'u'), [flag]],
			)
			expect(scanMatrixSpoken(matrix, spoken)).toStrictEqual([])
			expect(
				scanMatrixSpoken(
					replaceMatrixWhy(
						matrix,
						'attemptSettlement-1',
						'An attempt with the `expired` flag yes takes the `stop` event.',
					),
					spoken,
				).map((finding) => finding.id),
			).toStrictEqual(['attemptSettlement-1'])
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
			const droppedMatrix = dropMatrixRow(matrix, 'attemptSettlement-1')
			expect([
				...new Set(
					cases
						.filter(
							(entry) =>
								traceMatrix(droppedMatrix, entry.subject, 'ruled')
									.matched.map((row) => row.id)
									.join() !== entry.rule,
						)
						.map((entry) => entry.rule),
				),
			]).toStrictEqual(['attemptSettlement-1'])
		})

		it('lists both flag values and leaves no row idle', () => {
			const subjects = cases.map((entry) => entry.subject)
			expect(
				flags.flatMap((column) => scanMatrixUnlisted(matrix, column, ['yes', 'no'])),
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

	describe('parity of tables and matrices', () => {
		const settlement = readMatrix(matricesDirectory, 'attemptSettlement')
		const pairs: ReadonlyArray<readonly [LogicalDefinition, Matrix]> = [
			[TASK_TRANSITIONS, readMatrix(matricesDirectory, 'taskLifecycle')],
			[STATUS_DERIVATIONS, readMatrix(matricesDirectory, 'statusDerivation')],
			[RUN_ADMISSIONS, readMatrix(matricesDirectory, 'runAdmission')],
			[ATTEMPT_SETTLEMENTS, settlement],
			[
				{
					...ATTEMPT_SETTLEMENTS,
					rules: ATTEMPT_SETTLEMENTS.rules.map((rule) =>
						rule.id === 'attemptSettlement-2'
							? { ...rule, premises: rule.premises.slice(1) }
							: rule,
					),
				},
				settlement,
			],
			[
				ATTEMPT_SETTLEMENTS,
				replaceMatrixRow(settlement, 'attemptSettlement-2', (row) => ({
					...row,
					id: 'attemptSettlement-99',
				})),
			],
			[
				ATTEMPT_SETTLEMENTS,
				replaceMatrixOutcome(settlement, 'attemptSettlement-1', 'event', 'start'),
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
						Object.fromEntries(
							Object.entries(extractConclusions(rule.conclusion)).map(([key, value]) => [
								key,
								value === 'yes' ? true : value,
							]),
						),
					]),
				],
			]
		})
		const equalities = readings.map(
			([table, bridge]) => JSON.stringify(table) === JSON.stringify(bridge),
		)

		it('holds each table rule for rule equal to its matrix in ids, premises, and conclusions', () => {
			expect(equalities.slice(0, 4)).toStrictEqual([true, true, true, true])
		})

		it('detects a premise, an id, and a conclusion that drift from the matrix', () => {
			expect(equalities.slice(4)).toStrictEqual([false, false, false])
		})
	})

	it('owes no row to any unit', () => {
		const matrices = ['taskLifecycle', 'statusDerivation', 'runAdmission', 'attemptSettlement'].map(
			(scope) => readMatrix(matricesDirectory, scope),
		)
		expect(collectMatrixOwed(matrices)).toStrictEqual([])
		const [first, ...rest] = matrices
		expect(
			collectMatrixOwed([
				replaceMatrixRow(requireValue(first), 'taskLifecycle-1', (row) => ({
					...row,
					state: 'owed',
					unit: 'wf-logic',
				})),
				...rest,
			]),
		).toStrictEqual([{ unit: 'wf-logic', ids: ['taskLifecycle-1'] }])
	})
})

describe('lifecycle import set', () => {
	const sourceDirectory = new URL('../src/core/', import.meta.url)
	const LOGIC_MODULES = [
		'Lifecycle.ts',
		'constants.ts',
		'helpers.ts',
		'validators.ts',
		'errors.ts',
		'types.ts',
	]
	const ALLOWED_PACKAGES = ['@orkestrel/contract', '@orkestrel/emitter', '@orkestrel/reason']

	it('imports only the `@orkestrel/contract` package, the `@orkestrel/emitter` package, and the `@orkestrel/reason` package at runtime and stays inside the logic modules', () => {
		const moduleEntries = LOGIC_MODULES.map((path) => ({
			path,
			text: readFileSync(new URL(path, sourceDirectory), 'utf8'),
		}))
		const plantedEntries = [
			{
				path: 'planted.ts',
				text: "import type { PoolOptions } from '@orkestrel/pool'\nimport { Queue } from '@orkestrel/queue'\nimport { Runner } from './Runner.js'\n",
			},
		]
		const [findings, control] = [moduleEntries, plantedEntries].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) => {
					const local = finding.specifier.startsWith('./')
					const contained = LOGIC_MODULES.includes(
						finding.specifier.slice(2).replace(/\.js$/u, '.ts'),
					)
					const permitted = finding.typeOnly || ALLOWED_PACKAGES.includes(finding.specifier)
					return (local && contained) || (!local && permitted)
						? []
						: [`${entry.path} ${finding.specifier}`]
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['planted.ts @orkestrel/queue', 'planted.ts ./Runner.js'])
		expect(moduleEntries.map((entry) => scanImports(entry.text).length)).not.toContain(0)
	})

	it('reads no host global in a module holding logic', () => {
		const [findings, control] = [
			LOGIC_MODULES.filter((path) => path !== 'types.ts').map((path) =>
				readFileSync(new URL(path, sourceDirectory), 'utf8'),
			),
			['const deadline = Date.now() + 5\nsetTimeout(() => undefined, 5)\n'],
		].map((texts) => texts.flatMap((text) => scanHostGlobals(text)))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['Date', 'setTimeout'])
	})
})

describe('data layer import set', () => {
	const sourceDirectory = new URL('../src/core/', import.meta.url)
	const DATA_MODULES = ['shapers.ts', 'contracts.ts', 'cloners.ts', 'Collection.ts']
	const LOCAL_MODULES = [
		'types.ts',
		'constants.ts',
		'errors.ts',
		'helpers.ts',
		'validators.ts',
		'shapers.ts',
	]
	const ALLOWED_PACKAGES = ['@orkestrel/contract', '@orkestrel/timeout']

	it('imports only the `@orkestrel/contract` package, the `@orkestrel/timeout` package, and the data kind files', () => {
		const moduleEntries = DATA_MODULES.map((path) => ({
			path,
			text: readFileSync(new URL(path, sourceDirectory), 'utf8'),
		}))
		const plantedEntries = [
			{
				path: 'planted.ts',
				text: "import type { LifecycleInterface } from './types.js'\nimport { Lifecycle } from './Lifecycle.js'\nimport { Queue } from '@orkestrel/queue'\nimport type { DatabaseInterface } from '@orkestrel/database'\n",
			},
		]
		const [findings, control] = [moduleEntries, plantedEntries].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) =>
					(finding.specifier.startsWith('./') &&
						LOCAL_MODULES.includes(finding.specifier.slice(2).replace(/\.js$/u, '.ts'))) ||
					ALLOWED_PACKAGES.includes(finding.specifier)
						? []
						: [`${entry.path} ${finding.specifier}`],
				),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual([
			'planted.ts ./Lifecycle.js',
			'planted.ts @orkestrel/queue',
			'planted.ts @orkestrel/database',
		])
		expect(moduleEntries.map((entry) => scanImports(entry.text).length)).not.toContain(0)
	})

	it('reads no host global in a data module', () => {
		const [findings, control] = [
			DATA_MODULES.map((path) => readFileSync(new URL(path, sourceDirectory), 'utf8')),
			['const stamp = Date.now()\nqueueMicrotask(() => undefined)\n'],
		].map((texts) => texts.flatMap((text) => scanHostGlobals(text)))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['Date', 'queueMicrotask'])
	})
})

// === Generic substrate

describe('substrate import set', () => {
	const sourceDirectory = new URL('../src/core/', import.meta.url)
	const SUBSTRATE_MODULES = [
		'FlowRunner.ts',
		'FlowController.ts',
		'FlowPacer.ts',
		'HostOperation.ts',
	]
	const KIND_MODULES = ['types.ts', 'errors.ts', 'helpers.ts', 'validators.ts', 'factories.ts']
	const ALLOWED_PACKAGES = [
		'@orkestrel/abort',
		'@orkestrel/contract',
		'@orkestrel/emitter',
		'@orkestrel/queue',
	]

	it('imports only the abort, contract, emitter, and queue packages, the kind files, and its own modules', () => {
		const moduleEntries = SUBSTRATE_MODULES.map((path) => ({
			path,
			text: readFileSync(new URL(path, sourceDirectory), 'utf8'),
		}))
		const plantedEntries = [
			{
				path: 'planted.ts',
				text: "import type { PoolOptions } from '@orkestrel/pool'\nimport type { ReasonInterface } from '@orkestrel/reason'\nimport { createDatabase } from '@orkestrel/database'\nimport { createWorker } from '@orkestrel/worker'\nimport { Lifecycle } from './Lifecycle.js'\nimport { TASK_TRANSITIONS } from './constants.js'\nimport { Task } from './Task.js'\nimport { createQueue } from '@orkestrel/queue'\nimport { FlowController } from './FlowController.js'\n",
			},
		]
		const [findings, control] = [moduleEntries, plantedEntries].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) => {
					const local = finding.specifier.startsWith('./')
					const file = finding.specifier.slice(2).replace(/\.js$/u, '.ts')
					const permitted = local
						? SUBSTRATE_MODULES.includes(file) || KIND_MODULES.includes(file)
						: ALLOWED_PACKAGES.includes(finding.specifier)
					return permitted ? [] : [`${entry.path} ${finding.specifier}`]
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual([
			'planted.ts @orkestrel/pool',
			'planted.ts @orkestrel/reason',
			'planted.ts @orkestrel/database',
			'planted.ts @orkestrel/worker',
			'planted.ts ./Lifecycle.js',
			'planted.ts ./constants.js',
			'planted.ts ./Task.js',
		])
		expect(moduleEntries.map((entry) => scanImports(entry.text).length)).not.toContain(0)
	})

	it('reads no host global in a substrate module', () => {
		const [findings, control] = [
			SUBSTRATE_MODULES.map((path) => readFileSync(new URL(path, sourceDirectory), 'utf8')),
			['const id = crypto.randomUUID()\nconst handle = setTimeout(() => undefined, 5)\n'],
		].map((texts) => texts.flatMap((text) => scanHostGlobals(text)))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['crypto', 'setTimeout'])
	})
})

// === Entities

describe('entity import set', () => {
	const sourceDirectory = new URL('../src/core/', import.meta.url)
	const ENTITY_MODULES = [
		'Task.ts',
		'TaskManager.ts',
		'Phase.ts',
		'PhaseManager.ts',
		'Workflow.ts',
		'WorkflowManager.ts',
	]
	const KIND_MODULES = [
		'types.ts',
		'constants.ts',
		'errors.ts',
		'helpers.ts',
		'validators.ts',
		'shapers.ts',
		'contracts.ts',
		'cloners.ts',
		'Collection.ts',
	]
	const ALLOWED_PACKAGES = ['@orkestrel/contract', '@orkestrel/emitter']

	it('imports only the contract and emitter packages, the kind files, and its own modules', () => {
		const moduleEntries = ENTITY_MODULES.map((path) => ({
			path,
			text: readFileSync(new URL(path, sourceDirectory), 'utf8'),
		}))
		const plantedEntries = [
			{
				path: 'planted.ts',
				text: "import type { AbortHandle } from '@orkestrel/abort'\nimport { createTimeout } from '@orkestrel/timeout'\nimport { createQueue } from '@orkestrel/queue'\nimport type { PoolOptions } from '@orkestrel/pool'\nimport { createWorker } from '@orkestrel/worker'\nimport { createDatabase } from '@orkestrel/database'\nimport { FlowRunner } from './FlowRunner.js'\nimport { createHostOperation } from './factories.js'\nimport { Lifecycle } from './Lifecycle.js'\nimport { Emitter } from '@orkestrel/emitter'\nimport { Collection } from './Collection.js'\nimport { Task } from './Task.js'\n",
			},
		]
		const [findings, control] = [moduleEntries, plantedEntries].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) => {
					const local = finding.specifier.startsWith('./')
					const file = finding.specifier.slice(2).replace(/\.js$/u, '.ts')
					const permitted = local
						? ENTITY_MODULES.includes(file) || KIND_MODULES.includes(file)
						: ALLOWED_PACKAGES.includes(finding.specifier)
					return permitted ? [] : [`${entry.path} ${finding.specifier}`]
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual([
			'planted.ts @orkestrel/abort',
			'planted.ts @orkestrel/timeout',
			'planted.ts @orkestrel/queue',
			'planted.ts @orkestrel/pool',
			'planted.ts @orkestrel/worker',
			'planted.ts @orkestrel/database',
			'planted.ts ./FlowRunner.js',
			'planted.ts ./factories.js',
			'planted.ts ./Lifecycle.js',
		])
		expect(moduleEntries.map((entry) => scanImports(entry.text).length)).not.toContain(0)
	})

	it('reads no host global in an entity module', () => {
		const [findings, control] = [
			ENTITY_MODULES.map((path) => readFileSync(new URL(path, sourceDirectory), 'utf8')),
			['const stamp = Date.now()\nconst handle = setTimeout(() => undefined, 5)\n'],
		].map((texts) => texts.flatMap((text) => scanHostGlobals(text)))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['Date', 'setTimeout'])
	})
})

// === Stores

describe('store import set', () => {
	const storeDirectory = new URL('../src/core/stores/', import.meta.url)
	const STORE_MODULES = [
		'InMemoryWorkflowJournalStore.ts',
		'DatabaseWorkflowJournalStore.ts',
		'InMemoryWorkflowSnapshotStore.ts',
		'DatabaseWorkflowSnapshotStore.ts',
	]
	const KIND_MODULES = [
		'types.ts',
		'constants.ts',
		'errors.ts',
		'helpers.ts',
		'validators.ts',
		'cloners.ts',
	]
	const ALLOWED_PACKAGES = ['@orkestrel/contract', '@orkestrel/database', '@orkestrel/queue']

	it('imports only the contract, database, and queue packages, the kind files, and its own modules', () => {
		const moduleEntries = STORE_MODULES.map((path) => ({
			path,
			text: readFileSync(new URL(path, storeDirectory), 'utf8'),
		}))
		const plantedEntries = [
			{
				path: 'planted.ts',
				text: "import { isDatabaseError } from '@orkestrel/database'\nimport { createSQLiteDriver } from '@orkestrel/database/server'\nimport { createQueue } from '@orkestrel/queue'\nimport { Emitter } from '@orkestrel/emitter'\nimport { Workflow } from '../Workflow.js'\nimport { WorkflowRunner } from '../WorkflowRunner.js'\nimport { FlowRunner } from '../FlowRunner.js'\nimport { Lifecycle } from '../Lifecycle.js'\nimport { createWorkflowStorage } from '../factories.js'\nimport { buildEntryId } from '../helpers.js'\nimport { InMemoryWorkflowJournalStore } from './InMemoryWorkflowJournalStore.js'\n",
			},
		]
		const [findings, control] = [moduleEntries, plantedEntries].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) => {
					const kind = finding.specifier.startsWith('../')
					const sibling = finding.specifier.startsWith('./')
					const file = finding.specifier.replace(/^\.{1,2}\//u, '').replace(/\.js$/u, '.ts')
					const permitted =
						(kind && KIND_MODULES.includes(file)) ||
						(sibling && STORE_MODULES.includes(file)) ||
						(!kind && !sibling && ALLOWED_PACKAGES.includes(finding.specifier))
					return permitted ? [] : [`${entry.path} ${finding.specifier}`]
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual([
			'planted.ts @orkestrel/database/server',
			'planted.ts @orkestrel/emitter',
			'planted.ts ../Workflow.js',
			'planted.ts ../WorkflowRunner.js',
			'planted.ts ../FlowRunner.js',
			'planted.ts ../Lifecycle.js',
			'planted.ts ../factories.js',
		])
		expect(moduleEntries.map((entry) => scanImports(entry.text).length)).not.toContain(0)
	})

	it('reads no host global in a store module', () => {
		const [findings, control] = [
			STORE_MODULES.map((path) => readFileSync(new URL(path, storeDirectory), 'utf8')),
			['const stamp = Date.now()\nconst id = crypto.randomUUID()\n'],
		].map((texts) => texts.flatMap((text) => scanHostGlobals(text)))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['Date', 'crypto'])
	})
})

// === Runner

describe('runner import set', () => {
	const sourceDirectory = new URL('../src/core/', import.meta.url)
	const RUNNER_MODULES = ['WorkflowRunner.ts', 'TaskController.ts', 'WorkflowPersistence.ts']
	const ALLOWED_MODULES = [
		'types.ts',
		'constants.ts',
		'errors.ts',
		'helpers.ts',
		'validators.ts',
		'contracts.ts',
		'Workflow.ts',
	]
	const ALLOWED_PACKAGES = [
		'@orkestrel/abort',
		'@orkestrel/budget',
		'@orkestrel/contract',
		'@orkestrel/emitter',
		'@orkestrel/pool',
		'@orkestrel/queue',
		'@orkestrel/timeout',
	]
	const DEPENDENT_MODULES = [
		'Task.ts',
		'TaskManager.ts',
		'Phase.ts',
		'PhaseManager.ts',
		'Workflow.ts',
		'WorkflowManager.ts',
		'Lifecycle.ts',
		'types.ts',
		'constants.ts',
		'errors.ts',
		'helpers.ts',
		'validators.ts',
	]

	it('imports only the abort, budget, contract, emitter, pool, queue, and timeout packages, the kind files, the `Workflow` entity file, and its own modules', () => {
		const moduleEntries = RUNNER_MODULES.map((path) => ({
			path,
			text: readFileSync(new URL(path, sourceDirectory), 'utf8'),
		}))
		const plantedEntries = [
			{
				path: 'planted.ts',
				text: "import { createPool } from '@orkestrel/pool'\nimport { createDatabase } from '@orkestrel/database'\nimport { createWorker } from '@orkestrel/worker'\nimport { Workflow } from './Workflow.js'\nimport { Phase } from './Phase.js'\nimport { createWorkflow } from './factories.js'\nimport { FlowRunner } from './FlowRunner.js'\nimport { TaskController } from './TaskController.js'\n",
			},
		]
		const [findings, control] = [moduleEntries, plantedEntries].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) => {
					const local = finding.specifier.startsWith('./')
					const file = finding.specifier.slice(2).replace(/\.js$/u, '.ts')
					const permitted = local
						? RUNNER_MODULES.includes(file) || ALLOWED_MODULES.includes(file)
						: ALLOWED_PACKAGES.includes(finding.specifier)
					return permitted ? [] : [`${entry.path} ${finding.specifier}`]
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual([
			'planted.ts @orkestrel/database',
			'planted.ts @orkestrel/worker',
			'planted.ts ./Phase.js',
			'planted.ts ./factories.js',
			'planted.ts ./FlowRunner.js',
		])
		expect(moduleEntries.map((entry) => scanImports(entry.text).length)).not.toContain(0)
	})

	it('keeps every runner module out of the entity and logic modules', () => {
		const [findings, control] = [
			DEPENDENT_MODULES.map((path) => ({
				path,
				text: readFileSync(new URL(path, sourceDirectory), 'utf8'),
			})),
			[{ path: 'planted.ts', text: "import { WorkflowRunner } from './WorkflowRunner.js'\n" }],
		].map((entries) =>
			entries.flatMap((entry) =>
				scanImports(entry.text).flatMap((finding) => {
					const file = finding.specifier.slice(2).replace(/\.js$/u, '.ts')
					return RUNNER_MODULES.includes(file) ? [`${entry.path} ${finding.specifier}`] : []
				}),
			),
		)
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['planted.ts ./WorkflowRunner.js'])
	})

	it('reads no host global in a runner module', () => {
		const [findings, control] = [
			RUNNER_MODULES.map((path) => readFileSync(new URL(path, sourceDirectory), 'utf8')),
			['const stamp = Date.now()\nconst id = crypto.randomUUID()\n'],
		].map((texts) => texts.flatMap((text) => scanHostGlobals(text)))
		expect(findings).toStrictEqual([])
		expect(control).toStrictEqual(['Date', 'crypto'])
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
		const planted = requireValue(definitions[0]?.rules[0]?.name)
		const [missingNames, control] = [
			accounts,
			accounts.map((account) => account.replace(planted, 'removed')),
		].map((texts) =>
			definitions.flatMap((definition, index) =>
				[definition.name, ...definition.rules.map((rule) => rule.name)].filter(
					(name) => !(texts[index] ?? '').split('\n').includes(name),
				),
			),
		)
		expect(missingNames).toStrictEqual([])
		expect(control).toStrictEqual([planted])
	})

	it('narrates the met rule of an accepting and a refusing subject per flag table and verifies each account', () => {
		const narrator = createNarrator({ glossary })
		const reasoner = createLogicalReasoner()
		const readings = (
			[
				[
					TASK_TRANSITIONS,
					{ from: 'pending', event: 'start', retryable: false },
					'taskLifecycle-1',
				],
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
					{ tree: 'ready', valid: true, claim: 'lost', aborted: false },
					'runAdmission-7',
				],
				[
					RUN_ADMISSIONS,
					{ tree: 'ready', valid: true, claim: 'unknown', aborted: false },
					'runAdmission-8',
				],
				[
					RUN_ADMISSIONS,
					{ tree: 'ready', valid: true, claim: 'claimed', aborted: false },
					'runAdmission-10',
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
			const name = definition.rules.find((rule) => rule.id === id)?.name ?? id
			return {
				named: account.includes(name),
				passed: narrator.verify(account, definition, result).passed,
				tampered: narrator.verify(account.split('\n').slice(0, 2).join('\n'), definition, result)
					.passed,
			}
		})
		expect(readings).toStrictEqual(
			Array.from({ length: 7 }, () => ({ named: true, passed: true, tampered: false })),
		)
	})

	it('explains a missing subject field in one line', () => {
		const line = createNarrator({ glossary }).explain({
			reason: 'missing',
			path: 'retryable',
			expected: 'boolean',
		})
		expect(line).toContain('Attempt left')
		expect(line.split('\n')).toHaveLength(1)
		expect(
			createNarrator().explain({ reason: 'missing', path: 'retryable', expected: 'boolean' }),
		).not.toContain('Attempt left')
	})
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with TLA_CASES', () => {
		const names = TLA_CASES.map((entry: TLACase) => entry.name)
		expect(listTLASpecs(TLA_FIXTURES_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_FIXTURES_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(WORKSPACE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
