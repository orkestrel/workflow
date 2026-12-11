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
import { createLifecycle, isClock, isLifecycle } from '@src/core'
import { createAbort } from '@orkestrel/abort'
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

describe('data guard totality', () => {
	it.for<[string, (value: unknown) => boolean]>([
		['isWorkflowContext', isWorkflowContext],
		['isPhaseContext', isPhaseContext],
		['isTaskContext', isTaskContext],
		['isTaskFailure', isTaskFailure],
		['isTaskResult', isTaskResult],
		['isTaskSpanList', isTaskSpanList],
		['isTaskProgress', isTaskProgress],
		['isTaskActivityInput', isTaskActivityInput],
		['isTaskActivity', isTaskActivity],
		['isTaskSnapshot', isTaskSnapshot],
		['isPhaseSnapshot', isPhaseSnapshot],
		['isWorkflowSnapshot', isWorkflowSnapshot],
	])(
		'returns `false` from %s for a revoked proxy, a throwing accessor, and a primitive',
		([, guard]) => {
			const revocable = Proxy.revocable({ id: 'release', name: 'Release' }, {})
			revocable.revoke()
			const throwing = Object.defineProperty({ name: 'Release' }, 'id', {
				enumerable: true,
				get: () => {
					throw new Error('unreadable')
				},
			})
			expect([guard(revocable.proxy), guard(throwing), guard('release')]).toStrictEqual([
				false,
				false,
				false,
			])
		},
	)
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
	it('accepts an identity with an optional description and rejects an empty id and an extra key', () => {
		expect(isWorkflowContext({ ...WORKFLOW_CONTEXT, description: 'Ships the build' })).toBe(true)
		expect(isWorkflowContext({ ...WORKFLOW_CONTEXT, id: '' })).toBe(false)
		expect(isWorkflowContext({ ...WORKFLOW_CONTEXT, phases: [] })).toBe(false)
		expect(isWorkflowContext({ ...WORKFLOW_CONTEXT, description: 4 })).toBe(false)
	})
})

describe('isPhaseContext', () => {
	it('requires the workflow lineage', () => {
		expect(isPhaseContext(PHASE_CONTEXT)).toBe(true)
		expect(isPhaseContext(WORKFLOW_CONTEXT)).toBe(false)
	})
})

describe('isTaskContext', () => {
	it('requires the phase lineage', () => {
		expect(isTaskContext(TASK_CONTEXT)).toBe(true)
		expect(isTaskContext({ ...TASK_CONTEXT, phase: WORKFLOW_CONTEXT })).toBe(false)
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
	])('rejects %s', ([, value]) => {
		expect(isTaskResult(value)).toBe(false)
	})
})

describe('isTaskSpanList', () => {
	it('accepts an empty list and unique spans and rejects a repeated id and a negative start', () => {
		expect(isTaskSpanList([])).toBe(true)
		expect(isTaskSpanList(ACTIVITY.operations)).toBe(true)
		expect(isTaskSpanList([...ACTIVITY.operations, ...ACTIVITY.operations])).toBe(false)
		expect(isTaskSpanList([{ id: 'emit', name: 'Emit files', started: -1 }])).toBe(false)
		expect(isTaskSpanList([{ id: 'emit', name: 'Emit files' }])).toBe(false)
	})
})

describe('isTaskProgress', () => {
	it('accepts a progress under its total and rejects a smaller total, a non-finite or negative progress, and an empty message', () => {
		expect(isTaskProgress({ progress: 2, total: 5, message: 'Two of five files' })).toBe(true)
		expect(isTaskProgress({ progress: 5, total: 2 })).toBe(false)
		expect(isTaskProgress({ progress: Number.POSITIVE_INFINITY })).toBe(false)
		expect(isTaskProgress({ progress: -1 })).toBe(false)
		expect(isTaskProgress({ progress: 2, message: '' })).toBe(false)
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
		[
			'a stopped task with a negative `retries`',
			{ ...PENDING_TASK, status: 'stopped', retries: -1 },
		],
		['an empty `behavior`', { ...PENDING_TASK, behavior: '' }],
		['a metadata array', { ...PENDING_TASK, metadata: [] }],
		['an unknown status', { ...PENDING_TASK, status: 'paused' }],
		['an extra key', { ...PENDING_TASK, handler: 'tsc' }],
	])('rejects %s', ([, value]) => {
		expect(isTaskSnapshot(value)).toBe(false)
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
	])('rejects %s', ([, value]) => {
		expect(isPhaseSnapshot(value)).toBe(false)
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
	])('rejects %s', ([, value]) => {
		expect(isWorkflowSnapshot(value)).toBe(false)
	})
})

// === Entities

describe('isLifecycle', () => {
	it('accepts a built evaluator and an object carrying the four decision functions', () => {
		expect(isLifecycle(createLifecycle())).toBe(true)
		expect(
			isLifecycle({ transition: Math.abs, derive: Math.abs, admit: Math.abs, settle: Math.abs }),
		).toBe(true)
	})

	it.each([
		['a missing `settle` member', { transition: Math.abs, derive: Math.abs, admit: Math.abs }],
		[
			'a `derive` member that is no function',
			{ transition: Math.abs, derive: 'phase', admit: Math.abs, settle: Math.abs },
		],
		['a string', 'lifecycle'],
		['an undefined value', undefined],
	])('rejects %s', (_label, value) => {
		expect(isLifecycle(value)).toBe(false)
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
