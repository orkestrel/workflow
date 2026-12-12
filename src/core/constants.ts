import type {
	AdmissionSubject,
	LifecycleEvent,
	LifecycleStatus,
	PhasePresence,
	RunClaim,
	RunReadiness,
	SettlementSubject,
	TaskFailureOrigin,
	TransitionSubject,
	WorkflowEntryEvent,
	WorkflowErrorCode,
	WorkflowPresence,
	WorkflowTableMap,
} from './types.js'
import type { LogicalDefinition } from '@orkestrel/reason'
import { integerShape, rawShape, stringShape } from '@orkestrel/contract'

// === Catalogs

/** Lists every {@link LifecycleStatus} literal, the `from` axis of the `TASK_TRANSITIONS` table. */
export const LIFECYCLE_STATUSES: readonly LifecycleStatus[] = Object.freeze([
	'pending',
	'running',
	'completed',
	'failed',
	'skipped',
	'stopped',
])

/** Lists every {@link LifecycleEvent} literal, the `event` axis of the `TASK_TRANSITIONS` table. */
export const LIFECYCLE_EVENTS: readonly LifecycleEvent[] = Object.freeze([
	'start',
	'complete',
	'fail',
	'skip',
	'stop',
])

/** Lists every {@link RunReadiness} literal, the `tree` axis of the `RUN_ADMISSIONS` table. */
export const RUN_READINESSES: readonly RunReadiness[] = Object.freeze([
	'ready',
	'empty',
	'unresolved',
	'running',
	'terminal',
	'destroyed',
])

/** Lists every {@link RunClaim} literal, the `claim` axis of the `RUN_ADMISSIONS` table. */
export const RUN_CLAIMS: readonly RunClaim[] = Object.freeze(['claimed', 'lost', 'unknown'])

/** Lists every {@link TaskFailureOrigin} literal a task failure records. */
export const TASK_FAILURE_ORIGINS: readonly TaskFailureOrigin[] = Object.freeze([
	'handler',
	'timeout',
	'recovery',
])

/** Lists every {@link WorkflowErrorCode} literal a `WorkflowError` instance carries. */
export const WORKFLOW_ERROR_CODES: readonly WorkflowErrorCode[] = Object.freeze([
	'TRANSITION',
	'RESTORE',
	'MUTATION',
	'SCHEDULE',
	'INVARIANT',
	'CLAIM',
	'STORAGE',
])

/** Lists both boolean values, the axis of every boolean subject field. */
export const BOOLEAN_VALUES: readonly boolean[] = Object.freeze([true, false])

// === Definition defaults

/**
 * Names the failure policy a workflow definition that declares no `bail` field runs under: the
 * `false` value records a failed task and completes the workflow.
 */
export const DEFAULT_BAIL: boolean = false

// === Subject domains

/**
 * Lists every {@link TransitionSubject}, the finite domain the `TASK_TRANSITIONS` table settles
 * over.
 */
export const TRANSITION_SUBJECTS: readonly TransitionSubject[] = Object.freeze(
	LIFECYCLE_STATUSES.flatMap((from) =>
		LIFECYCLE_EVENTS.flatMap((event) =>
			BOOLEAN_VALUES.map((retryable) => Object.freeze({ from, event, retryable })),
		),
	),
)

/**
 * Lists every {@link PhasePresence} and {@link WorkflowPresence}, the finite domain the
 * `STATUS_DERIVATIONS` table settles over.
 */
export const PRESENCE_SUBJECTS: ReadonlyArray<PhasePresence | WorkflowPresence> = Object.freeze([
	...BOOLEAN_VALUES.flatMap((started) =>
		BOOLEAN_VALUES.flatMap((open) =>
			BOOLEAN_VALUES.flatMap((failed) =>
				BOOLEAN_VALUES.flatMap((stopped) =>
					BOOLEAN_VALUES.map((completed) =>
						Object.freeze({ level: 'phase', started, open, failed, stopped, completed }),
					),
				),
			),
		),
	),
	...BOOLEAN_VALUES.flatMap((halted) =>
		BOOLEAN_VALUES.flatMap((started) =>
			BOOLEAN_VALUES.flatMap((open) =>
				BOOLEAN_VALUES.flatMap((stopped) =>
					BOOLEAN_VALUES.map((completed) =>
						Object.freeze({ level: 'workflow', halted, started, open, stopped, completed }),
					),
				),
			),
		),
	),
])

/**
 * Lists every {@link AdmissionSubject}, the finite domain the `RUN_ADMISSIONS` table settles
 * over.
 */
