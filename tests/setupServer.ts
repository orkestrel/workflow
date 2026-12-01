import type { Matrix } from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import { fileURLToPath } from 'node:url'

const MATRICES_DIR = fileURLToPath(new URL('./fixtures/matrices', import.meta.url))

/** Reads and parses one workflow Markdown decision matrix from `tests/fixtures/matrices/`. */
export function readWorkflowMatrix(
	scope: 'task-lifecycle' | 'workflow-derivation' | 'workflow-runner',
): Matrix {
	return readMatrix(MATRICES_DIR, scope)
}
