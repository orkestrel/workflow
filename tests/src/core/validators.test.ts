import {
	isLifecycleEvent,
	isLifecycleStatus,
	LIFECYCLE_EVENTS,
	WORKFLOW_ENTRY_EVENTS,
	isPhaseContext,
	isPhaseSnapshot,
	isReasonHolder,
	isTaskActivity,
	isTaskActivityInput,
	isTaskContext,
	isTaskFailure,
	isTaskProgress,
	isTaskResult,
	isTaskSnapshot,
	isTaskSpanList,
	isWorkflowContext,
	isWorkflowSnapshot,
} from '@src/core'
import { isAbortHandle, isAttempt } from '@src/core'
import {
	createInMemoryWorkflowJournalStore,
	createInMemoryWorkflowSnapshotStore,
	createInMemoryWorkflowStorage,
	isBulkStore,
	isWorkflowStorage,
} from '@src/core'
import {
	ATTEMPT_SETTLEMENTS,
	createLifecycle,
	createWorkflow,
	isClock,
	isLifecycle,
	isPhase,
	isSnapshotStore,
	isTask,
	isWorkflow,
	RUN_ADMISSIONS,
	STATUS_DERIVATIONS,
	TASK_TRANSITIONS,
} from '@src/core'
import {
	isPhaseDefinition,
	isPhaseUpdate,
	isSequence,
	isTaskDefinition,
	isTaskUpdate,
	isWorkflowDatabase,
	isWorkflowEntry,
	phaseDefinitionContract,
	phaseUpdateContract,
	taskDefinitionContract,
	taskUpdateContract,
	WORKFLOW_TABLES,
} from '@src/core'
import type { WorkflowRunnerEventMap } from '@src/core'
import {
	createFlowPacer,
	isEmitterErrorHandler,
	isEmitterHooks,
	isFlowPacer,
	isWorkflowRegistry,
} from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'
import { ENTRY_FIXTURE } from '../../setup.js'

const WORKFLOW_CONTEXT = { id: 'release', name: 'Release' }
const PHASE_CONTEXT = { id: 'build', name: 'Build', workflow: WORKFLOW_CONTEXT }
const TASK_CONTEXT = { id: 'compile', name: 'Compile', phase: PHASE_CONTEXT }
const COMPLETED_RESULT = {
	task: TASK_CONTEXT,
	phase: PHASE_CONTEXT,
	workflow: WORKFLOW_CONTEXT,
	status: 'completed',
	result: { success: true, value: 'built' },
	timestamp: 20,
}
const FAILED_RESULT = {
	...COMPLETED_RESULT,
	status: 'failed',
	result: { success: false, error: { origin: 'handler', message: 'Compiler exited 2' } },
}
const ACTIVITY = {
	operations: [{ id: 'emit', name: 'Emit files', started: 10 }],
	constraints: [],
	updated: 12,
}
const PENDING_TASK = {
	id: 'compile',
	name: 'Compile',
	status: 'pending',
	metadata: {},
	attempts: 0,
	retries: 1,
	timeout: 5000,
}
const COMPLETED_TASK = {
	...PENDING_TASK,
	status: 'completed',
	attempts: 1,
	activity: ACTIVITY,
	result: COMPLETED_RESULT,
}
const PHASE_SNAPSHOT = {
	id: 'build',
	name: 'Build',
	status: 'completed',
	bail: false,
	tasks: [COMPLETED_TASK],
}
const WORKFLOW_SNAPSHOT = {
	id: 'release',
	name: 'Release',
	status: 'completed',
	bail: false,
	paused: false,
	phases: [PHASE_SNAPSHOT],
	sequence: 4,
	created: 1,
	updated: 20,
}
const LIFECYCLE_MEMBERS = {
	definitions: [],
	transition: Math.abs,
	derive: Math.abs,
	admit: Math.abs,
	settle: Math.abs,
}
const STORE_MEMBERS = { get: Math.abs, set: Math.abs, delete: Math.abs }
const TASK_SHELL = {
	snapshot: Math.abs,
	context: TASK_CONTEXT,
	status: 'pending',
	phase: {},
	workflow: {},
	paused: false,
}
const TASK_MEMBERS = { ...TASK_SHELL, emitter: {} }
const UNREADABLE: PropertyDescriptor = {
	enumerable: true,
	get: () => {
		throw new Error('unreadable')
	},
}

describe('isReasonHolder', () => {
	it('accepts an engine whose `reason` method sits on its prototype', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()] })
		expect(isReasonHolder(reason)).toBe(true)
		reason.destroy()
	})

	it('accepts a plain object and a function carrying a function-valued `reason` member', () => {
		expect([
			isReasonHolder({ reason: () => undefined }),
			isReasonHolder(Object.assign(() => undefined, { reason: () => undefined })),
		]).toStrictEqual([true, true])
	})

	it.for<[string, unknown]>([
		['an `undefined` value', undefined],
		['a `null` value', null],
		['a string', 'reason'],
		['an object without a `reason` member', { validate: () => undefined }],
		['an object whose `reason` member is a string', { reason: 'logical' }],
		['an array carrying a `reason` member', Object.assign([], { reason: () => undefined })],
	])('rejects %s', ([, value]) => {
		expect(isReasonHolder(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable({ reason: () => undefined }, {})
		revocable.revoke()
		const throwing = Object.defineProperty({}, 'reason', {
			get: () => {
				throw new Error('unreadable')
			},
		})
		expect([isReasonHolder(revocable.proxy), isReasonHolder(throwing)]).toStrictEqual([
			false,
			false,
		])
	})

	it('admits extra members and refuses a missing or mistyped `reason` member', () => {
		const { proxy, revoke } = Proxy.revocable({ reason: Math.abs }, {})
		revoke()
		const refused = [
			{},
			{ reason: 'logical' },
			Object.assign([], { reason: Math.abs }),
			Object.defineProperty({}, 'reason', UNREADABLE),
			proxy,
			null,
		]
		expect(
			[
				{ reason: Math.abs },
				{ reason: Math.abs, name: 'engine' },
				Object.create({ reason: Math.abs }),
				Object.assign(() => undefined, { reason: Math.abs }),
			].map(isReasonHolder),
		).toStrictEqual([true, true, true, true])
		expect(refused.map(isReasonHolder)).toStrictEqual(refused.map(() => false))
	})
})

describe('isLifecycleStatus', () => {
	it('accepts each status of the catalog and rejects any other value', () => {
		expect(
			['pending', 'running', 'completed', 'failed', 'skipped', 'stopped'].every(isLifecycleStatus),
		).toBe(true)
		expect([isLifecycleStatus('paused'), isLifecycleStatus(undefined)]).toStrictEqual([
			false,
			false,
		])
	})

	it('accepts exactly the six status strings and refuses near spellings and other values', () => {
		const refused = [
			'Running',
			' running',
			'paused',
			'',
			0,
			-0,
			Number.NaN,
			true,
			null,
			['running'],
		]
		expect(
			['pending', 'running', 'completed', 'failed', 'skipped', 'stopped'].map(isLifecycleStatus),
		).toStrictEqual([true, true, true, true, true, true])
		expect(refused.map(isLifecycleStatus)).toStrictEqual(refused.map(() => false))
	})
})

describe('isLifecycleEvent', () => {
	it('accepts each event of the catalog and rejects every other journal event and value', () => {
		const others = WORKFLOW_ENTRY_EVENTS.filter(
			(event) => !LIFECYCLE_EVENTS.some((candidate) => candidate === event),
		)
		expect([
			LIFECYCLE_EVENTS.every(isLifecycleEvent),
			others.some(isLifecycleEvent),
			others,
		]).toStrictEqual([
			true,
			false,
			['execute', 'add', 'remove', 'move', 'update', 'pause', 'resume', 'restore'],
		])
		expect([isLifecycleEvent('running'), isLifecycleEvent(undefined)]).toStrictEqual([false, false])
	})

	it('accepts exactly the five event strings and refuses near spellings and other values', () => {
		const refused = ['Fail', 'fail ', 'restore', '', 0, Number.NaN, false, null, ['fail']]
		expect(['start', 'complete', 'fail', 'skip', 'stop'].map(isLifecycleEvent)).toStrictEqual([
			true,
			true,
			true,
			true,
			true,
		])
		expect(refused.map(isLifecycleEvent)).toStrictEqual(refused.map(() => false))
	})
})