export const ADMISSION_SUBJECTS: readonly AdmissionSubject[] = Object.freeze(
	RUN_READINESSES.flatMap((tree) =>
		BOOLEAN_VALUES.flatMap((valid) =>
			RUN_CLAIMS.flatMap((claim) =>
				BOOLEAN_VALUES.map((aborted) => Object.freeze({ tree, valid, claim, aborted })),
			),
		),
	),
)

/**
 * Lists every {@link SettlementSubject}, the finite domain the `ATTEMPT_SETTLEMENTS` table
 * settles over.
 */
export const SETTLEMENT_SUBJECTS: readonly SettlementSubject[] = Object.freeze(
	BOOLEAN_VALUES.flatMap((aborted) =>
		BOOLEAN_VALUES.flatMap((expired) =>
			BOOLEAN_VALUES.flatMap((rejected) =>
				BOOLEAN_VALUES.map((retryable) => Object.freeze({ aborted, expired, rejected, retryable })),
			),
		),
	),
)

// === Tables

/**
 * Holds the task lifecycle table: which status a task moves to when it takes an event.
 *
 * @remarks
 * Reads a {@link TransitionSubject}. Each rule's `id` field joins the table's `id` field and the
 * row number, as in the `taskLifecycle-7` id. Each conclusion asserts the `to` status and one of
 * two complementary flags: the `accepted` flag set to the `true` value on an accepted event, or the
 * `refused` flag set to the `true` value on a refused one; a refused rule concludes the subject's
 * own `from` status. Two flags stand in for one boolean because the reason engine refuses a
 * conclusion that asserts a `false` value, and a read of a derived key stays positive
 * (`equals true` or `not true` form).
 */
export const TASK_TRANSITIONS: LogicalDefinition = Object.freeze({
	reasoning: 'logical',
	id: 'taskLifecycle',
	name: 'Task lifecycle',
	description: 'Decides the status a task moves to when it takes an event.',
	strategy: 'forward',
	rules: Object.freeze([
		Object.freeze({
			id: 'taskLifecycle-1',
			name: 'Start of a pending task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'pending' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'running' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-2',
			name: 'Completion refused on a pending task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'pending' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'pending' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-3',
			name: 'Failure refused on a pending task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'pending' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'pending' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-4',
			name: 'Skip of a pending task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'pending' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'skip' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-5',
			name: 'Stop of a pending task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'pending' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-6',
			name: 'Retry of a running task within its budget',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'running' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'retryable', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'running' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-7',
			name: 'Retry refused on a running task past its budget',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'running' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'retryable', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'running' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-8',
			name: 'Completion of a running task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'running' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'completed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-9',
			name: 'Failure of a running task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'running' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'failed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-10',
			name: 'Skip of a running task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'running' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'skip' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-11',
			name: 'Stop of a running task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'running' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'accepted', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-12',
			name: 'Start refused on a completed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'completed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'completed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-13',
			name: 'Completion refused on a completed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'completed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'completed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-14',
			name: 'Failure refused on a completed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'completed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'completed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-15',
			name: 'Skip refused on a completed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'completed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'skip' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'completed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-16',
			name: 'Stop refused on a completed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'completed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'completed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-17',
			name: 'Start refused on a failed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'failed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'failed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-18',
			name: 'Completion refused on a failed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'failed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'failed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-19',
			name: 'Failure refused on a failed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'failed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'failed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-20',
			name: 'Skip refused on a failed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'failed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'skip' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'failed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-21',
			name: 'Stop refused on a failed task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'failed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'failed' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-22',
			name: 'Start refused on a skipped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'skipped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-23',
			name: 'Completion refused on a skipped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'skipped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-24',
			name: 'Failure refused on a skipped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'skipped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-25',
			name: 'Skip refused on a skipped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'skipped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'skip' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-26',
			name: 'Stop refused on a skipped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'skipped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'skipped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-27',
			name: 'Start refused on a stopped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'stopped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-28',
			name: 'Completion refused on a stopped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'stopped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-29',
			name: 'Failure refused on a stopped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'stopped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-30',
			name: 'Skip refused on a stopped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'stopped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'skip' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'taskLifecycle-31',
			name: 'Stop refused on a stopped task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'from', operator: 'equals', value: 'stopped' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'to', operator: 'equals', value: 'stopped' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
	]),
})

/**
 * Holds the status derivation table: which status a phase or a workflow derives from its
 * presence flags.
 *
 * @remarks
 * Reads a {@link PhasePresence} or a {@link WorkflowPresence}. Each rule's `id` field joins the
 * table's `id` field and the row number, as in the `statusDerivation-7` id. Each conclusion
 * asserts the `status` field.
 */
export const STATUS_DERIVATIONS: LogicalDefinition = Object.freeze({
	reasoning: 'logical',
	id: 'statusDerivation',
	name: 'Status derivation',
	description: 'Derives the status of a phase or a workflow from which statuses its children hold.',
	strategy: 'forward',
	rules: Object.freeze([
		Object.freeze({
			id: 'statusDerivation-1',
			name: 'Pending phase',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'phase' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'pending' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-2',
			name: 'Running phase',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'phase' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'running' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-3',
			name: 'Failed phase',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'phase' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'failed', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'failed' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-4',
			name: 'Stopped phase',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'phase' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'failed', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'stopped', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'stopped' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-5',
			name: 'Completed phase',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'phase' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'failed', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'stopped', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'completed', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'completed' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-6',
			name: 'Skipped phase',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'phase' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'failed', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'stopped', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'completed', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'skipped' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-7',
			name: 'Failed workflow',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'workflow' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'halted', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'failed' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-8',
			name: 'Pending workflow',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'workflow' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'halted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'pending' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-9',
			name: 'Running workflow',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'workflow' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'halted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'running' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-10',
			name: 'Stopped workflow',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'workflow' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'halted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'stopped', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'stopped' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-11',
			name: 'Completed workflow',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'workflow' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'halted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'stopped', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'completed', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'completed' }),
			}),
		}),
		Object.freeze({
			id: 'statusDerivation-12',
			name: 'Skipped workflow',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'level', operator: 'equals', value: 'workflow' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'halted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'started', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'open', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'stopped', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'completed', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'status', operator: 'equals', value: 'skipped' }),
			}),
		}),
	]),
})

