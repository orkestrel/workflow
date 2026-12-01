import { describe, expect, it } from 'vitest'
import { readWorkflowMatrix } from './setupServer.js'

describe('setupServer', () => {
	it.for(['task-lifecycle', 'workflow-derivation', 'workflow-runner'] as const)(
		'reads and parses the %s decision matrix without findings',
		(scope) => {
			const matrix = readWorkflowMatrix(scope)

			expect(matrix.scope).toBe(scope)
			expect(matrix.findings).toEqual([])
			expect(matrix.rows.length).toBeGreaterThan(0)
		},
	)
})
