import * as entry from '@src/core'
import { describe, expect, it } from 'vitest'

describe('src core entry', () => {
	it('exports the constants, helpers, errors, factory, and class of the core entry', () => {
		expect(Object.keys(entry).toSorted()).toStrictEqual(
			[
				'ADMISSION_SUBJECTS',
				'ATTEMPT_SETTLEMENTS',
				'BOOLEAN_VALUES',
				'LIFECYCLE_EVENTS',
				'LIFECYCLE_STATUSES',
				'Lifecycle',
				'PRESENCE_SUBJECTS',
				'RUN_ADMISSIONS',
				'RUN_CLAIMS',
				'RUN_READINESSES',
				'SETTLEMENT_SUBJECTS',
				'STATUS_DERIVATIONS',
				'TASK_FAILURE_ORIGINS',
				'TASK_TRANSITIONS',
				'TRANSITION_SUBJECTS',
				'WORKFLOW_ERROR_CODES',
				'WorkflowError',
				'buildRuleError',
				'computeSubjectKey',
				'createLifecycle',
				'findSubjectAnswer',
				'isReasonHolder',
				'isWorkflowError',
				'ruleToAdmission',
				'ruleToDerivation',
				'ruleToSettlement',
				'ruleToTransition',
			].toSorted(),
		)
	})
})