describe('isWorkflowContext', () => {
	it('accepts an identity with and without a description', () => {
		expect([
			isWorkflowContext(WORKFLOW_CONTEXT),
			isWorkflowContext({ ...WORKFLOW_CONTEXT, description: 'Ships the build' }),
		]).toStrictEqual([true, true])
	})

	it.for<[string, unknown]>([
		['an empty `id` field', { ...WORKFLOW_CONTEXT, id: '' }],
		['an empty `name` field', { ...WORKFLOW_CONTEXT, name: '' }],
		['a non-string `description` field', { ...WORKFLOW_CONTEXT, description: 4 }],
		['an undeclared key', { ...WORKFLOW_CONTEXT, phases: [] }],
		['a string', 'release'],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowContext(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(WORKFLOW_CONTEXT, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...WORKFLOW_CONTEXT }, 'id', UNREADABLE)
		expect([isWorkflowContext(throwing), isWorkflowContext(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isPhaseContext', () => {
	it('accepts a context carrying the workflow lineage', () => {
		expect(isPhaseContext(PHASE_CONTEXT)).toBe(true)
	})

	it.for<[string, unknown]>([
		['a missing workflow lineage', WORKFLOW_CONTEXT],
		['an empty `id` field', { ...PHASE_CONTEXT, id: '' }],
		['an empty `name` field', { ...PHASE_CONTEXT, name: '' }],
		['a non-string `description` field', { ...PHASE_CONTEXT, description: 4 }],
		['an undeclared key', { ...PHASE_CONTEXT, tasks: [] }],
		[
			'a present but malformed `workflow` lineage',
			{ ...PHASE_CONTEXT, workflow: { ...WORKFLOW_CONTEXT, id: '' } },
		],
	])('rejects %s', ([, value]) => {
		expect(isPhaseContext(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(PHASE_CONTEXT, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...PHASE_CONTEXT }, 'workflow', UNREADABLE)
		expect([isPhaseContext(throwing), isPhaseContext(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isTaskContext', () => {
	it('accepts a context carrying the phase lineage', () => {
		expect(isTaskContext(TASK_CONTEXT)).toBe(true)
	})

	it.for<[string, unknown]>([
		['a phase lineage missing its workflow', { ...TASK_CONTEXT, phase: WORKFLOW_CONTEXT }],
		['an empty `id` field', { ...TASK_CONTEXT, id: '' }],
		['an empty `name` field', { ...TASK_CONTEXT, name: '' }],
		['a non-string `description` field', { ...TASK_CONTEXT, description: 4 }],
		['an undeclared key', { ...TASK_CONTEXT, workflow: WORKFLOW_CONTEXT }],
		[
			'a present but malformed `workflow` lineage',
			{ ...TASK_CONTEXT, phase: { ...PHASE_CONTEXT, workflow: { ...WORKFLOW_CONTEXT, name: '' } } },
		],
	])('rejects %s', ([, value]) => {
		expect(isTaskContext(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(TASK_CONTEXT, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...TASK_CONTEXT }, 'phase', UNREADABLE)
		expect([isTaskContext(throwing), isTaskContext(revocable.proxy)]).toStrictEqual([false, false])
	})
})

describe('isTaskFailure', () => {
	it('accepts each origin and rejects an unknown origin, an empty message, and an extra key', () => {
		expect(
			['handler', 'timeout', 'recovery'].every((origin) =>
				isTaskFailure({ origin, message: 'Compiler exited 2' }),
			),
		).toBe(true)
		expect(isTaskFailure({ origin: 'queue', message: 'Compiler exited 2' })).toBe(false)
		expect(isTaskFailure({ origin: 'handler', message: '' })).toBe(false)
		expect(isTaskFailure({ origin: 'handler', message: 'Exit 2', stack: 'at tsc' })).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const failure = { origin: 'handler', message: 'Compiler exited 2' }
		const revocable = Proxy.revocable(failure, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...failure }, 'message', UNREADABLE)
		expect([isTaskFailure(throwing), isTaskFailure(revocable.proxy)]).toStrictEqual([false, false])
	})
})

describe('isTaskResult', () => {
	it('accepts a completed and a failed result and a skipped result without an outcome', () => {
		const skipped = { ...COMPLETED_RESULT, status: 'skipped', result: undefined }
		const { result: _result, ...bare } = skipped
		expect([
			isTaskResult(COMPLETED_RESULT),
			isTaskResult(FAILED_RESULT),
			isTaskResult(bare),
		]).toStrictEqual([true, true, true])
	})

	it.for<[string, unknown]>([
		['a completed status boxing a failure', { ...COMPLETED_RESULT, result: FAILED_RESULT.result }],
		['a failed status boxing a success', { ...FAILED_RESULT, result: COMPLETED_RESULT.result }],
		[
			'a completed status boxing a value under a `false` flag',
			{ ...COMPLETED_RESULT, result: { success: false, value: 'built' } },
		],
		[
			'a failed status boxing an error under a `true` flag',
			{ ...FAILED_RESULT, result: { success: true, error: FAILED_RESULT.result.error } },
		],
		[
			'a failure of an unknown origin',
			{ ...FAILED_RESULT, result: { success: false, error: { origin: 'queue', message: 'Full' } } },
		],
		['a skipped status boxing an outcome', { ...COMPLETED_RESULT, status: 'skipped' }],
		['a completed status with no outcome', { ...COMPLETED_RESULT, result: undefined }],
		[
			'a success boxing no JSON value',
			{ ...COMPLETED_RESULT, result: { success: true, value: NaN } },
		],
		['a negative timestamp', { ...COMPLETED_RESULT, timestamp: -1 }],
		[
			'a task lineage naming another phase',
			{ ...COMPLETED_RESULT, task: { ...TASK_CONTEXT, phase: { ...PHASE_CONTEXT, id: 'test' } } },
		],
		[
			'a task lineage naming another workflow',
			{
				...COMPLETED_RESULT,
				task: {
					...TASK_CONTEXT,
					phase: { ...PHASE_CONTEXT, workflow: { id: 'other', name: 'Other' } },
				},
			},
		],
		[
			'a phase lineage naming another workflow',
			{
				...COMPLETED_RESULT,
				phase: { ...PHASE_CONTEXT, workflow: { id: 'other', name: 'Other' } },
			},
		],
		['an extra key', { ...COMPLETED_RESULT, attempt: 1 }],
		[
			'a status outside the catalog with no outcome',
			{ ...COMPLETED_RESULT, status: 'paused', result: undefined },
		],
		['a `NaN` timestamp', { ...COMPLETED_RESULT, timestamp: Number.NaN }],
		['an infinite timestamp', { ...COMPLETED_RESULT, timestamp: Number.POSITIVE_INFINITY }],
		['a task context that is no record', { ...COMPLETED_RESULT, task: 'compile' }],
		['a phase context that is no record', { ...COMPLETED_RESULT, phase: 'build' }],
		['a workflow context that is no record', { ...COMPLETED_RESULT, workflow: 'release' }],
		[
			'a task context with an empty `id` field',
			{ ...COMPLETED_RESULT, task: { ...TASK_CONTEXT, id: '' } },
		],
		[
			'a phase context with an undeclared key',
			{ ...COMPLETED_RESULT, phase: { ...PHASE_CONTEXT, tasks: [] } },
		],
		[
			'a workflow context with an undeclared key',
			{ ...COMPLETED_RESULT, workflow: { ...WORKFLOW_CONTEXT, phases: [] } },
		],
		[
			'an extra key inside a boxed success',
			{ ...COMPLETED_RESULT, result: { ...COMPLETED_RESULT.result, cached: true } },
		],
		[
			'an extra key inside a boxed failure',
			{ ...FAILED_RESULT, result: { ...FAILED_RESULT.result, cached: true } },
		],
	])('rejects %s', ([, value]) => {
		expect(isTaskResult(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(COMPLETED_RESULT, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...COMPLETED_RESULT }, 'status', UNREADABLE)
		expect([isTaskResult(throwing), isTaskResult(revocable.proxy)]).toStrictEqual([false, false])
	})
})

describe('isTaskSpanList', () => {
	it('accepts an empty list and a list of uniquely identified spans', () => {
		expect([isTaskSpanList([]), isTaskSpanList(ACTIVITY.operations)]).toStrictEqual([true, true])
	})

	it.for<[string, unknown]>([
		['a repeated id', [...ACTIVITY.operations, ...ACTIVITY.operations]],
		['a negative start', [{ id: 'emit', name: 'Emit files', started: -1 }]],
		['a missing start', [{ id: 'emit', name: 'Emit files' }]],
		['an empty `id` field', [{ id: '', name: 'Emit files', started: 10 }]],
		['an empty `name` field', [{ id: 'emit', name: '', started: 10 }]],
		['an undeclared key', [{ id: 'emit', name: 'Emit files', started: 10, ended: 12 }]],
		['a span that is no list', { id: 'emit', name: 'Emit files', started: 10 }],
		['an empty typed array', new Uint8Array(0)],
	])('rejects %s', ([, value]) => {
		expect(isTaskSpanList(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(ACTIVITY.operations, {})
		revocable.revoke()
		const throwing = [Object.defineProperty({ name: 'Emit files', started: 10 }, 'id', UNREADABLE)]
		expect([isTaskSpanList(throwing), isTaskSpanList(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isTaskProgress', () => {
	it('accepts a progress under its total', () => {
		expect(isTaskProgress({ progress: 2, total: 5, message: 'Two of five files' })).toBe(true)
	})

	it.for<[string, unknown]>([
		['a smaller total', { progress: 5, total: 2 }],
		['an infinite progress', { progress: Number.POSITIVE_INFINITY }],
		['a negative progress', { progress: -1 }],
		['an empty message', { progress: 2, message: '' }],
		['an infinite total', { progress: 2, total: Number.POSITIVE_INFINITY }],
		['an undeclared key', { progress: 2, done: false }],
	])('rejects %s', ([, value]) => {
		expect(isTaskProgress(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable({ progress: 2, total: 5 }, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ total: 5 }, 'progress', UNREADABLE)
		expect([isTaskProgress(throwing), isTaskProgress(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isTaskActivityInput', () => {
	it('accepts an empty frame and a full frame and rejects an unknown key, an empty note, a malformed progress, and a malformed span list', () => {
		expect(isTaskActivityInput({})).toBe(true)
		expect(
			isTaskActivityInput({
				note: 'Compiling',
				progress: { progress: 2, total: 5 },
				operations: ACTIVITY.operations,
				constraints: [],
			}),
		).toBe(true)
		expect(isTaskActivityInput({ updated: 12 })).toBe(false)
		expect(isTaskActivityInput({ note: '' })).toBe(false)
		expect(isTaskActivityInput({ operations: [{ id: 'emit' }] })).toBe(false)
		expect(isTaskActivityInput({ constraints: [{ id: 'emit' }] })).toBe(false)
		expect(isTaskActivityInput({ progress: { progress: 5, total: 2 } })).toBe(false)
	})

	it('rejects an operation and a constraint sharing one id', () => {
		expect(
			isTaskActivityInput({ operations: ACTIVITY.operations, constraints: ACTIVITY.operations }),
		).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable({ note: 'Compiling' }, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ operations: [] }, 'note', UNREADABLE)
		expect([isTaskActivityInput(throwing), isTaskActivityInput(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isTaskActivity', () => {
	it('requires both span lists and a non-negative `updated` stamp', () => {
		expect(isTaskActivity(ACTIVITY)).toBe(true)
		expect(isTaskActivity({ operations: [], updated: 12 })).toBe(false)
		expect(isTaskActivity({ constraints: [], updated: 12 })).toBe(false)
		expect(isTaskActivity({ operations: [], constraints: [] })).toBe(false)
		expect(isTaskActivity({ ...ACTIVITY, updated: -1 })).toBe(false)
	})

	it('rejects an operation and a constraint sharing one id', () => {
		expect(isTaskActivity({ ...ACTIVITY, constraints: ACTIVITY.operations })).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(ACTIVITY, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...ACTIVITY }, 'updated', UNREADABLE)
		expect([isTaskActivity(throwing), isTaskActivity(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isTaskSnapshot', () => {
	it.for<[string, unknown]>([
		['a pending task without activity', PENDING_TASK],
		['a completed task with activity and a result', COMPLETED_TASK],
		[
			'a failed task with activity and a result',
			{ ...COMPLETED_TASK, status: 'failed', result: FAILED_RESULT },
		],
		[
			'a running task with activity',
			{ ...PENDING_TASK, status: 'running', attempts: 2, activity: ACTIVITY },
		],
		[
			'a task skipped while running',
			{ ...PENDING_TASK, status: 'skipped', attempts: 1, activity: ACTIVITY },
		],
		['a task stopped while pending', { ...PENDING_TASK, status: 'stopped' }],
		['a recovered pending task with an attempt left', { ...PENDING_TASK, attempts: 1 }],
	])('accepts %s', ([, value]) => {
		expect(isTaskSnapshot(value)).toBe(true)
	})

	it.for<[string, unknown]>([
		['a pending task with activity', { ...PENDING_TASK, activity: ACTIVITY }],
		['a running task without activity', { ...PENDING_TASK, status: 'running', attempts: 1 }],
		['a completed task without a result', { ...COMPLETED_TASK, result: undefined }],
		['a skipped task with a result', { ...COMPLETED_TASK, status: 'skipped' }],
		['a result whose status differs', { ...COMPLETED_TASK, status: 'failed' }],
		['a result naming another task', { ...COMPLETED_TASK, name: 'Compile sources' }],
		['attempts past the retry budget', { ...COMPLETED_TASK, attempts: 3 }],
		['a pending task with no attempt left', { ...PENDING_TASK, attempts: 2 }],
		[
			'a running task with no attempt consumed',
			{ ...PENDING_TASK, status: 'running', activity: ACTIVITY },
		],
		['a fractional attempt count', { ...PENDING_TASK, attempts: 0.5 }],
		['a negative attempt count', { ...PENDING_TASK, attempts: -1 }],
		[
			'a pending task without `retries` that spent its one attempt',
			{ ...PENDING_TASK, retries: undefined, attempts: 1 },
		],
		[
			'a running task with malformed activity',
			{ ...PENDING_TASK, status: 'running', attempts: 1, activity: { operations: [] } },
		],
		['a zero `timeout`', { ...PENDING_TASK, timeout: 0 }],
		['a negative `retries`', { ...PENDING_TASK, retries: -1 }],
		['an empty `behavior`', { ...PENDING_TASK, behavior: '' }],
		['a metadata array', { ...PENDING_TASK, metadata: [] }],
		['an unknown status', { ...PENDING_TASK, status: 'paused' }],
		['an extra key', { ...PENDING_TASK, handler: 'tsc' }],
		['an empty `id` field', { ...PENDING_TASK, id: '' }],
		['an empty `name` field', { ...PENDING_TASK, name: '' }],
		['a non-string `description` field', { ...PENDING_TASK, description: 4 }],
	])('rejects %s', ([, value]) => {
		expect(isTaskSnapshot(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(PENDING_TASK, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...PENDING_TASK }, 'metadata', UNREADABLE)
		expect([isTaskSnapshot(throwing), isTaskSnapshot(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isPhaseSnapshot', () => {
	it('accepts a settled phase and a phase stopped by an override', () => {
		expect(isPhaseSnapshot(PHASE_SNAPSHOT)).toBe(true)
		expect(
			isPhaseSnapshot({
				...PHASE_SNAPSHOT,
				status: 'stopped',
				override: 'stopped',
				concurrency: 2,
			}),
		).toBe(true)
	})

	it.for<[string, unknown]>([
		['a `completed` override', { ...PHASE_SNAPSHOT, override: 'completed' }],
		['an override the status differs from', { ...PHASE_SNAPSHOT, override: 'skipped' }],
		['a repeated task id', { ...PHASE_SNAPSHOT, tasks: [COMPLETED_TASK, COMPLETED_TASK] }],
		['a zero `concurrency`', { ...PHASE_SNAPSHOT, concurrency: 0 }],
		['a missing `bail`', { ...PHASE_SNAPSHOT, bail: undefined }],
		['a task result naming another phase', { ...PHASE_SNAPSHOT, name: 'Build all' }],
		['a malformed task', { ...PHASE_SNAPSHOT, tasks: [{ ...COMPLETED_TASK, attempts: -1 }] }],
		['an undeclared key', { ...PHASE_SNAPSHOT, workflow: 'release' }],
		['an empty `id` field', { ...PHASE_SNAPSHOT, tasks: [], id: '' }],
		['an empty `name` field', { ...PHASE_SNAPSHOT, tasks: [], name: '' }],
		['a non-string `description` field', { ...PHASE_SNAPSHOT, tasks: [], description: 4 }],
		['a status outside the catalog', { ...PHASE_SNAPSHOT, status: 'paused' }],
		['a `tasks` value that is no list', { ...PHASE_SNAPSHOT, tasks: COMPLETED_TASK }],
		[
			'a `tasks` value that is an empty typed array',
			{ ...PHASE_SNAPSHOT, tasks: new Uint8Array(0) },
		],
	])('rejects %s', ([, value]) => {
		expect(isPhaseSnapshot(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(PHASE_SNAPSHOT, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...PHASE_SNAPSHOT }, 'tasks', UNREADABLE)
		expect([isPhaseSnapshot(throwing), isPhaseSnapshot(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

describe('isWorkflowSnapshot', () => {
	it('accepts a settled workflow and a task-free workflow completed by an override', () => {
		expect(isWorkflowSnapshot(WORKFLOW_SNAPSHOT)).toBe(true)
		expect(
			isWorkflowSnapshot({ ...WORKFLOW_SNAPSHOT, override: 'completed', phases: [], sequence: 0 }),
		).toBe(true)
	})

	it.for<[string, unknown]>([
		['a `running` override', { ...WORKFLOW_SNAPSHOT, status: 'running', override: 'running' }],
		['an override the status differs from', { ...WORKFLOW_SNAPSHOT, override: 'stopped' }],
		['an `updated` stamp before `created`', { ...WORKFLOW_SNAPSHOT, updated: 0 }],
		['a negative `created` stamp', { ...WORKFLOW_SNAPSHOT, created: -1 }],
		['a fractional `sequence`', { ...WORKFLOW_SNAPSHOT, sequence: 1.5 }],
		['a negative `sequence`', { ...WORKFLOW_SNAPSHOT, sequence: -1 }],
		['a missing `paused` flag', { ...WORKFLOW_SNAPSHOT, paused: undefined }],
		['a repeated phase id', { ...WORKFLOW_SNAPSHOT, phases: [PHASE_SNAPSHOT, PHASE_SNAPSHOT] }],
		['a task result naming another workflow', { ...WORKFLOW_SNAPSHOT, id: 'release-2' }],
		['a malformed phase', { ...WORKFLOW_SNAPSHOT, phases: [{ ...PHASE_SNAPSHOT, bail: 'no' }] }],
		['an undeclared key', { ...WORKFLOW_SNAPSHOT, tasks: [] }],
		['an empty `id` field', { ...WORKFLOW_SNAPSHOT, phases: [], id: '' }],
		['an empty `name` field', { ...WORKFLOW_SNAPSHOT, phases: [], name: '' }],
		['a non-string `description` field', { ...WORKFLOW_SNAPSHOT, phases: [], description: 4 }],
		['a status outside the catalog', { ...WORKFLOW_SNAPSHOT, status: 'paused' }],
		['a non-boolean `bail` field', { ...WORKFLOW_SNAPSHOT, bail: 'no' }],
		['a `NaN` created stamp', { ...WORKFLOW_SNAPSHOT, created: Number.NaN }],
		['a `NaN` updated stamp', { ...WORKFLOW_SNAPSHOT, updated: Number.NaN }],
		['an infinite updated stamp', { ...WORKFLOW_SNAPSHOT, updated: Number.POSITIVE_INFINITY }],
		['a `phases` value that is no list', { ...WORKFLOW_SNAPSHOT, phases: PHASE_SNAPSHOT }],
		[
			'a `phases` value that is an empty typed array',
			{ ...WORKFLOW_SNAPSHOT, phases: new Uint8Array(0) },
		],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowSnapshot(value)).toBe(false)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable(WORKFLOW_SNAPSHOT, {})
		revocable.revoke()
		const throwing = Object.defineProperty({ ...WORKFLOW_SNAPSHOT }, 'phases', UNREADABLE)
		expect([isWorkflowSnapshot(throwing), isWorkflowSnapshot(revocable.proxy)]).toStrictEqual([
			false,
			false,
		])
	})
})

// === Entities

describe('isLifecycle', () => {
	it('accepts a built evaluator and an object carrying the definitions and four decision functions', () => {
		expect(isLifecycle(createLifecycle())).toBe(true)
		expect(
			isLifecycle({
				definitions: createLifecycle().definitions,
				transition: Math.abs,
				derive: Math.abs,
				admit: Math.abs,
				settle: Math.abs,
			}),
		).toBe(true)
		expect(isLifecycle(LIFECYCLE_MEMBERS)).toBe(true)
		expect(isLifecycle(Object.assign(() => undefined, LIFECYCLE_MEMBERS))).toBe(true)
	})

	it('returns `false` rather than throwing for a revoked proxy and a throwing accessor', () => {
		const { proxy, revoke } = Proxy.revocable({ ...LIFECYCLE_MEMBERS }, {})
		revoke()
		const throwing = Object.defineProperty({ ...LIFECYCLE_MEMBERS }, 'settle', UNREADABLE)
		expect([isLifecycle(proxy), isLifecycle(throwing)]).toStrictEqual([false, false])
	})

	it.each([
		[
			'a missing `settle` member',
			{ definitions: [], transition: Math.abs, derive: Math.abs, admit: Math.abs },
		],
		[
			'a `derive` member that is no function',
			{ definitions: [], transition: Math.abs, derive: 'phase', admit: Math.abs, settle: Math.abs },
		],
		[
			'a missing `definitions` member',
			{ transition: Math.abs, derive: Math.abs, admit: Math.abs, settle: Math.abs },
		],
		[
			'a `definitions` member that is no list',
			{
				definitions: {},
				transition: Math.abs,
				derive: Math.abs,
				admit: Math.abs,
				settle: Math.abs,
			},
		],
		[
			'a `definitions` entry that is no logical definition',
			{
				definitions: [{ reasoning: 'logical', id: 'eligibility' }],
				transition: Math.abs,
				derive: Math.abs,
				admit: Math.abs,
				settle: Math.abs,
			},
		],
		[
			'an array carrying the definitions and four decision members',
			Object.assign([], LIFECYCLE_MEMBERS),
		],
		['a string', 'lifecycle'],
		['a null value', null],
		['an undefined value', undefined],
	])('rejects %s', (_label, value) => {
		expect(isLifecycle(value)).toBe(false)
	})

	it('admits an evaluator whose definitions are the four shipped tables', () => {
		expect([
			isLifecycle(createLifecycle()),
			isLifecycle({
				...LIFECYCLE_MEMBERS,
				definitions: [TASK_TRANSITIONS, STATUS_DERIVATIONS, RUN_ADMISSIONS, ATTEMPT_SETTLEMENTS],
			}),
		]).toStrictEqual([true, true])
	})

	it('refuses a copy of a shipped table that carries one malformed rule', () => {
		const [first, ...rest] = TASK_TRANSITIONS.rules
		const copy = { ...TASK_TRANSITIONS, rules: [{ ...first, premises: 'pending' }, ...rest] }
		expect(
			isLifecycle({
				...LIFECYCLE_MEMBERS,
				definitions: [copy, STATUS_DERIVATIONS, RUN_ADMISSIONS, ATTEMPT_SETTLEMENTS],
			}),
		).toBe(false)
	})

	it('admits extra members and a valid copy of a shipped table and refuses each missing or mistyped member', () => {
		const { proxy, revoke } = Proxy.revocable({ ...LIFECYCLE_MEMBERS }, {})
		revoke()
		const names = ['definitions', 'transition', 'derive', 'admit', 'settle']
		const refused = [
			...names.map((name) =>
				Object.fromEntries(Object.entries(LIFECYCLE_MEMBERS).filter(([key]) => key !== name)),
			),
			...names.map((name) => ({ ...LIFECYCLE_MEMBERS, [name]: 'lifecycle' })),
			{ ...LIFECYCLE_MEMBERS, definitions: [TASK_TRANSITIONS, undefined] },
			{ ...LIFECYCLE_MEMBERS, definitions: [{ ...TASK_TRANSITIONS, reasoning: 'deductive' }] },
			Object.assign([], LIFECYCLE_MEMBERS),
			Object.defineProperty({ ...LIFECYCLE_MEMBERS }, 'definitions', UNREADABLE),
			proxy,
			null,
		]
		expect(
			[
				{ ...LIFECYCLE_MEMBERS, definitions: [{ ...TASK_TRANSITIONS }] },
				{ ...LIFECYCLE_MEMBERS, definitions: [STATUS_DERIVATIONS], trace: false },
				Object.create(LIFECYCLE_MEMBERS),
				Object.assign(() => undefined, LIFECYCLE_MEMBERS),
			].map(isLifecycle),
		).toStrictEqual([true, true, true, true])
		expect(refused.map(isLifecycle)).toStrictEqual(refused.map(() => false))
	})
})

describe('isPhase', () => {
	it('accepts a live phase', () => {
		const workflow = createWorkflow({
			id: 'release',
			name: 'Release',
			phases: [{ id: 'build', name: 'Build', tasks: [] }],
		})
		expect(isPhase(workflow.phase('build'))).toBe(true)
		expect(isPhase({ context: PHASE_CONTEXT, workflow })).toBe(true)
		expect(isPhase(Object.assign(() => undefined, { context: PHASE_CONTEXT, workflow }))).toBe(true)
	})

	it.for<[string, unknown]>([
		['a missing `workflow` member', { context: PHASE_CONTEXT }],
		['a `workflow` member that is no object', { context: PHASE_CONTEXT, workflow: 'release' }],
		['a `context` member that is no phase context', { context: WORKFLOW_CONTEXT, workflow: {} }],
		[
			'an array carrying the `context` and `workflow` members',
			Object.assign([], { context: PHASE_CONTEXT, workflow: {} }),
		],
		['a string', 'build'],
		['a null value', null],
		['an undefined value', undefined],
	])('rejects %s', ([, value]) => {
		expect(isPhase(value)).toBe(false)
	})

	it('rejects a revoked proxy and a throwing `workflow` accessor', () => {
		const { proxy, revoke } = Proxy.revocable({ context: PHASE_CONTEXT, workflow: {} }, {})
		revoke()
		const throwing = Object.defineProperty({ context: PHASE_CONTEXT }, 'workflow', UNREADABLE)
		expect([isPhase(proxy), isPhase(throwing)]).toStrictEqual([false, false])
	})

	it('returns false when reading a member throws', () => {
		const value = new Proxy(
			{},
			{
				get: () => {
					throw new Error('unreadable')
				},
			},
		)
		expect(isPhase(value)).toBe(false)
	})

	it('admits extra members and refuses each missing or mistyped member', () => {
		const members = { context: PHASE_CONTEXT, workflow: {} }
		const { proxy, revoke } = Proxy.revocable({ ...members }, {})
		revoke()
		const refused = [
			{ workflow: {} },
			{ context: PHASE_CONTEXT },
			{ ...members, context: TASK_CONTEXT },
			{ ...members, workflow: 'release' },
			Object.assign([], members),
			Object.defineProperty({ workflow: {} }, 'context', UNREADABLE),
			proxy,
			'build',
		]
		expect(
			[
				members,
				{ ...members, status: 'pending' },
				Object.create(members),
				Object.assign(() => undefined, members),
			].map(isPhase),
		).toStrictEqual([true, true, true, true])
		expect(refused.map(isPhase)).toStrictEqual(refused.map(() => false))
	})
})

describe('isTask', () => {
	it('accepts a live task', () => {
		const workflow = createWorkflow({
			id: 'release',
			name: 'Release',
			phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
		})
		expect(isTask(workflow.phase('build')?.task('compile'))).toBe(true)
	})

	it('accepts a structural value carrying the seven task members', () => {
		expect(isTask(TASK_MEMBERS)).toBe(true)
	})

	it.for<[string, unknown]>([
		['an empty object', {}],
		['a bare task context', TASK_CONTEXT],
		['a `paused` member that is no boolean', { ...TASK_MEMBERS, paused: 'no' }],
		['a `status` member outside the lifecycle vocabulary', { ...TASK_MEMBERS, status: 'paused' }],
		['an array carrying the task members', Object.assign([], TASK_MEMBERS)],
		['a string', 'compile'],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isTask(value)).toBe(false)
	})

	it('rejects a revoked proxy and a throwing `emitter` accessor', () => {
		const { proxy, revoke } = Proxy.revocable({ ...TASK_MEMBERS }, {})
		revoke()
		const throwing = Object.defineProperty({ ...TASK_SHELL }, 'emitter', UNREADABLE)
		expect([isTask(proxy), isTask(throwing)]).toStrictEqual([false, false])
	})

	it('admits extra members and refuses each missing or mistyped member', () => {
		const refused = [
			...Object.keys(TASK_MEMBERS).map((name) =>
				Object.fromEntries(Object.entries(TASK_MEMBERS).filter(([key]) => key !== name)),
			),
			{ ...TASK_MEMBERS, snapshot: 'snapshot' },
			{ ...TASK_MEMBERS, context: PHASE_CONTEXT },
			{ ...TASK_MEMBERS, status: 'paused' },
			{ ...TASK_MEMBERS, phase: 'build' },
			{ ...TASK_MEMBERS, workflow: 'release' },
			{ ...TASK_MEMBERS, paused: 0 },
			{ ...TASK_MEMBERS, emitter: null },
			Object.assign([], TASK_MEMBERS),
			'compile',
		]
		expect(
			[
				TASK_MEMBERS,
				{ ...TASK_MEMBERS, attempts: 1 },
				Object.create(TASK_MEMBERS),
				Object.assign(() => undefined, TASK_MEMBERS),
			].map(isTask),
		).toStrictEqual([true, true, true, true])
		expect(refused).toHaveLength(16)
		expect(refused.map(isTask)).toStrictEqual(refused.map(() => false))
	})
})

describe('isWorkflow', () => {
	it('accepts a live workflow', () => {
		const workflow = createWorkflow({ id: 'release', name: 'Release', phases: [] })
		expect(isWorkflow(workflow)).toBe(true)
		expect(
			isWorkflow({ context: WORKFLOW_CONTEXT, status: 'running', phases: { phases: Math.abs } }),
		).toBe(true)
		expect(
			isWorkflow(
				Object.assign(() => undefined, {
					context: WORKFLOW_CONTEXT,
					status: 'running',
					phases: { phases: Math.abs },
				}),
			),
		).toBe(true)
	})

	it.for<[string, unknown]>([
		['a missing `phases` member', { context: WORKFLOW_CONTEXT, status: 'pending' }],
		[
			'a `phases` member without a `phases` method',
			{ context: WORKFLOW_CONTEXT, status: 'pending', phases: { count: 0 } },
		],
		[
			'a `status` member outside the lifecycle vocabulary',
			{ context: WORKFLOW_CONTEXT, status: 'paused', phases: { phases: Math.abs } },
		],
		[
			'a `context` member that is no workflow context',
			{ context: PHASE_CONTEXT, status: 'pending', phases: { phases: Math.abs } },
		],
		[
			'an array carrying the `context`, `status`, and `phases` members',
			Object.assign([], {
				context: WORKFLOW_CONTEXT,
				status: 'running',
				phases: { phases: Math.abs },
			}),
		],
		['a string', 'release'],
		['a null value', null],
		['an undefined value', undefined],
	])('rejects %s', ([, value]) => {
		expect(isWorkflow(value)).toBe(false)
	})

	it('rejects a revoked proxy and a throwing `phases` accessor', () => {
		const { proxy, revoke } = Proxy.revocable(
			{ context: WORKFLOW_CONTEXT, status: 'running', phases: { phases: Math.abs } },
			{},
		)
		revoke()
		const throwing = Object.defineProperty(
			{ context: WORKFLOW_CONTEXT, status: 'running' },
			'phases',
			UNREADABLE,
		)
		expect([isWorkflow(proxy), isWorkflow(throwing)]).toStrictEqual([false, false])
	})

	it('returns false when reading a member throws', () => {
		const value = new Proxy(
			{},
			{
				get: () => {
					throw new Error('unreadable')
				},
			},
		)
		expect(isWorkflow(value)).toBe(false)
	})

	it('admits extra members and refuses each missing or mistyped member', () => {
		const members = { context: WORKFLOW_CONTEXT, status: 'running', phases: { phases: Math.abs } }
		const refused = [
			{ status: 'running', phases: { phases: Math.abs } },
			{ context: WORKFLOW_CONTEXT, phases: { phases: Math.abs } },
			{ context: WORKFLOW_CONTEXT, status: 'running' },
			{ ...members, context: PHASE_CONTEXT },
			{ ...members, status: 'paused' },
			{ ...members, phases: 'phases' },
			{ ...members, phases: {} },
			{ ...members, phases: { phases: 'build' } },
			{ ...members, phases: Object.defineProperty({}, 'phases', UNREADABLE) },
			Object.assign([], members),
			null,
		]
		expect(
			[
				members,
				{ ...members, paused: false, phases: { phases: Math.abs, count: 0 } },
				Object.create(members),
				Object.assign(() => undefined, members),
			].map(isWorkflow),
		).toStrictEqual([true, true, true, true])
		expect(refused.map(isWorkflow)).toStrictEqual(refused.map(() => false))
	})
})

describe('isSnapshotStore', () => {
	it('accepts an object and a prototype carrying the three callable store members', () => {
		expect(isSnapshotStore(STORE_MEMBERS)).toBe(true)
		expect(isSnapshotStore(Object.create(STORE_MEMBERS))).toBe(true)
		expect(isSnapshotStore(Object.assign(() => undefined, STORE_MEMBERS))).toBe(true)
	})

	it.for<[string, unknown]>([
		['an empty object', {}],
		['a missing `delete` member', { get: Math.abs, set: Math.abs }],
		['a `set` member that is no function', { get: Math.abs, set: 'set', delete: Math.abs }],
		['an array carrying the three store members', Object.assign([], STORE_MEMBERS)],
		['a string', 'store'],
		['a null value', null],
		['an undefined value', undefined],
	])('rejects %s', ([, value]) => {
		expect(isSnapshotStore(value)).toBe(false)
	})

	it('rejects a revoked proxy and a throwing `delete` accessor', () => {
		const { proxy, revoke } = Proxy.revocable({ ...STORE_MEMBERS }, {})
		revoke()
		const throwing = Object.defineProperty({ get: Math.abs, set: Math.abs }, 'delete', UNREADABLE)
		expect([isSnapshotStore(proxy), isSnapshotStore(throwing)]).toStrictEqual([false, false])
	})

	it('returns false when reading a member throws', () => {
		const value = new Proxy(
			{},
			{
				get: () => {
					throw new Error('unreadable')
				},
			},
		)
		expect(isSnapshotStore(value)).toBe(false)
	})

	it('admits extra members and refuses each missing or mistyped member', () => {
		const refused = [
			{ set: Math.abs, delete: Math.abs },
			{ get: Math.abs, delete: Math.abs },
			{ get: Math.abs, set: Math.abs },
			{ ...STORE_MEMBERS, get: 'get' },
			{ ...STORE_MEMBERS, set: {} },
			{ ...STORE_MEMBERS, delete: null },
			Object.assign([], STORE_MEMBERS),
			'store',
		]
		expect(
			[STORE_MEMBERS, { ...STORE_MEMBERS, clear: Math.abs }].map(isSnapshotStore),
		).toStrictEqual([true, true])
		expect(refused.map(isSnapshotStore)).toStrictEqual(refused.map(() => false))
	})
})

describe('isClock', () => {
	it('accepts a function and rejects a number', () => {
		expect(isClock(() => 12)).toBe(true)
		expect(isClock(12)).toBe(false)
		expect(isClock(undefined)).toBe(false)
	})
})

// === Generic substrate

describe('isAbortHandle', () => {
	it('accepts an `@orkestrel/abort` handle and a structural handle with a prototype method', () => {
		expect(isAbortHandle(createAbort())).toBe(true)
		expect(isAbortHandle(Object.create({ abort: () => undefined, aborted: false }))).toBe(true)
	})

	it.for<[string, unknown]>([
		['undefined', undefined],
		['a string', 'abort'],
		['a handle without an `abort` method', { aborted: false }],
		['a handle with a string `abort` member', { aborted: false, abort: 'abort' }],
		['a handle without an `aborted` field', { abort: () => undefined }],
		['a handle with a string `aborted` field', { aborted: 'no', abort: () => undefined }],
	])('rejects %s', ([, value]) => {
		expect(isAbortHandle(value)).toBe(false)
	})

	it('rejects a revoked proxy', () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		expect(isAbortHandle(proxy)).toBe(false)
	})

	it('returns false when reading a member throws', () => {
		const value = new Proxy(
			{},
			{
				get: () => {
					throw new Error('unreadable')
				},
			},
		)
		expect(isAbortHandle(value)).toBe(false)
	})

	it('admits extra members and refuses each missing or mistyped member', () => {
		const members = { aborted: false, abort: Math.abs }
		const { proxy, revoke } = Proxy.revocable({ ...members }, {})
		revoke()
		const refused = [
			{ abort: Math.abs },
			{ aborted: false },
			{ ...members, aborted: 0 },
			{ ...members, abort: 'abort' },
			Object.assign([], members),
			Object.defineProperty({ abort: Math.abs }, 'aborted', UNREADABLE),
			proxy,
			null,
		]
		expect(
			[
				members,
				{ ...members, aborted: true, id: 'unit' },
				Object.create(members),
				Object.assign(() => undefined, members),
			].map(isAbortHandle),
		).toStrictEqual([true, true, true, true])
		expect(refused.map(isAbortHandle)).toStrictEqual(refused.map(() => false))
	})
})

describe('isAttempt', () => {
	it.each([1, 2, Number.MAX_SAFE_INTEGER])('accepts %s', (value) => {
		expect(isAttempt(value)).toBe(true)
	})

	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1', -0])(
		'rejects %s',
		(value) => {
			expect(isAttempt(value)).toBe(false)
		},
	)
})

describe('isFlowPacer', () => {
	it('accepts a built pacer and a structural value carrying both pacing methods', () => {
		expect([
			isFlowPacer(createFlowPacer()),
			isFlowPacer({ yield: () => Promise.resolve(), delay: () => Promise.resolve() }),
		]).toStrictEqual([true, true])
	})

	it.for<[string, unknown]>([
		['a value missing `delay`', { yield: () => Promise.resolve() }],
		['a `yield` member that is no function', { yield: 'now', delay: () => Promise.resolve() }],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isFlowPacer(value)).toBe(false)
	})

	it('rejects a revoked proxy and a throwing `delay` accessor', () => {
		const { proxy, revoke } = Proxy.revocable(
			{ yield: () => Promise.resolve(), delay: () => Promise.resolve() },
			{},
		)
		revoke()
		const throwing = Object.defineProperty({ yield: () => Promise.resolve() }, 'delay', UNREADABLE)
		expect([isFlowPacer(proxy), isFlowPacer(throwing)]).toStrictEqual([false, false])
	})

	it('admits extra members and refuses each missing or mistyped member', () => {
		const members = { yield: Math.abs, delay: Math.abs }
		const refused = [
			{ delay: Math.abs },
			{ yield: Math.abs },
			{ ...members, yield: 'now' },
			{ ...members, delay: 5 },
			Object.assign([], members),
			'pacer',
		]
		expect(
			[
				members,
				{ ...members, start: Math.abs },
				Object.create(members),
				Object.assign(() => undefined, members),
			].map(isFlowPacer),
		).toStrictEqual([true, true, true, true])
		expect(refused.map(isFlowPacer)).toStrictEqual(refused.map(() => false))
	})
})

// === Stores

const ENTRY_AT = { owner: 'writer-a', timestamp: 1_000, run: 'release' }
const LINT_TASK = { id: 'lint', name: 'Lint' }
const VERIFY_PHASE = { id: 'verify', name: 'Verify', tasks: [LINT_TASK] }
const EXECUTE_ENTRY = {
	...ENTRY_AT,
	id: 'release:0000000000000000',
	sequence: 0,
	event: 'execute',
	path: [],
	snapshot: WORKFLOW_SNAPSHOT,
}
const TASK_ENTRY = { ...ENTRY_FIXTURE, path: ['build', 'compile'] }
const TASK_ADD_ENTRY = {
	...ENTRY_FIXTURE,
	event: 'add',
	path: ['build', 'lint'],
	definition: LINT_TASK,
	index: 0,
}
const PARITY_CASES: ReadonlyArray<readonly [string, unknown]> = [
	['a task definition', LINT_TASK],
	[
		'a task definition carrying every optional member',
		{ ...LINT_TASK, description: '', behavior: 'eslint', retries: 0, timeout: 1 },
	],
	['a task definition with a `-0` retry count', { ...LINT_TASK, retries: -0 }],
	[
		'a task definition with the largest safe retry count',
		{ ...LINT_TASK, retries: Number.MAX_SAFE_INTEGER },
	],
	['a null-prototype task definition', Object.assign(Object.create(null), LINT_TASK)],
	[
		'a task definition with a present `undefined` description',
		{ ...LINT_TASK, description: undefined },
	],
	['a task definition with an empty behavior', { ...LINT_TASK, behavior: '' }],
	['a task definition with a negative retry count', { ...LINT_TASK, retries: -1 }],
	['a task definition with a fractional retry count', { ...LINT_TASK, retries: 1.5 }],
	[
		'a task definition with an unsafe retry count',
		{ ...LINT_TASK, retries: Number.MAX_SAFE_INTEGER + 1 },
	],
	['a task definition with a `NaN` retry count', { ...LINT_TASK, retries: Number.NaN }],
	['a task definition with a timeout of 0', { ...LINT_TASK, timeout: 0 }],
	['a task definition with an empty id', { ...LINT_TASK, id: '' }],
	['a task definition without a name', { id: 'lint' }],
	['a task definition with an undeclared member', { ...LINT_TASK, region: 'eu' }],
	['a task definition carrying a `tasks` member', { ...LINT_TASK, tasks: [] }],
	['a class instance carrying task members', Object.assign(new Map(), LINT_TASK)],
	['an object inheriting task members', Object.create(LINT_TASK)],
	[
		'a task definition with a non-enumerable undeclared member',
		Object.defineProperty({ ...LINT_TASK }, 'region', { value: 'eu', enumerable: false }),
	],
	['a phase definition', VERIFY_PHASE],
	[
		'a phase definition carrying every optional member',
		{ ...VERIFY_PHASE, description: 'Checks', concurrency: 1, bail: false },
	],
	['a phase definition with no task', { ...VERIFY_PHASE, tasks: [] }],
	['a phase definition without tasks', { id: 'verify', name: 'Verify' }],
	['a phase definition whose tasks member is a number', { ...VERIFY_PHASE, tasks: 7 }],
	[
		'a phase definition holding a malformed task',
		{ ...VERIFY_PHASE, tasks: [{ ...LINT_TASK, timeout: 0 }] },
	],
	[
		'a phase definition holding a sparse task list',
		{ ...VERIFY_PHASE, tasks: Object.assign(Array<unknown>(2), { 1: LINT_TASK }) },
	],
	['a phase definition holding a phase', { ...VERIFY_PHASE, tasks: [VERIFY_PHASE] }],
	['a phase definition with a concurrency of 0', { ...VERIFY_PHASE, concurrency: 0 }],
	['a phase definition with a `-0` concurrency', { ...VERIFY_PHASE, concurrency: -0 }],
	['a phase definition with a string bail', { ...VERIFY_PHASE, bail: 'yes' }],
	['an empty update', {}],
	['a name update', { name: 'Lint again' }],
	['a description update', { description: '' }],
	['a concurrency update', { concurrency: 2 }],
	['a bail update', { bail: true }],
	[
		'a phase update carrying every member',
		{ name: 'Check', description: 'x', concurrency: 3, bail: false },
	],
	['an empty name update', { name: '' }],
	['a present `undefined` name update', { name: undefined }],
	['a concurrency update of 0', { concurrency: 0 }],
	['a string bail update', { bail: 'yes' }],
	['an id update', { id: 'lint' }],
	['an array', []],
	['a null value', null],
	['a string', 'lint'],
	['a number', 7],
]

describe('isSequence', () => {
	it.each([0, -0, 9, Number.MAX_SAFE_INTEGER])('accepts %s', (value) => {
		expect(isSequence(value)).toBe(true)
	})

	it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1'])(
		'rejects %s',
		(value) => {
			expect(isSequence(value)).toBe(false)
		},
	)
})

describe('isTaskDefinition', () => {
	it.for(PARITY_CASES)('agrees with the `taskDefinitionContract` contract on %s', ([, value]) => {
		expect(isTaskDefinition(value)).toBe(taskDefinitionContract.is(value))
	})

	it('meets both an accepted and a refused case of the `taskDefinitionContract` contract in the shared table', () => {
		expect(
			[...new Set(PARITY_CASES.map(([, value]) => taskDefinitionContract.is(value)))].toSorted(),
		).toStrictEqual([false, true])
	})

	it('admits a `timeout` setting past the `MAX_TIMEOUT_MS` constant that the contract refuses', () => {
		const past = { ...LINT_TASK, timeout: MAX_TIMEOUT_MS + 1 }
		expect([isTaskDefinition(past), taskDefinitionContract.is(past)]).toStrictEqual([true, false])
	})

	it('returns false when reading a member throws', () => {
		expect(isTaskDefinition(Object.defineProperty({}, 'name', UNREADABLE))).toBe(false)
	})
})

describe('isPhaseDefinition', () => {
	it.for(PARITY_CASES)('agrees with the `phaseDefinitionContract` contract on %s', ([, value]) => {
		expect(isPhaseDefinition(value)).toBe(phaseDefinitionContract.is(value))
	})

	it('meets both an accepted and a refused case of the `phaseDefinitionContract` contract in the shared table', () => {
		expect(
			[...new Set(PARITY_CASES.map(([, value]) => phaseDefinitionContract.is(value)))].toSorted(),
		).toStrictEqual([false, true])
	})

	it('returns false when reading a member throws', () => {
		expect(isPhaseDefinition(Object.defineProperty({}, 'name', UNREADABLE))).toBe(false)
	})
})

describe('isTaskUpdate', () => {
	it.for(PARITY_CASES)('agrees with the `taskUpdateContract` contract on %s', ([, value]) => {
		expect(isTaskUpdate(value)).toBe(taskUpdateContract.is(value))
	})

	it('meets both an accepted and a refused case of the `taskUpdateContract` contract in the shared table', () => {
		expect(
			[...new Set(PARITY_CASES.map(([, value]) => taskUpdateContract.is(value)))].toSorted(),
		).toStrictEqual([false, true])
	})

	it('returns false when reading a member throws', () => {
		expect(isTaskUpdate(Object.defineProperty({}, 'name', UNREADABLE))).toBe(false)
	})
})

describe('isPhaseUpdate', () => {
	it.for(PARITY_CASES)('agrees with the `phaseUpdateContract` contract on %s', ([, value]) => {
		expect(isPhaseUpdate(value)).toBe(phaseUpdateContract.is(value))
	})

	it('meets both an accepted and a refused case of the `phaseUpdateContract` contract in the shared table', () => {
		expect(
			[...new Set(PARITY_CASES.map(([, value]) => phaseUpdateContract.is(value)))].toSorted(),
		).toStrictEqual([false, true])
	})

	it('returns false when reading a member throws', () => {
		expect(isPhaseUpdate(Object.defineProperty({}, 'name', UNREADABLE))).toBe(false)
	})
})

describe('isWorkflowEntry', () => {
	it.for<[string, unknown]>([
		['a workflow `pause` entry', ENTRY_FIXTURE],
		['a workflow `resume` entry', { ...ENTRY_FIXTURE, event: 'resume' }],
		['a workflow `restore` entry', { ...ENTRY_FIXTURE, event: 'restore' }],
		['an `execute` entry carrying the snapshot of its run', EXECUTE_ENTRY],
		[
			'a task `start` entry carrying its rule and attempt',
			{
				...ENTRY_AT,
				id: 'release:0000000000000001',
				sequence: 1,
				event: 'start',
				rule: 'taskLifecycle-1',
				path: ['build', 'compile'],
				attempt: 1,
			},
		],
		[
			'a task `complete` entry carrying its result',
			{
				...ENTRY_AT,
				id: 'release:0000000000000002',
				sequence: 2,
				event: 'complete',
				path: ['build', 'compile'],
				result: COMPLETED_RESULT,
			},
		],
		[
			'a task `fail` entry carrying its failed result',
			{ ...TASK_ENTRY, event: 'fail', result: FAILED_RESULT },
		],
		[
			'a phase `skip` entry',
			{ ...ENTRY_AT, id: 'release:0000000000000003', sequence: 3, event: 'skip', path: ['build'] },
		],
		['a phase `stop` entry', { ...ENTRY_FIXTURE, event: 'stop', path: ['build'] }],
		['a task `remove` entry', { ...ENTRY_FIXTURE, event: 'remove', path: ['build', 'lint'] }],
		['an `add` entry carrying a task definition and an index', TASK_ADD_ENTRY],
		[
			'an `add` entry carrying a phase definition at a phase path',
			{ ...TASK_ADD_ENTRY, path: ['verify'], definition: VERIFY_PHASE, index: 1 },
		],
		[
			'an `update` entry carrying a phase patch at a phase path',
			{ ...ENTRY_FIXTURE, event: 'update', path: ['build'], patch: { concurrency: 4, bail: true } },
		],
		[
			'a `move` entry carrying an index',
			{
				...ENTRY_AT,
				id: 'release:0000000000000005',
				sequence: 5,
				event: 'move',
				path: ['build', 'lint'],
				index: 1,
			},
		],
		[
			'an `update` entry carrying a patch',
			{
				...ENTRY_AT,
				id: 'release:0000000000000006',
				sequence: 6,
				event: 'update',
				path: ['build', 'lint'],
				patch: { name: 'Lint sources' },
			},
		],
	])('accepts %s', ([, value]) => {
		expect(isWorkflowEntry(value)).toBe(true)
	})

	it.for<[string, unknown]>([
		['a missing owner', { ...ENTRY_FIXTURE, owner: undefined }],
		['an empty owner', { ...ENTRY_FIXTURE, owner: '' }],
		['an empty run', { ...ENTRY_FIXTURE, run: '', id: ':0000000000000009' }],
		['an unpadded id', { ...ENTRY_FIXTURE, id: 'release:9' }],
		['an id of another sequence', { ...ENTRY_FIXTURE, id: 'release:0000000000000010' }],
		['a negative sequence', { ...ENTRY_FIXTURE, sequence: -1 }],
		['an unknown event', { ...ENTRY_FIXTURE, event: 'resend' }],
		['an empty rule', { ...ENTRY_FIXTURE, rule: '' }],
		['a negative timestamp', { ...ENTRY_FIXTURE, timestamp: -1 }],
		['an undeclared member', { ...ENTRY_FIXTURE, region: 'eu' }],
		[
			'a path of three ids',
			{ ...ENTRY_FIXTURE, event: 'skip', path: ['build', 'compile', 'emit'] },
		],
		['a path holding an empty id', { ...ENTRY_FIXTURE, event: 'skip', path: [''] }],
		['a `pause` entry on a phase', { ...ENTRY_FIXTURE, path: ['build'] }],
		['an `execute` entry on a phase', { ...EXECUTE_ENTRY, path: ['build'] }],
		['a `restore` entry on a phase', { ...ENTRY_FIXTURE, event: 'restore', path: ['build'] }],
		['a `resume` entry on a phase', { ...ENTRY_FIXTURE, event: 'resume', path: ['build'] }],
		[
			'a rule on a structural edit',
			{ ...ENTRY_FIXTURE, event: 'remove', path: ['build'], rule: 'r' },
		],
		[
			'an attempt on a phase start',
			{ ...ENTRY_FIXTURE, event: 'start', path: ['build'], attempt: 1 },
		],
		['an attempt of 0', { ...TASK_ENTRY, event: 'start', attempt: 0 }],
		[
			'an attempt on a task `complete` entry',
			{ ...TASK_ENTRY, event: 'complete', result: COMPLETED_RESULT, attempt: 1 },
		],
		[
			'a result on a task `start` entry',
			{ ...TASK_ENTRY, event: 'start', attempt: 1, result: COMPLETED_RESULT },
		],
		[
			'a result on a phase `complete` entry',
			{ ...ENTRY_FIXTURE, event: 'complete', path: ['build'], result: COMPLETED_RESULT },
		],
		[
			'a malformed result on a task `complete` entry',
			{ ...TASK_ENTRY, event: 'complete', result: { ...COMPLETED_RESULT, status: 'done' } },
		],
		['a result on a `skip` entry', { ...ENTRY_FIXTURE, event: 'skip', result: COMPLETED_RESULT }],
		['an `execute` entry without a snapshot', { ...ENTRY_FIXTURE, event: 'execute' }],
		[
			'an `execute` entry carrying the snapshot of another run',
			{ ...EXECUTE_ENTRY, snapshot: { ...WORKFLOW_SNAPSHOT, id: 'hotfix' } },
		],
		[
			'an `execute` entry carrying an incoherent snapshot of its run',
			{ ...EXECUTE_ENTRY, snapshot: { ...WORKFLOW_SNAPSHOT, updated: 0 } },
		],
		['a snapshot on a `pause` entry', { ...ENTRY_FIXTURE, snapshot: WORKFLOW_SNAPSHOT }],
		['a definition on a `pause` entry', { ...ENTRY_FIXTURE, definition: LINT_TASK }],
		['an `add` entry without an index', { ...TASK_ADD_ENTRY, index: undefined }],
		['an `add` entry with an index of -1', { ...TASK_ADD_ENTRY, index: -1 }],
		['an `add` entry with a fractional index', { ...TASK_ADD_ENTRY, index: 0.5 }],
		[
			'an `add` entry whose definition has no id',
			{ ...TASK_ADD_ENTRY, definition: { name: 'Lint' } },
		],
		[
			'an `add` entry whose definition fails the task contract',
			{ ...TASK_ADD_ENTRY, definition: { ...LINT_TASK, timeout: 0 } },
		],
		[
			'an `add` entry carrying a task definition at a phase path',
			{ ...TASK_ADD_ENTRY, path: ['lint'] },
		],
		[
			'an `add` entry carrying a phase definition at a task path',
			{ ...TASK_ADD_ENTRY, path: ['build', 'verify'], definition: VERIFY_PHASE },
		],
		[
			'an `add` entry at the workflow path',
			{ ...TASK_ADD_ENTRY, path: [], definition: VERIFY_PHASE },
		],
		[
			'a `move` entry without an index',
			{ ...ENTRY_FIXTURE, event: 'move', path: ['build', 'lint'] },
		],
		['an index on a `pause` entry', { ...ENTRY_FIXTURE, index: 0 }],
		['an `update` entry with an empty patch', { ...TASK_ENTRY, event: 'update', patch: {} }],
		[
			'an `update` entry carrying a phase patch at a task path',
			{ ...TASK_ENTRY, event: 'update', patch: { concurrency: 2 } },
		],
		[
			'an `update` entry whose patch fails the phase contract',
			{ ...ENTRY_FIXTURE, event: 'update', path: ['build'], patch: { concurrency: 0 } },
		],
		[
			'an `update` entry at the workflow path',
			{ ...ENTRY_FIXTURE, event: 'update', patch: { name: 'Lint' } },
		],
		['a patch on a `pause` entry', { ...ENTRY_FIXTURE, patch: { name: 'Lint' } }],
		['a string', 'release:0000000000000009'],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowEntry(value)).toBe(false)
	})

	it('returns false when reading a member throws', () => {
		expect(isWorkflowEntry(Object.defineProperty({ ...ENTRY_FIXTURE }, 'owner', UNREADABLE))).toBe(
			false,
		)
	})
})

describe('isWorkflowDatabase', () => {
	it('accepts a database and a structural value whose `table` member is a prototype method', () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		expect([
			isWorkflowDatabase(database),
			isWorkflowDatabase(Object.create({ table: Math.abs })),
		]).toEqual([true, true])
	})

	it('accepts a function value whose `table` member is a function', () => {
		expect(isWorkflowDatabase(Object.assign(() => undefined, { table: Math.abs }))).toBe(true)
	})

	it.for<[string, unknown]>([
		['an empty object', {}],
		['a `table` member that is no function', { table: 'entries' }],
		['an array carrying a `table` function', Object.assign([], { table: Math.abs })],
		['a null value', null],
		['a string', 'database'],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowDatabase(value)).toBe(false)
	})

	it('returns false when reading the `table` member throws', () => {
		expect(isWorkflowDatabase(Object.defineProperty({}, 'table', UNREADABLE))).toBe(false)
	})

	it('rejects a revoked proxy', () => {
		const { proxy, revoke } = Proxy.revocable({ table: Math.abs }, {})
		revoke()
		expect(isWorkflowDatabase(proxy)).toBe(false)
	})

	it('admits extra members and refuses a missing or mistyped `table` member', () => {
		const refused = [{ tables: WORKFLOW_TABLES }, { table: WORKFLOW_TABLES }, { table: 'entries' }]
		expect(
			[{ table: Math.abs }, { table: Math.abs, tables: WORKFLOW_TABLES }].map(isWorkflowDatabase),
		).toStrictEqual([true, true])
		expect(refused.map(isWorkflowDatabase)).toStrictEqual(refused.map(() => false))
	})
})

// === Runner

describe('isWorkflowRegistry', () => {
	it('accepts an empty record and a record of functions', () => {
		expect([isWorkflowRegistry({}), isWorkflowRegistry({ compile: () => null })]).toStrictEqual([
			true,
			true,
		])
	})

	it.for<[string, unknown]>([
		['a record holding a string', { compile: 'compile' }],
		['an array', [() => null]],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowRegistry(value)).toBe(false)
	})

	it('rejects a revoked proxy', () => {
		const { proxy, revoke } = Proxy.revocable({ compile: () => null }, {})
		revoke()
		expect(isWorkflowRegistry(proxy)).toBe(false)
	})
})

describe('isBulkStore', () => {
	it('accepts the in-memory journal and job stores and a store whose members sit on a prototype', () => {
		const storage = createInMemoryWorkflowStorage()
		expect([
			isBulkStore(storage.journal),
			isBulkStore(storage.jobs),
			isBulkStore(
				Object.create({ save: Math.abs, load: Math.abs, remove: Math.abs, clear: Math.abs }),
			),
		]).toStrictEqual([true, true, true])
	})

	it.for<[string, unknown]>([
		['a snapshot store', createInMemoryWorkflowSnapshotStore()],
		['a store without a `save` member', { load: Math.abs, remove: Math.abs, clear: Math.abs }],
		['a store without a `load` member', { save: Math.abs, remove: Math.abs, clear: Math.abs }],
		['a store without a `remove` member', { save: Math.abs, load: Math.abs, clear: Math.abs }],
		['a store without a `clear` member', { save: Math.abs, load: Math.abs, remove: Math.abs }],
		[
			'a store whose `load` member is no function',
			{ save: Math.abs, load: 'load', remove: Math.abs, clear: Math.abs },
		],
		[
			'a store whose `load` accessor throws',
			Object.defineProperty(
				{ save: Math.abs, remove: Math.abs, clear: Math.abs },
				'load',
				UNREADABLE,
			),
		],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isBulkStore(value)).toBe(false)
	})
})

describe('isWorkflowStorage', () => {
	const JOURNAL_MEMBERS = { save: Math.abs, load: Math.abs, remove: Math.abs, clear: Math.abs }
	const STORAGE_MEMBERS = {
		journal: JOURNAL_MEMBERS,
		snapshots: STORE_MEMBERS,
		jobs: JOURNAL_MEMBERS,
	}

	it('accepts the in-memory storage the factory builds, a bag of three member records, and a bag whose stores sit on a prototype', () => {
		expect([
			isWorkflowStorage(createInMemoryWorkflowStorage()),
			isWorkflowStorage(STORAGE_MEMBERS),
			isWorkflowStorage(Object.create(STORAGE_MEMBERS)),
		]).toStrictEqual([true, true, true])
	})

	it.for<[string, unknown]>([
		[
			'a bag whose jobs store is a snapshot store',
			{ ...createInMemoryWorkflowStorage(), jobs: createInMemoryWorkflowSnapshotStore() },
		],
		[
			'a bag whose journal holds no `save` method',
			{ ...createInMemoryWorkflowStorage(), journal: { load: () => [] } },
		],
		['a bag without a snapshot store', { journal: createInMemoryWorkflowJournalStore() }],
		[
			'a bag whose journal lacks a `remove` member',
			{ ...STORAGE_MEMBERS, journal: { save: Math.abs, load: Math.abs, clear: Math.abs } },
		],
		[
			'a bag whose journal lacks a `clear` member',
			{ ...STORAGE_MEMBERS, journal: { save: Math.abs, load: Math.abs, remove: Math.abs } },
		],
		[
			'a bag whose snapshot store lacks a `delete` member',
			{ ...STORAGE_MEMBERS, snapshots: { get: Math.abs, set: Math.abs } },
		],
		[
			'a bag whose jobs store lacks a `remove` member',
			{ ...STORAGE_MEMBERS, jobs: { save: Math.abs, load: Math.abs, clear: Math.abs } },
		],
		[
			'a bag whose jobs store lacks a `clear` member',
			{ ...STORAGE_MEMBERS, jobs: { save: Math.abs, load: Math.abs, remove: Math.abs } },
		],
		['an array carrying the three stores', Object.assign([], STORAGE_MEMBERS)],
		[
			'a bag whose `jobs` accessor throws',
			Object.defineProperty(
				{ journal: JOURNAL_MEMBERS, snapshots: STORE_MEMBERS },
				'jobs',
				UNREADABLE,
			),
		],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowStorage(value)).toBe(false)
	})

	it('rejects a revoked proxy', () => {
		const { proxy, revoke } = Proxy.revocable(createInMemoryWorkflowStorage(), {})
		revoke()
		expect(isWorkflowStorage(proxy)).toBe(false)
	})

	it('admits extra members and refuses each missing or mistyped store or store member', () => {
		const stores = ['journal', 'jobs']
		const methods = ['save', 'load', 'remove', 'clear']
		const refused = [
			...Object.keys(STORAGE_MEMBERS).map((name) =>
				Object.fromEntries(Object.entries(STORAGE_MEMBERS).filter(([key]) => key !== name)),
			),
			...Object.keys(STORAGE_MEMBERS).map((name) => ({ ...STORAGE_MEMBERS, [name]: name })),
			...stores.flatMap((store) =>
				methods.map((method) => ({
					...STORAGE_MEMBERS,
					[store]: Object.fromEntries(
						Object.entries(JOURNAL_MEMBERS).filter(([key]) => key !== method),
					),
				})),
			),
			...stores.flatMap((store) =>
				methods.map((method) => ({
					...STORAGE_MEMBERS,
					[store]: { ...JOURNAL_MEMBERS, [method]: method },
				})),
			),
			{ ...STORAGE_MEMBERS, snapshots: { get: Math.abs, set: Math.abs, delete: 'delete' } },
		]
		expect(
			[
				STORAGE_MEMBERS,
				{ ...STORAGE_MEMBERS, journal: { ...JOURNAL_MEMBERS, count: Math.abs }, lease: {} },
			].map(isWorkflowStorage),
		).toStrictEqual([true, true])
		expect(refused).toHaveLength(23)
		expect(refused.map(isWorkflowStorage)).toStrictEqual(refused.map(() => false))
	})
})

describe('isEmitterHooks', () => {
	it('accepts a hook record and an empty record', () => {
		expect([
			isEmitterHooks<WorkflowRunnerEventMap>({ start: () => undefined }),
			isEmitterHooks<WorkflowRunnerEventMap>({}),
		]).toStrictEqual([true, true])
	})

	it.for<[string, unknown]>([
		['a function', () => undefined],
		['a string', 'start'],
		['a null value', null],
		['an undefined value', undefined],
	])('rejects %s', ([, value]) => {
		expect(isEmitterHooks<WorkflowRunnerEventMap>(value)).toBe(false)
	})
})

describe('isEmitterErrorHandler', () => {
	it('accepts a function', () => {
		expect(isEmitterErrorHandler(() => undefined)).toBe(true)
	})

	it.for<[string, unknown]>([
		['a record', { error: () => undefined }],
		['a string', 'error'],
		['an undefined value', undefined],
	])('rejects %s', ([, value]) => {
		expect(isEmitterErrorHandler(value)).toBe(false)
	})
})