/**
 * Holds the run admission table: whether a run enters, whether it stops before its first
 * dispatch, and the code a refusal carries.
 *
 * @remarks
 * Reads an {@link AdmissionSubject}. Each rule's `id` field joins the table's `id` field and the
 * row number, as in the `runAdmission-8` id. A refusal asserts the `refused` flag set to the `true`
 * value and the `code` field. An admission asserts the `admitted` flag set to the `true` value and
 * one of the complementary `stopped` and `dispatched` flags set to the `true` value. Flags stand in
 * for booleans because the reason engine refuses a conclusion that asserts a `false` value.
 */
export const RUN_ADMISSIONS: LogicalDefinition = Object.freeze({
	reasoning: 'logical',
	id: 'runAdmission',
	name: 'Run admission',
	description: 'Decides whether a run enters and whether it stops before its first dispatch.',
	strategy: 'forward',
	rules: Object.freeze([
		Object.freeze({
			id: 'runAdmission-1',
			name: 'Refusal of a tree with an unresolved behavior',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'unresolved' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'TRANSITION' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-2',
			name: 'Refusal of a running tree',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'running' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'TRANSITION' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-3',
			name: 'Refusal of a terminal tree',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'terminal' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'TRANSITION' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-4',
			name: 'Refusal of a destroyed tree',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'destroyed' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'TRANSITION' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-5',
			name: 'Refusal of a tree with no task',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'empty' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'SCHEDULE' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-6',
			name: 'Refusal of a bound out of range',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'ready' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'valid', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'SCHEDULE' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-7',
			name: 'Refusal of a lost claim',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'ready' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'valid', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'claim', operator: 'equals', value: 'lost' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'refused', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'code', operator: 'equals', value: 'CLAIM' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-8',
			name: 'Stop on an unknown claim',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'ready' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'valid', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'claim', operator: 'equals', value: 'unknown' }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'admitted', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'stopped', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-9',
			name: 'Stop on an abort before dispatch',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'ready' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'valid', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'claim', operator: 'equals', value: 'claimed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'admitted', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'stopped', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'runAdmission-10',
			name: 'Admission of a ready tree',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'tree', operator: 'equals', value: 'ready' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'valid', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'claim', operator: 'equals', value: 'claimed' }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'admitted', operator: 'equals', value: true }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'dispatched', operator: 'equals', value: true }),
					}),
				]),
			}),
		}),
	]),
})

/**
 * Holds the attempt settlement table: which event a task takes when one attempt ends, and the
 * origin a `fail` event records.
 *
 * @remarks
 * Reads a {@link SettlementSubject}, with abort ahead of expiry ahead of rejection. Each rule's
 * `id` field joins the table's `id` field and the row number, as in the `attemptSettlement-3` id.
 * Each conclusion asserts the `event` field and, on a `fail` event, the `origin` field.
 */
