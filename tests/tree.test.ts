import {
	appendMatrixConflict,
	dropMatrixRow,
	executeScenarios,
	filterMatrixRows,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { LIFECYCLE_STATUSES } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildTaskLifecycleSubjects,
	createTaskLifecycleProbe,
	createTaskLifecycleScenarios,
	DERIVATION_MATRIX_SPOKEN_RULES,
	evaluateWorkflowDerivationCases,
	evaluateWorkflowRunnerCases,
	RUNNER_MATRIX_SPOKEN_RULES,
	TASK_LIFECYCLE_EVENTS,
	TASK_LIFECYCLE_GUARDS,
	TASK_MATRIX_SPOKEN_RULES,
	WORKFLOW_DERIVATION_OVERRIDES,
	WORKFLOW_DERIVATION_SHAPES,
	WORKFLOW_RUNNER_BAILS,
	WORKFLOW_RUNNER_BOUNDS,
	WORKFLOW_RUNNER_CANCELS,
	WORKFLOW_RUNNER_CHECKPOINTS,
	WORKFLOW_RUNNER_TREES,
} from './setup.js'
import { readWorkflowMatrix } from './setupServer.js'

describe('workflow decision matrices', () => {
	describe('task lifecycle', () => {
		it('passes structural, transition, catalog, idle, and spoken scans cleanly', () => {
			const matrix = readWorkflowMatrix('task-lifecycle')

			expect(matrix.findings).toEqual([])
			expect(scanMatrix(matrix)).toEqual([])
			expect(scanMatrixSpoken(matrix, TASK_MATRIX_SPOKEN_RULES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'from', LIFECYCLE_STATUSES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'event', TASK_LIFECYCLE_EVENTS)).toEqual([])
			expect(scanMatrixIdle(matrix, buildTaskLifecycleSubjects(), 'ruled')).toEqual([])
			expect(
				scanMatrixTransitions(matrix, {
					states: LIFECYCLE_STATUSES,
					events: TASK_LIFECYCLE_EVENTS,
					initial: ['pending'],
					terminal: ['completed', 'failed', 'skipped', 'stopped'],
					guards: TASK_LIFECYCLE_GUARDS,
				}),
			).toEqual([])
		})

		it('executes every transition scenario against live Task entities', async () => {
			await expect(
				executeScenarios(createTaskLifecycleScenarios(), createTaskLifecycleProbe),
			).resolves.toBeUndefined()
		})

		it('detects planted negative faults using matrix mutators', () => {
			const matrix = readWorkflowMatrix('task-lifecycle')
			const dropped = dropMatrixRow(matrix, 'task-lifecycle-1')
			const conflicted = appendMatrixConflict(matrix, 'task-lifecycle-8', 'to', 'pending')
			const unlisted = replaceMatrixOutcome(matrix, 'task-lifecycle-1', 'to', 'ghost')
			const widened = replaceMatrixRow(matrix, 'task-lifecycle-1', (row) => ({
				...row,
				checks: [],
			}))
			const jargon = replaceMatrixWhy(
				matrix,
				'task-lifecycle-1',
				'A task fails after exceeding retries without moving states.',
			)
			const transitionOptions = {
				states: LIFECYCLE_STATUSES,
				events: TASK_LIFECYCLE_EVENTS,
				initial: ['pending'],
				terminal: ['completed', 'failed', 'skipped', 'stopped'],
				guards: TASK_LIFECYCLE_GUARDS,
			}

			expect(scanMatrixTransitions(dropped, transitionOptions).length).toBeGreaterThan(0)
			expect(scanMatrixTransitions(conflicted, transitionOptions).length).toBeGreaterThan(0)
			expect(scanMatrixTransitions(unlisted, transitionOptions).length).toBeGreaterThan(0)
			expect(scanMatrixTransitions(widened, transitionOptions).length).toBeGreaterThan(0)
			expect(scanMatrixSpoken(jargon, TASK_MATRIX_SPOKEN_RULES).length).toBeGreaterThan(0)
		})
	})

	describe('workflow derivation', () => {
		it('passes structural, catalog, case-parity, idle, and spoken scans cleanly', () => {
			const matrix = readWorkflowMatrix('workflow-derivation')
			const cases = evaluateWorkflowDerivationCases()
			const subjects = cases.map((entry) => entry.subject)

			expect(matrix.findings).toEqual([])
			expect(scanMatrix(matrix)).toEqual([])
			expect(scanMatrixSpoken(matrix, DERIVATION_MATRIX_SPOKEN_RULES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'shape', WORKFLOW_DERIVATION_SHAPES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'override', WORKFLOW_DERIVATION_OVERRIDES)).toEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toEqual([])
			expect(scanMatrixCases(matrix, cases, 'ruled')).toEqual([])
		})

		it('detects planted negative faults using matrix mutators', () => {
			const matrix = readWorkflowMatrix('workflow-derivation')
			const cases = evaluateWorkflowDerivationCases()
			const dropped = dropMatrixRow(matrix, 'workflow-derivation-4')
			const conflicted = appendMatrixConflict(matrix, 'workflow-derivation-1', 'halted', 'yes')
			const wrongOutcome = replaceMatrixOutcome(
				matrix,
				'workflow-derivation-4',
				'derived',
				'completed',
			)
			const filtered = filterMatrixRows(matrix, (row) => row.id !== 'workflow-derivation-9')

			expect(scanMatrixCases(dropped, cases, 'ruled').length).toBeGreaterThan(0)
			expect(scanMatrix(conflicted).length).toBeGreaterThan(0)
			expect(scanMatrixCases(wrongOutcome, cases, 'ruled').length).toBeGreaterThan(0)
			expect(
				scanMatrixUnlisted(filtered, 'override', WORKFLOW_DERIVATION_OVERRIDES).length,
			).toBeGreaterThan(0)
		})
	})

	describe('workflow runner', () => {
		it('passes structural, catalog, case-parity, idle, and spoken scans cleanly', async () => {
			const matrix = readWorkflowMatrix('workflow-runner')
			const cases = await evaluateWorkflowRunnerCases()
			const subjects = cases.map((entry) => entry.subject)

			expect(matrix.findings).toEqual([])
			expect(scanMatrix(matrix)).toEqual([])
			expect(scanMatrixSpoken(matrix, RUNNER_MATRIX_SPOKEN_RULES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'tree', WORKFLOW_RUNNER_TREES)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'bound', WORKFLOW_RUNNER_BOUNDS)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'checkpoint', WORKFLOW_RUNNER_CHECKPOINTS)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'cancel', WORKFLOW_RUNNER_CANCELS)).toEqual([])
			expect(scanMatrixUnlisted(matrix, 'bail', WORKFLOW_RUNNER_BAILS)).toEqual([])
			expect(scanMatrixIdle(matrix, subjects, 'ruled')).toEqual([])
			expect(scanMatrixCases(matrix, cases, 'ruled')).toEqual([])
		})

		it('detects planted negative faults using matrix mutators', async () => {
			const matrix = readWorkflowMatrix('workflow-runner')
			const cases = await evaluateWorkflowRunnerCases()
			const dropped = dropMatrixRow(matrix, 'workflow-runner-7')
			const conflicted = appendMatrixConflict(matrix, 'workflow-runner-10', 'outcome', 'completed')
			const wrongOutcome = replaceMatrixOutcome(
				matrix,
				'workflow-runner-10',
				'outcome',
				'completed',
			)
			const jargon = replaceMatrixWhy(
				matrix,
				'workflow-runner-1',
				'Refuses after an invalid bound or failed checkpoint.',
			)

			expect(scanMatrixCases(dropped, cases, 'ruled').length).toBeGreaterThan(0)
			expect(scanMatrix(conflicted).length).toBeGreaterThan(0)
			expect(scanMatrixCases(wrongOutcome, cases, 'ruled').length).toBeGreaterThan(0)
			expect(scanMatrixSpoken(jargon, RUNNER_MATRIX_SPOKEN_RULES).length).toBeGreaterThan(0)
		})
	})
})
