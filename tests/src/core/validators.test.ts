import {
	isLifecycleStatus,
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
	createLifecycle,
	createWorkflow,
	isClock,
	isLifecycle,
	isPhase,
	isSnapshotStore,
	isWorkflow,
} from '@src/core'
import { isSequence, isWorkflowDatabase, isWorkflowEntry, WORKFLOW_TABLES } from '@src/core'
import { createFlowPacer, isFlowPacer, isWorkflowRegistry } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { createLogicalReasoner, createReason } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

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

// === Stores

const PAUSE_ENTRY = {
	id: 'release:0000000000000009',
	run: 'release',
	sequence: 9,
	event: 'pause',
	owner: 'writer-a',
	timestamp: 1_009,
	path: [],
}
const ENTRY_AT = { owner: 'writer-a', timestamp: 1_000, run: 'release' }

describe('isSequence', () => {
	it.each([0, 9, Number.MAX_SAFE_INTEGER])('accepts %s', (value) => {
		expect(isSequence(value)).toBe(true)
	})

	it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1'])(
		'rejects %s',
		(value) => {
			expect(isSequence(value)).toBe(false)
		},
	)
})

describe('isWorkflowEntry', () => {
	it.for<[string, unknown]>([
		['a workflow `pause` entry', PAUSE_ENTRY],
		[
			'an `execute` entry carrying the snapshot of its run',
			{
				...ENTRY_AT,
				id: 'release:0000000000000000',
				sequence: 0,
				event: 'execute',
				path: [],
				snapshot: WORKFLOW_SNAPSHOT,
			},
		],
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
			'a phase `skip` entry',
			{ ...ENTRY_AT, id: 'release:0000000000000003', sequence: 3, event: 'skip', path: ['build'] },
		],
		[
			'an `add` entry carrying a definition and an index',
			{
				...ENTRY_AT,
				id: 'release:0000000000000004',
				sequence: 4,
				event: 'add',
				path: ['build'],
				definition: { id: 'lint', name: 'Lint' },
				index: 0,
			},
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
		['a missing owner', { ...PAUSE_ENTRY, owner: undefined }],
		['an empty owner', { ...PAUSE_ENTRY, owner: '' }],
		['an empty run', { ...PAUSE_ENTRY, run: '', id: ':0000000000000009' }],
		['an unpadded id', { ...PAUSE_ENTRY, id: 'release:9' }],
		['an id of another sequence', { ...PAUSE_ENTRY, id: 'release:0000000000000010' }],
		['a negative sequence', { ...PAUSE_ENTRY, sequence: -1 }],
		['an unknown event', { ...PAUSE_ENTRY, event: 'resend' }],
		['an empty rule', { ...PAUSE_ENTRY, rule: '' }],
		['a negative timestamp', { ...PAUSE_ENTRY, timestamp: -1 }],
		['an undeclared member', { ...PAUSE_ENTRY, region: 'eu' }],
		['a path of three ids', { ...PAUSE_ENTRY, event: 'skip', path: ['build', 'compile', 'emit'] }],
		['a path holding an empty id', { ...PAUSE_ENTRY, event: 'skip', path: [''] }],
		['a `pause` entry on a phase', { ...PAUSE_ENTRY, path: ['build'] }],
		[
			'a rule on a structural edit',
			{ ...PAUSE_ENTRY, event: 'remove', path: ['build'], rule: 'r' },
		],
		[
			'an attempt on a phase start',
			{ ...PAUSE_ENTRY, event: 'start', path: ['build'], attempt: 1 },
		],
		['an attempt of 0', { ...PAUSE_ENTRY, event: 'start', path: ['build', 'compile'], attempt: 0 }],
		['a result on a `skip` entry', { ...PAUSE_ENTRY, event: 'skip', result: COMPLETED_RESULT }],
		['an `execute` entry without a snapshot', { ...PAUSE_ENTRY, event: 'execute' }],
		[
			'an `execute` entry carrying the snapshot of another run',
			{ ...PAUSE_ENTRY, event: 'execute', snapshot: { ...WORKFLOW_SNAPSHOT, id: 'hotfix' } },
		],
		['a snapshot on a `pause` entry', { ...PAUSE_ENTRY, snapshot: WORKFLOW_SNAPSHOT }],
		[
			'an `add` entry without an index',
			{ ...PAUSE_ENTRY, event: 'add', definition: { id: 'lint' } },
		],
		[
			'an `add` entry whose definition has no id',
			{ ...PAUSE_ENTRY, event: 'add', definition: {}, index: 0 },
		],
		['an index on a `pause` entry', { ...PAUSE_ENTRY, index: 0 }],
		['an `update` entry with an empty patch', { ...PAUSE_ENTRY, event: 'update', patch: {} }],
		['a patch on a `pause` entry', { ...PAUSE_ENTRY, patch: { name: 'Lint' } }],
		['a string', 'release:0000000000000009'],
		['a null value', null],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowEntry(value)).toBe(false)
	})

	it('returns false when reading a member throws', () => {
		expect(isWorkflowEntry(Object.defineProperty({ ...PAUSE_ENTRY }, 'owner', UNREADABLE))).toBe(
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

	it.for<[string, unknown]>([
		['an empty object', {}],
		['a `table` member that is no function', { table: 'entries' }],
		['a null value', null],
		['a string', 'database'],
	])('rejects %s', ([, value]) => {
		expect(isWorkflowDatabase(value)).toBe(false)
	})

	it('rejects a revoked proxy', () => {
		const { proxy, revoke } = Proxy.revocable({ table: Math.abs }, {})
		revoke()
		expect(isWorkflowDatabase(proxy)).toBe(false)
	})
})

// === Runner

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
})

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