export const ATTEMPT_SETTLEMENTS: LogicalDefinition = Object.freeze({
	reasoning: 'logical',
	id: 'attemptSettlement',
	name: 'Attempt settlement',
	description: 'Decides which event a task takes when one attempt ends.',
	strategy: 'forward',
	rules: Object.freeze([
		Object.freeze({
			id: 'attemptSettlement-1',
			name: 'Stop of an aborted attempt',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'event', operator: 'equals', value: 'stop' }),
			}),
		}),
		Object.freeze({
			id: 'attemptSettlement-2',
			name: 'Retry of an expired attempt',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'expired', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'retryable', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
			}),
		}),
		Object.freeze({
			id: 'attemptSettlement-3',
			name: 'Failure of an expired attempt',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'expired', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'retryable', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'origin', operator: 'equals', value: 'timeout' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'attemptSettlement-4',
			name: 'Retry of a rejected attempt',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'expired', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'rejected', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'retryable', operator: 'equals', value: true }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'event', operator: 'equals', value: 'start' }),
			}),
		}),
		Object.freeze({
			id: 'attemptSettlement-5',
			name: 'Failure of a rejected attempt',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'expired', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'rejected', operator: 'equals', value: true }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'retryable', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'compound',
				operator: 'and',
				operands: Object.freeze([
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'event', operator: 'equals', value: 'fail' }),
					}),
					Object.freeze({
						form: 'atom',
						check: Object.freeze({ field: 'origin', operator: 'equals', value: 'handler' }),
					}),
				]),
			}),
		}),
		Object.freeze({
			id: 'attemptSettlement-6',
			name: 'Completion of an attempt',
			premises: Object.freeze([
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'aborted', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'expired', operator: 'equals', value: false }),
				}),
				Object.freeze({
					form: 'atom',
					check: Object.freeze({ field: 'rejected', operator: 'equals', value: false }),
				}),
			]),
			conclusion: Object.freeze({
				form: 'atom',
				check: Object.freeze({ field: 'event', operator: 'equals', value: 'complete' }),
			}),
		}),
	]),
})

// === Stores

/**
 * Holds the width the sequence of a journal entry id is zero-padded to: the digit count of the
 * greatest safe integer, so ids sort as text in sequence order for every safe sequence.
 */
export const ENTRY_SEQUENCE_WIDTH: number = String(Number.MAX_SAFE_INTEGER).length

/** Lists every {@link WorkflowEntryEvent} literal a journal entry records. */
export const WORKFLOW_ENTRY_EVENTS: readonly WorkflowEntryEvent[] = Object.freeze([
	'execute',
	...LIFECYCLE_EVENTS,
	'add',
	'remove',
	'move',
	'update',
	'pause',
	'resume',
	'restore',
])

/**
 * Holds the table schema a workflow database is created over: the journal `entries` field, the
 * snapshot cache `snapshots` field, and the run queue's pending-work index `jobs` field.
 *
 * @remarks
 * Pass it as the `tables` option of the `createDatabase` function from the `@orkestrel/database`
 * package. The `entry` and `snapshot` columns are opaque JSON, so a store admits each value it
 * reads. The `jobs` columns match the `StoredEntry` rows of the `@orkestrel/queue` package, whose
 * `input` field is the run id.
 *
 * @example
 * ```ts
 * const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
 * const storage = createWorkflowStorage({ database })
 * ```
 */
export const WORKFLOW_TABLES: WorkflowTableMap = Object.freeze({
	entries: Object.freeze({
		id: stringShape({ min: 1 }),
		run: stringShape({ min: 1 }),
		sequence: integerShape({ min: 0, max: Number.MAX_SAFE_INTEGER }),
		entry: rawShape({}),
	}),
	snapshots: Object.freeze({
		id: stringShape({ min: 1 }),
		snapshot: rawShape({}),
	}),
	jobs: Object.freeze({
		id: stringShape(),
		input: stringShape(),
		attempts: integerShape({ min: 0, max: Number.MAX_SAFE_INTEGER }),
	}),
})

// === Runner

/**
 * Names the queue concurrency an unbounded phase or run queue takes: the largest safe integer,
 * which `@orkestrel/queue` package admits and which spawns only one loop per accepted entry.
 */
export const UNBOUNDED_CONCURRENCY: number = Number.MAX_SAFE_INTEGER

/**
 * Lists the workflow, phase, and task events that can open a paused gate: a `resume` event, a
 * `skip` event, and a `stop` event.
 */
export const GATE_EVENTS = Object.freeze(['resume', 'skip', 'stop'] as const)

/**
 * Holds how many times a journal write that a retryable driver refusal left unstored is written
 * again, each after a read of the run's own claim.
 *
 * @remarks
 * The bound is a same-process backstop. When a second process opens one SQLite file, that consumer
 * sets the driver `timeout` option of the `createSQLiteDriver` function; the retries do not replace
 * it.
 */
export const JOURNAL_RETRIES: number = 3
