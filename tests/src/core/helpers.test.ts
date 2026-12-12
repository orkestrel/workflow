import type { Expression } from '@orkestrel/reason'
import type {
	LifecycleEvent,
	LifecycleStatus,
	PhaseSnapshot,
	TaskFailure,
	TaskResult,
	WorkflowEntry,
	WorkflowEntryEvent,
	WorkflowCheckpoint,
	WorkflowEntryInput,
	WorkflowSnapshot,
} from '@src/core'
import type { Result } from '@orkestrel/contract'
import {
	buildFault,
	buildReplayError,
	buildReplayFailure,
	buildSequenceFailure,
	buildWorkflowResult,
	collectTasks,
	computeNodePath,
	computeReplayBase,
	foldEntry,
	foldTaskEntry,
	inferCheckpoint,
	matchesRetryableRefusal,
	matchesSequence,
	matchesStructural,
	normalizeSnapshot,
	phaseSnapshotToDefinition,
	replaceEntry,
	taskSnapshotToDefinition,
	WORKFLOW_ENTRY_EVENTS,
} from '@src/core'
import {
	admitDefinition,
	admitPatch,
	buildPhaseContext,
	buildRuleError,
	buildTaskContext,
	buildWorkflowContext,
	buildWorkflowOptionError,
	computeSubjectKey,
	definitionToSnapshot,
	describeWorkflowFaults,
	findFailure,
	findSubjectAnswer,
	isWorkflowError,
	isWorkflowSnapshot,
	matchesContext,
	matchesKeys,
	moveEntry,
	phaseDefinitionContract,
	phaseDefinitionToSnapshot,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
	scanDuplicateIds,
	scanSnapshotContext,
	taskDefinitionToSnapshot,
	taskUpdateContract,
	workflowDefinitionContract,
} from '@src/core'
import { wrapQueueError } from '@src/core'
import {
	createFlowPacer,
	createInMemoryWorkflowStorage,
	createWorkflowStorage,
	FlowController,
	FlowRunner,
	Phase,
	Task,
	TaskController,
	Workflow,
	WorkflowManager,
	WorkflowPersistence,
	WorkflowRunner,
} from '@src/core'
import { createAbort } from '@orkestrel/abort'
import {
	buildTaskResult,
	computeBoundary,
	computePhasePresence,
	computePhaseStatus,
	computeWorkflowPresence,
	computeWorkflowStatus,
	isTaskResult,
	matchesFrontier,
	matchesTerminal,
	normalizeTaskFailure,
	WorkflowError,
	wrapSnapshotError,
} from '@src/core'
import {
	admitJSONValue,
	buildArgumentError,
	buildClaimError,
	buildEntryId,
	buildEntryQuery,
	buildRowFaultError,
	buildRowMismatchError,
	ENTRY_SEQUENCE_WIDTH,
	findEntryMismatch,
	isSequence,
	isWorkflowEntry,
	matchesEntryKey,
	requireArgument,
	requireJSONValue,
	wrapJournalError,
} from '@src/core'
import {
	admitHandlerValue,
	buildWorkflowOptionFields,
	computeRunReadiness,
	computeSweepEvent,
	computeTaskPath,
	createWorkflow,
	matchesRetryable,
	matchesRunBounds,
	rejectFailure,
	silenceContract,
	wrapPoolError,
} from '@src/core'
import type { PoolCode } from '@orkestrel/pool'
import { PoolError } from '@orkestrel/pool'
import { requireValue } from '@orkestrel/test'
import {
	attempt,
	FAULT_TEXT_LIMIT,
	isNonEmptyString,
	optionalOf,
	resolveOptionFields,
	success,
} from '@orkestrel/contract'
import { QueueError } from '@orkestrel/queue'
import { createAtom, createCompound, createRule } from '@orkestrel/reason'
import { createRecorder } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { DEFINITION_FIXTURE, ENTRY_FIXTURE, LIFECYCLE_FIXTURE } from '../../setup.js'

const { task: DEFINITION_TASK, phase: DEFINITION_PHASE, workflow: DEFINITION } = DEFINITION_FIXTURE

const OPTION_ABORT = createAbort()
const OPTION_PACER = createFlowPacer()
const OPTION_STORAGE = createInMemoryWorkflowStorage()
const OPTION_WORKFLOW = createWorkflow(DEFINITION, { lifecycle: LIFECYCLE_FIXTURE })
const OPTION_PHASE = requireValue(OPTION_WORKFLOW.phase('build'))
const OPTION_TASK = requireValue(OPTION_PHASE.task('compile'))
const OPTION_WORKFLOW_SNAPSHOT = definitionToSnapshot(DEFINITION, 0)
const OPTION_PHASE_SNAPSHOT = phaseDefinitionToSnapshot(DEFINITION_PHASE, false)
const OPTION_TASK_SNAPSHOT = taskDefinitionToSnapshot(DEFINITION_TASK)
const OPTION_PHASE_MOUNT = {
	workflow: OPTION_WORKFLOW,
	escalate: Math.abs,
	lifecycle: LIFECYCLE_FIXTURE,
	now: Date.now,
}
const OPTION_TASK_MOUNT = {
	phase: OPTION_PHASE,
	escalate: Math.abs,
	lifecycle: LIFECYCLE_FIXTURE,
	now: Date.now,
}

const FOLD_DEFINITION = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [
		{ id: 'build', name: 'Build', tasks: [{ id: 'lint', name: 'Lint' }] },
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload' }] },
	],
})
const FOLD_START: WorkflowEntry = Object.freeze({
	id: 'release:1',
	run: 'release',
	sequence: 1,
	event: 'start',
	owner: 'runner-a',
	timestamp: 41,
	path: ['build', 'lint'],
})
const FOLD_RESULT: TaskResult = Object.freeze({
	task: {
		id: 'lint',
		name: 'Lint',
		phase: { id: 'build', name: 'Build', workflow: { id: 'release', name: 'Release' } },
	},
	phase: { id: 'build', name: 'Build', workflow: { id: 'release', name: 'Release' } },
	workflow: { id: 'release', name: 'Release' },
	status: 'completed',
	result: success('linted'),
	timestamp: 42,
})

describe('computeSubjectKey', () => {
	it('serializes the entries in sorted key order', () => {
		expect(computeSubjectKey({ from: 'pending', event: 'start', retryable: true })).toBe(
			'[["event","start"],["from","pending"],["retryable",true]]',
		)
	})

	it('returns one key for subjects written in another key order', () => {
		expect([
			computeSubjectKey({ retryable: false, from: 'running', event: 'fail' }),
			computeSubjectKey({ event: 'fail', retryable: false, from: 'running' }),
		]).toStrictEqual([
			'[["event","fail"],["from","running"],["retryable",false]]',
			'[["event","fail"],["from","running"],["retryable",false]]',
		])
	})

	it('returns another key for a changed, an extra, or a missing field', () => {
		expect([
			computeSubjectKey({ aborted: true }),
			computeSubjectKey({ aborted: 'true' }),
			computeSubjectKey({ aborted: 1 }),
			computeSubjectKey({ aborted: true, expired: false }),
			computeSubjectKey({}),
		]).toStrictEqual([
			'[["aborted",true]]',
			'[["aborted","true"]]',
			'[["aborted",1]]',
			'[["aborted",true],["expired",false]]',
			'[]',
		])
	})

	it('returns one key for a `-0` value and a `0` value', () => {
		expect([computeSubjectKey({ budget: -0 }), computeSubjectKey({ budget: 0 })]).toStrictEqual([
			'[["budget",0]]',
			'[["budget",0]]',
		])
	})

	it.for<[string, unknown]>([
		['an `undefined` value', undefined],
		['a `NaN` value', Number.NaN],
		['an infinite value', Number.POSITIVE_INFINITY],
		['a `null` value', null],
		['a function', () => undefined],
		['a symbol', Symbol('aborted')],
		['a bigint value', 1n],
		['a nested object', { reason: 'timeout' }],
		['an array', [true]],
	])('throws an `INVARIANT` error naming a field holding %s', ([, value]) => {
		expect(() => computeSubjectKey({ aborted: true, extra: value })).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				context: { fields: ['extra'] },
			}),
		)
	})

	it('throws an `INVARIANT` error carrying the read error for a revoked proxy and a throwing accessor', () => {
		const revocable = Proxy.revocable({ aborted: true }, {})
		revocable.revoke()
		const failure = new Error('unreadable')
		const throwing = Object.defineProperty({ aborted: true }, 'expired', {
			enumerable: true,
			get: () => {
				throw failure
			},
		})
		expect(() => computeSubjectKey(revocable.proxy)).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				cause: expect.any(TypeError),
			}),
		)
		expect(() => computeSubjectKey(throwing)).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'INVARIANT', cause: failure }),
		)
	})
})

describe('findSubjectAnswer', () => {
	const answers = new Map([['[["aborted",true]]', 'stop']])

	it('returns the answer the subject key maps to', () => {
		expect(findSubjectAnswer(answers, { aborted: true }, 'settle')).toBe('stop')
	})

	it.for<[string, unknown]>([
		['a subject outside the answers', { aborted: false }],
		['a subject that is a string', '[["aborted",true]]'],
		['a `null` subject', null],
	])('throws an `INVARIANT` error naming the method and %s', ([, subject]) => {
		expect(() => findSubjectAnswer(answers, subject, 'settle')).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Lifecycle settle has no answer for the subject',
				context: { method: 'settle', subject },
			}),
		)
		expect(() => findSubjectAnswer(answers, subject, 'settle')).toThrow(
			expect.not.objectContaining({ cause: expect.anything() }),
		)
	})

	it('throws an `INVARIANT` error for a number and a `null` subject even when the empty subject has an answer', () => {
		const empty = new Map([['[]', 'none']])
		expect(findSubjectAnswer(empty, {}, 'derive')).toBe('none')
		expect(() => findSubjectAnswer(empty, 7, 'derive')).toThrow(
			expect.objectContaining({ code: 'INVARIANT', context: { method: 'derive', subject: 7 } }),
		)
		expect(() => findSubjectAnswer(empty, null, 'derive')).toThrow(
			expect.objectContaining({ code: 'INVARIANT', context: { method: 'derive', subject: null } }),
		)
	})

	it('throws an `INVARIANT` error carrying the key refusal for a subject with an `undefined` field', () => {
		const subject = { aborted: true, extra: undefined }
		expect(() => findSubjectAnswer(answers, subject, 'settle')).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				context: { method: 'settle', subject },
				cause: expect.objectContaining({
					name: 'WorkflowError',
					code: 'INVARIANT',
					context: { fields: ['extra'] },
				}),
			}),
		)
	})
})

describe('buildRuleError', () => {
	it('builds an `INVARIANT` error naming the rule, the answer, and the conclusions', () => {
		const error = buildRuleError(
			createRule('bad', [createAtom('from', 'equals', 'pending')], createAtom('to', 'equals', 'x')),
			{ to: 'x' },
			'transition',
		)
		expect(error).toEqual(
			expect.objectContaining({
				name: 'WorkflowError',
				message: 'Rule bad concludes no transition',
				code: 'INVARIANT',
				context: { rule: 'bad', conclusions: { to: 'x' } },
			}),
		)
		expect(error).toBeInstanceOf(Error)
	})
})

describe('ruleToTransition', () => {
	it('projects an `accepted` flag and a `refused` flag into frozen answers', () => {
		const accepted = ruleToTransition(
			createRule(
				'accepted',
				[createAtom('from', 'equals', 'pending')],
				createCompound('and', [
					createAtom('to', 'equals', 'running'),
					createAtom('accepted', 'equals', true),
				]),
			),
		)
		const refused = ruleToTransition(
			createRule(
				'refused',
				[createAtom('from', 'equals', 'failed')],
				createCompound('and', [
					createAtom('to', 'equals', 'failed'),
					createAtom('refused', 'equals', true),
				]),
			),
		)
		expect([accepted, refused]).toStrictEqual([
			{ accepted: true, to: 'running', rule: 'accepted' },
			{ accepted: false, to: 'failed', rule: 'refused' },
		])
		expect([Object.isFrozen(accepted), Object.isFrozen(refused)]).toStrictEqual([true, true])
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['a silent row with neither flag', createAtom('to', 'equals', 'running'), { to: 'running' }],
		[
			'both flags',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('accepted', 'equals', true),
				createAtom('refused', 'equals', true),
			]),
			{ to: 'running', accepted: true, refused: true },
		],
		[
			'an unknown status',
			createCompound('and', [
				createAtom('to', 'equals', 'paused'),
				createAtom('accepted', 'equals', true),
			]),
			{ to: 'paused', accepted: true },
		],
		[
			'a `yes` string answer',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('accepted', 'equals', 'yes'),
			]),
			{ to: 'running', accepted: 'yes' },
		],
		[
			'a `false` accepted answer',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('accepted', 'equals', false),
			]),
			{ to: 'running', accepted: false },
		],
		[
			'an extra key',
			createCompound('and', [
				createAtom('to', 'equals', 'running'),
				createAtom('accepted', 'equals', true),
				createAtom('origin', 'equals', 'handler'),
			]),
			{ to: 'running', accepted: true, origin: 'handler' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToTransition(createRule('bad', [createAtom('from', 'equals', 'pending')], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no transition',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('ruleToDerivation', () => {
	it('projects a status conclusion into a frozen answer', () => {
		const answer = ruleToDerivation(
			createRule(
				'phase',
				[createAtom('level', 'equals', 'phase')],
				createAtom('status', 'equals', 'skipped'),
			),
		)
		expect(answer).toStrictEqual({ status: 'skipped', rule: 'phase' })
		expect(Object.isFrozen(answer)).toBe(true)
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['an unknown status', createAtom('status', 'equals', 'paused'), { status: 'paused' }],
		['another key', createAtom('to', 'equals', 'running'), { to: 'running' }],
		[
			'an extra key',
			createCompound('and', [
				createAtom('status', 'equals', 'running'),
				createAtom('level', 'equals', 'phase'),
			]),
			{ status: 'running', level: 'phase' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToDerivation(createRule('bad', [createAtom('level', 'equals', 'phase')], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no status',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('ruleToAdmission', () => {
	it('projects a refusal, a stop, and a dispatch into frozen answers', () => {
		const answers = [
			createCompound('and', [
				createAtom('refused', 'equals', true),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			createCompound('and', [
				createAtom('admitted', 'equals', true),
				createAtom('stopped', 'equals', true),
			]),
			createCompound('and', [
				createAtom('admitted', 'equals', true),
				createAtom('dispatched', 'equals', true),
			]),
		].map((conclusion, index) =>
			ruleToAdmission(
				createRule(`rule${index}`, [createAtom('tree', 'equals', 'ready')], conclusion),
			),
		)
		expect(answers).toStrictEqual([
			{ admitted: false, stopped: false, code: 'CLAIM', rule: 'rule0' },
			{ admitted: true, stopped: true, rule: 'rule1' },
			{ admitted: true, stopped: false, rule: 'rule2' },
		])
		expect(answers.map((answer) => Object.isFrozen(answer))).toStrictEqual([true, true, true])
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['a silent row with no flag', createAtom('code', 'equals', 'CLAIM'), { code: 'CLAIM' }],
		['a refusal with no code', createAtom('refused', 'equals', true), { refused: true }],
		[
			'both an admission flag and a refusal flag',
			createCompound('and', [
				createAtom('admitted', 'equals', true),
				createAtom('refused', 'equals', true),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			{ admitted: true, refused: true, code: 'CLAIM' },
		],
		[
			'an admission with neither departure flag',
			createAtom('admitted', 'equals', true),
			{ admitted: true },
		],
		[
			'an admission with both departure flags',
			createCompound('and', [
				createAtom('admitted', 'equals', true),
				createAtom('stopped', 'equals', true),
				createAtom('dispatched', 'equals', true),
			]),
			{ admitted: true, stopped: true, dispatched: true },
		],
		[
			'a refusal that stops',
			createCompound('and', [
				createAtom('refused', 'equals', true),
				createAtom('stopped', 'equals', true),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			{ refused: true, stopped: true, code: 'CLAIM' },
		],
		[
			'an admission with a code',
			createCompound('and', [
				createAtom('admitted', 'equals', true),
				createAtom('dispatched', 'equals', true),
				createAtom('code', 'equals', 'CLAIM'),
			]),
			{ admitted: true, dispatched: true, code: 'CLAIM' },
		],
		[
			'an unknown code',
			createCompound('and', [
				createAtom('refused', 'equals', true),
				createAtom('code', 'equals', 'LOST'),
			]),
			{ refused: true, code: 'LOST' },
		],
		[
			'a `yes` string admission',
			createCompound('and', [
				createAtom('admitted', 'equals', 'yes'),
				createAtom('dispatched', 'equals', true),
			]),
			{ admitted: 'yes', dispatched: true },
		],
		[
			'a `false` admitted answer',
			createCompound('and', [
				createAtom('admitted', 'equals', false),
				createAtom('dispatched', 'equals', true),
			]),
			{ admitted: false, dispatched: true },
		],
		[
			'an extra key',
			createCompound('and', [
				createAtom('admitted', 'equals', true),
				createAtom('dispatched', 'equals', true),
				createAtom('event', 'equals', 'start'),
			]),
			{ admitted: true, dispatched: true, event: 'start' },
		],
		[
			'a refusal with an extra key',
			createCompound('and', [
				createAtom('refused', 'equals', true),
				createAtom('code', 'equals', 'CLAIM'),
				createAtom('event', 'equals', 'start'),
			]),
			{ refused: true, code: 'CLAIM', event: 'start' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToAdmission(createRule('bad', [createAtom('tree', 'equals', 'ready')], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no admission',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('ruleToSettlement', () => {
	it('projects an event and a failure with its origin into frozen answers', () => {
		const answers = [
			createAtom('event', 'equals', 'start'),
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'handler'),
			]),
		].map((conclusion, index) =>
			ruleToSettlement(
				createRule(`rule${index}`, [createAtom('aborted', 'equals', false)], conclusion),
			),
		)
		expect(answers).toStrictEqual([
			{ event: 'start', rule: 'rule0' },
			{ event: 'fail', origin: 'handler', rule: 'rule1' },
		])
		expect(answers.map((answer) => Object.isFrozen(answer))).toStrictEqual([true, true])
	})

	it.for<[string, Expression, Readonly<Record<string, unknown>>]>([
		['a failure with no origin', createAtom('event', 'equals', 'fail'), { event: 'fail' }],
		[
			'an origin on another event',
			createCompound('and', [
				createAtom('event', 'equals', 'start'),
				createAtom('origin', 'equals', 'handler'),
			]),
			{ event: 'start', origin: 'handler' },
		],
		[
			'an unknown origin',
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'crash'),
			]),
			{ event: 'fail', origin: 'crash' },
		],
		['an unknown event', createAtom('event', 'equals', 'retry'), { event: 'retry' }],
		[
			'an extra key',
			createCompound('and', [
				createAtom('event', 'equals', 'stop'),
				createAtom('status', 'equals', 'stopped'),
			]),
			{ event: 'stop', status: 'stopped' },
		],
		[
			'a failure with an extra key',
			createCompound('and', [
				createAtom('event', 'equals', 'fail'),
				createAtom('origin', 'equals', 'handler'),
				createAtom('status', 'equals', 'failed'),
			]),
			{ event: 'fail', origin: 'handler', status: 'failed' },
		],
	])('throws an `INVARIANT` error for a conclusion with %s', ([, conclusion, conclusions]) => {
		expect(() =>
			ruleToSettlement(createRule('bad', [createAtom('aborted', 'equals', false)], conclusion)),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Rule bad concludes no settlement',
				context: { rule: 'bad', conclusions },
			}),
		)
	})
})

describe('describeWorkflowFaults', () => {
	it('names an unreadable value when no fault and no repeated id is listed', () => {
		expect(
			describeWorkflowFaults('Workflow definition', workflowDefinitionContract.schema, [], []),
		).toBe('Workflow definition refused: it could not be read; send plain JSON data')
	})

	it('lists the repeated ids before the faults under one heading', () => {
		const text = describeWorkflowFaults(
			'Workflow definition',
			workflowDefinitionContract.schema,
			[{ reason: 'extra', path: ['bails'] }],
			[['phases', '1', 'id']],
		)
		const lines = text.split('\n')
		expect(lines[0]).toBe('Workflow definition refused; correct each line and send it again:')
		expect(lines[1]).toMatch(
			/^Repeated ids at .*phases.*; give each phase, and each task within one phase, a unique id$/u,
		)
		expect(lines.slice(2).join('\n')).toContain('bails')
	})

	it('stays within the `FAULT_TEXT_LIMIT` constant for more faults and repeated ids than the cap holds', () => {
		const faults = Array.from({ length: FAULT_TEXT_LIMIT }, (_, index) => ({
			reason: 'extra' as const,
			path: [`unexpected${index}`],
		}))
		const duplicates = Array.from({ length: FAULT_TEXT_LIMIT }, (_, index) => [
			'phases',
			String(index),
			'id',
		])
		const text = describeWorkflowFaults(
			'Workflow definition',
			workflowDefinitionContract.schema,
			faults,
			duplicates,
		)
		expect(text.length).toBeLessThanOrEqual(FAULT_TEXT_LIMIT)
		expect(text).toContain('unexpected0')
	})
})

describe('admitDefinition', () => {
	const stable = createRecorder()
	const steady = admitDefinition(
		workflowDefinitionContract,
		Object.defineProperty({ id: 'release', name: 'Release' }, 'phases', {
			enumerable: true,
			get: () => {
				stable.handler()
				return [DEFINITION_PHASE]
			},
		}),
		'SCHEDULE',
		'Workflow definition',
	)
	const limits = Array.from({ length: stable.calls.length + 1 }, (_, index) => index + 1)

	it('returns an owned copy of an admitted definition', () => {
		const admitted = admitDefinition(
			workflowDefinitionContract,
			DEFINITION,
			'SCHEDULE',
			'Workflow definition',
		)
		expect(admitted).toEqual({ success: true, value: DEFINITION })
		expect(admitted.success && admitted.value !== DEFINITION).toBe(true)
		expect(admitted.success && admitted.value.phases !== DEFINITION.phases).toBe(true)
	})

	it('refuses a value a lossless repair would fix, with the fault at its path', () => {
		const refused = admitDefinition(
			workflowDefinitionContract,
			{
				...DEFINITION,
				phases: [{ ...DEFINITION_PHASE, tasks: [{ ...DEFINITION_TASK, timeout: '5000' }] }],
			},
			'SCHEDULE',
			'Workflow definition',
		)
		expect(refused.success).toBe(false)
		expect(!refused.success && refused.error.context?.faults).toMatchObject([
			{ path: ['phases', '0', 'tasks', '0', 'timeout'] },
		])
	})

	it('refuses with every contract fault and every repeated id listed in the context', () => {
		const refused = admitDefinition(
			workflowDefinitionContract,
			{ ...DEFINITION, bails: true, phases: [DEFINITION_PHASE, DEFINITION_PHASE] },
			'SCHEDULE',
			'Workflow definition',
		)
		expect(refused.success).toBe(false)
		expect(!refused.success && isWorkflowError(refused.error)).toBe(true)
		expect(!refused.success && refused.error.code).toBe('SCHEDULE')
		expect(!refused.success && refused.error.context).toStrictEqual({
			faults: [{ reason: 'extra', path: ['bails'] }],
			duplicates: [['phases', '1', 'id']],
		})
		expect(!refused.success && refused.error.message).toMatch(/Repeated ids at[\s\S]*bails/u)
	})

	it('refuses a definition whose only fault is a repeated task id', () => {
		const refused = admitDefinition(
			phaseDefinitionContract,
			{ ...DEFINITION_PHASE, tasks: [DEFINITION_TASK, DEFINITION_TASK] },
			'MUTATION',
			'Phase definition',
		)
		expect(!refused.success && refused.error.code).toBe('MUTATION')
		expect(!refused.success && refused.error.context).toStrictEqual({
			faults: [],
			duplicates: [['tasks', '1', 'id']],
		})
	})

	it('refuses a value that is no record with a `type` fault', () => {
		const refused = admitDefinition(
			workflowDefinitionContract,
			'release',
			'SCHEDULE',
			'Workflow definition',
		)
		expect(!refused.success && refused.error.context?.faults).toMatchObject([
			{ reason: 'type', path: [] },
		])
	})

	it('carries the contract read failure of a throwing accessor as the cause', () => {
		const throwing = Object.defineProperty({ id: 'release', name: 'Release' }, 'phases', {
			enumerable: true,
			get: () => {
				throw new Error('unreadable')
			},
		})
		const refused = admitDefinition(
			workflowDefinitionContract,
			throwing,
			'SCHEDULE',
			'Workflow definition',
		)
		expect(!refused.success && refused.error.cause).toMatchObject({ code: 'structure' })
	})

	it('admits a stable `phases` getter after reading it at least one time', () => {
		expect(steady.success).toBe(true)
		expect(stable.calls.length).toBeGreaterThan(0)
	})

	it.for(limits)(
		'admits no repeated phase id when the phases repeat for the first %s reads only',
		(limit) => {
			const reads = createRecorder()
			const changing = Object.defineProperty({ id: 'release', name: 'Release' }, 'phases', {
				enumerable: true,
				get: () => {
					reads.handler()
					return reads.calls.length <= limit
						? [DEFINITION_PHASE, DEFINITION_PHASE]
						: [DEFINITION_PHASE]
				},
			})
			const admitted = admitDefinition(
				workflowDefinitionContract,
				changing,
				'SCHEDULE',
				'Workflow definition',
			)
			const ids = admitted.success ? admitted.value.phases.map((phase) => phase.id) : []
			expect(new Set(ids).size).toBe(ids.length)
		},
	)
})

describe('admitPatch', () => {
	it('returns an owned copy of an admitted patch', () => {
		const patch = { name: 'Compile again' }
		const admitted = admitPatch(taskUpdateContract, patch, 'compile')
		expect(admitted).toEqual({ success: true, value: patch })
		expect(admitted.success && admitted.value !== patch).toBe(true)
	})

	it.for<[string, unknown, string]>([
		['an empty patch', {}, 'changes nothing; set at least one of name, description'],
		['an undeclared key', { id: 'link' }, 'id'],
		['a number where a string belongs, with no repair', { name: 3 }, 'name'],
	])('refuses %s as a `MUTATION` failure naming the entry', ([, patch, text]) => {
		const refused = admitPatch(taskUpdateContract, patch, 'compile')
		expect(!refused.success && refused.error.code).toBe('MUTATION')
		expect(!refused.success && refused.error.context?.id).toBe('compile')
		expect(!refused.success && refused.error.message).toContain('"compile"')
		expect(!refused.success && refused.error.message).toContain(text)
	})
})

describe('scanDuplicateIds', () => {
	it.for<[string, unknown, ReadonlyArray<readonly string[]>]>([
		['a definition with unique ids', DEFINITION, []],
		[
			'a repeated phase id',
			{ phases: [DEFINITION_PHASE, DEFINITION_PHASE] },
			[['phases', '1', 'id']],
		],
		[
			'a repeated task id within one phase',
			{ phases: [{ tasks: [DEFINITION_TASK, { id: 'test' }, DEFINITION_TASK] }] },
			[['phases', '0', 'tasks', '2', 'id']],
		],
		[
			'a repeated task id of a phase definition',
			{ tasks: [DEFINITION_TASK, DEFINITION_TASK] },
			[['tasks', '1', 'id']],
		],
		[
			'one task id in two phases',
			{ phases: [DEFINITION_PHASE, { ...DEFINITION_PHASE, id: 'test' }] },
			[],
		],
		['a value that is no record', 'release', []],
		['entries without an id', { phases: [{ tasks: [] }, { tasks: [] }] }, []],
		[
			'one value repeating a phase id and a task id, phases first',
			{
				phases: [
					{ ...DEFINITION_PHASE, tasks: [DEFINITION_TASK, DEFINITION_TASK] },
					DEFINITION_PHASE,
				],
			},
			[
				['phases', '1', 'id'],
				['phases', '0', 'tasks', '1', 'id'],
			],
		],
	])('returns the path of each repeated id for %s', ([, value, paths]) => {
		expect(scanDuplicateIds(value)).toStrictEqual(paths)
	})

	it('returns no path rather than throwing for a throwing accessor', () => {
		const throwing = Object.defineProperty({}, 'phases', {
			enumerable: true,
			get: () => {
				throw new Error('unreadable')
			},
		})
		expect(scanDuplicateIds(throwing)).toStrictEqual([])
	})
})

describe('buildWorkflowContext', () => {
	it('copies the identity fields of a node, drops every other field, and omits an absent description', () => {
		const context = buildWorkflowContext(DEFINITION)
		expect(context).toStrictEqual({ id: 'release', name: 'Release' })
		expect(Object.isFrozen(context)).toBe(true)
		expect(
			buildWorkflowContext({ ...DEFINITION_PHASE, description: 'Builds the sources' }),
		).toStrictEqual({
			id: 'build',
			name: 'Build',
			description: 'Builds the sources',
		})
	})
})

describe('buildPhaseContext', () => {
	it('builds a frozen context carrying a frozen workflow lineage', () => {
		const context = buildPhaseContext(DEFINITION, DEFINITION_PHASE)
		expect(context).toStrictEqual({
			id: 'build',
			name: 'Build',
			workflow: { id: 'release', name: 'Release' },
		})
		expect([Object.isFrozen(context), Object.isFrozen(context.workflow)]).toStrictEqual([
			true,
			true,
		])
	})
})

describe('buildTaskContext', () => {
	it('builds a frozen context carrying the frozen phase and workflow lineage', () => {
		const phase = buildPhaseContext(DEFINITION, DEFINITION_PHASE)
		const context = buildTaskContext(phase, DEFINITION_TASK)
		expect(context).toStrictEqual({
			id: 'compile',
			name: 'Compile',
			phase: { id: 'build', name: 'Build', workflow: { id: 'release', name: 'Release' } },
		})
		expect([
			Object.isFrozen(context),
			Object.isFrozen(context.phase),
			Object.isFrozen(context.phase.workflow),
		]).toStrictEqual([true, true, true])
	})
})

describe('matchesContext', () => {
	it('compares the id, the name, and the description, an absent description matching only another absent one', () => {
		const context = { id: 'build', name: 'Build' }
		const described = { ...context, description: 'Builds' }
		expect([
			matchesContext(context, { id: 'build', name: 'Build' }),
			matchesContext(context, described),
			matchesContext(described, context),
			matchesContext(described, { ...context, description: 'Builds' }),
			matchesContext(described, { ...context, description: 'Builds all' }),
			matchesContext(context, { id: 'build', name: 'Build all' }),
			matchesContext(context, { id: 'test', name: 'Build' }),
		]).toStrictEqual([true, false, false, true, false, false, false])
	})
})

describe('matchesKeys', () => {
	it('accepts a record whose own keys all appear in the list, an empty record included, and rejects a record holding an undeclared key', () => {
		expect([
			matchesKeys({ id: 'build' }, ['id', 'name']),
			matchesKeys({}, ['id']),
			matchesKeys({ id: 'build', tasks: [] }, ['id', 'name']),
		]).toStrictEqual([true, true, false])
	})
})

describe('definitionToSnapshot', () => {
	it('mints an all-pending snapshot at sequence 0 stamped with the given time', () => {
		const snapshot = definitionToSnapshot(DEFINITION, 7)
		expect(snapshot).toStrictEqual({
			id: 'release',
			name: 'Release',
			status: 'pending',
			bail: false,
			paused: false,
			phases: [
				{
					id: 'build',
					name: 'Build',
					status: 'pending',
					bail: false,
					concurrency: 2,
					tasks: [
						{
							id: 'compile',
							name: 'Compile',
							status: 'pending',
							metadata: {},
							attempts: 0,
							behavior: 'tsc',
							retries: 2,
							timeout: 5000,
						},
					],
				},
			],
			sequence: 0,
			created: 7,
			updated: 7,
		})
		expect(isWorkflowSnapshot(snapshot)).toBe(true)
	})

	it('carries the workflow and phase descriptions and mints a fresh metadata record per task', () => {
		const snapshot = definitionToSnapshot(
			{
				...DEFINITION,
				description: 'Ships the build',
				phases: [
					{
						...DEFINITION_PHASE,
						description: 'Builds the sources',
						tasks: [DEFINITION_TASK, { ...DEFINITION_TASK, id: 'bundle' }],
					},
				],
			},
			7,
		)
		const phase = snapshot.phases[0]
		const metadata = phase?.tasks.map((task) => task.metadata) ?? []
		expect([snapshot.description, phase?.description]).toStrictEqual([
			'Ships the build',
			'Builds the sources',
		])
		expect(metadata).toStrictEqual([{}, {}])
		expect(metadata[0]).not.toBe(metadata[1])
		expect(metadata[0]).not.toBe(definitionToSnapshot(DEFINITION, 7).phases[0]?.tasks[0]?.metadata)
	})

	it('applies the effective `bail` policy to each phase that declares none', () => {
		const definition = {
			...DEFINITION,
			bail: false,
			phases: [DEFINITION_PHASE, { ...DEFINITION_PHASE, id: 'test', bail: false }],
		}
		const snapshot = definitionToSnapshot(definition, 7, true)
		expect([snapshot.bail, ...snapshot.phases.map((phase) => phase.bail)]).toStrictEqual([
			true,
			true,
			false,
		])
		expect(definitionToSnapshot({ ...DEFINITION, bail: true }, 7).bail).toBe(true)
	})
})

describe('phaseDefinitionToSnapshot', () => {
	it('inherits the workflow `bail` policy, carries the description, and omits an absent `concurrency` field', () => {
		expect(
			phaseDefinitionToSnapshot(
				{ id: 'test', name: 'Test', description: 'Runs the suites', tasks: [] },
				true,
			),
		).toStrictEqual({
			id: 'test',
			name: 'Test',
			description: 'Runs the suites',
			status: 'pending',
			bail: true,
			tasks: [],
		})
	})
})

describe('taskDefinitionToSnapshot', () => {
	it('mints a fresh pending task with empty metadata and omits absent settings', () => {
		expect(
			taskDefinitionToSnapshot({ id: 'lint', name: 'Lint', description: 'Runs the linter' }),
		).toStrictEqual({
			id: 'lint',
			name: 'Lint',
			description: 'Runs the linter',
			status: 'pending',
			metadata: {},
			attempts: 0,
		})
	})
})

describe('findFailure', () => {
	it('returns the first failed result past a result without an outcome and `undefined` when none failed', () => {
		const workflow = { id: 'release', name: 'Release' }
		const phase = { ...workflow, id: 'build', workflow }
		const skipped: TaskResult = {
			task: { id: 'compile', name: 'Compile', phase },
			phase,
			workflow,
			status: 'skipped',
			timestamp: 1,
		}
		const completed: TaskResult = {
			...skipped,
			status: 'completed',
			result: { success: true, value: 'built' },
		}
		const failed: TaskResult = {
			...completed,
			status: 'failed',
			result: { success: false, error: { origin: 'handler', message: 'Exit 2' } },
		}
		expect(findFailure([skipped, completed, failed, { ...failed, timestamp: 2 }])).toBe(failed)
		expect(findFailure([skipped, completed])).toBeUndefined()
	})
})

describe('buildWorkflowOptionError', () => {
	it('names the door in the message and the context and carries the code', () => {
		const error = buildWorkflowOptionError('SCHEDULE', 'new Phase', {
			reason: 'missing',
			path: ['workflow'],
			key: 'workflow',
		})
		expect(isWorkflowError(error)).toBe(true)
		expect(error.code).toBe('SCHEDULE')
		expect(error.context).toStrictEqual({ door: 'new Phase' })
		expect(error.message).toContain('new Phase')
	})

	it.each([
		[
			'new FlowController: missing required option id; expected a non-empty string',
			() => Reflect.construct(FlowController, ['payload', {}]),
		],
		[
			'new FlowController: missing required option abort; expected an abort handle',
			() => Reflect.construct(FlowController, ['payload', { id: 'unit' }]),
		],
		[
			'new FlowController: missing required option signal; expected an AbortSignal',
			() => Reflect.construct(FlowController, ['payload', { id: 'unit', abort: OPTION_ABORT }]),
		],
		[
			'new FlowController: missing required option spawn; expected a function',
			() =>
				Reflect.construct(FlowController, [
					'payload',
					{ id: 'unit', abort: OPTION_ABORT, signal: OPTION_ABORT.signal },
				]),
		],
		[
			'new FlowController: missing required option attempt; expected a safe integer of at least 1',
			() =>
				Reflect.construct(FlowController, [
					'payload',
					{ id: 'unit', abort: OPTION_ABORT, signal: OPTION_ABORT.signal, spawn: Math.abs },
				]),
		],
		[
			'new TaskController: missing required option signal; expected an AbortSignal',
			() => Reflect.construct(TaskController, [{}]),
		],
		[
			'new TaskController: missing required option task; expected a task',
			() => Reflect.construct(TaskController, [{ signal: OPTION_ABORT.signal }]),
		],
		[
			'new TaskController: missing required option attempt; expected a safe integer of at least 1',
			() => Reflect.construct(TaskController, [{ signal: OPTION_ABORT.signal, task: OPTION_TASK }]),
		],
		[
			'new TaskController: missing required option results; expected a function',
			() =>
				Reflect.construct(TaskController, [
					{ signal: OPTION_ABORT.signal, task: OPTION_TASK, attempt: 1 },
				]),
		],
		[
			'new TaskController: missing required option report; expected a function',
			() =>
				Reflect.construct(TaskController, [
					{ signal: OPTION_ABORT.signal, task: OPTION_TASK, attempt: 1, results: Math.abs },
				]),
		],
		[
			'new TaskController: missing required option pulse; expected a function',
			() =>
				Reflect.construct(TaskController, [
					{
						signal: OPTION_ABORT.signal,
						task: OPTION_TASK,
						attempt: 1,
						results: Math.abs,
						report: Math.abs,
					},
				]),
		],
		[
			'new WorkflowRunner: missing required option pacer; expected a flow pacer',
			() => Reflect.construct(WorkflowRunner, [{}]),
		],
		[
			'new WorkflowRunner: missing required option functions; expected a record of functions',
			() => Reflect.construct(WorkflowRunner, [{ pacer: OPTION_PACER }]),
		],
		[
			'new WorkflowRunner: missing required option lifecycle; expected a lifecycle',
			() => Reflect.construct(WorkflowRunner, [{ pacer: OPTION_PACER, functions: {} }]),
		],
		[
			'new WorkflowRunner: missing required option owner; expected a non-empty string',
			() =>
				Reflect.construct(WorkflowRunner, [
					{ pacer: OPTION_PACER, functions: {}, lifecycle: LIFECYCLE_FIXTURE },
				]),
		],
		[
			'new WorkflowRunner: missing required option now; expected a function',
			() =>
				Reflect.construct(WorkflowRunner, [
					{ pacer: OPTION_PACER, functions: {}, lifecycle: LIFECYCLE_FIXTURE, owner: 'runner' },
				]),
		],
		[
			'new WorkflowRunner: missing required option pool; expected an object',
			() =>
				Reflect.construct(WorkflowRunner, [
					{
						pacer: OPTION_PACER,
						functions: {},
						lifecycle: LIFECYCLE_FIXTURE,
						owner: 'runner',
						now: Date.now,
					},
				]),
		],
		[
			'new WorkflowPersistence: missing required option workflow; expected a workflow',
			() => Reflect.construct(WorkflowPersistence, [{}]),
		],
		[
			'new WorkflowPersistence: missing required option storage; expected a workflow storage',
			() => Reflect.construct(WorkflowPersistence, [{ workflow: OPTION_WORKFLOW }]),
		],
		[
			'new WorkflowPersistence: missing required option owner; expected a non-empty string',
			() =>
				Reflect.construct(WorkflowPersistence, [
					{ workflow: OPTION_WORKFLOW, storage: OPTION_STORAGE },
				]),
		],
		[
			'new WorkflowPersistence: missing required option now; expected a function',
			() =>
				Reflect.construct(WorkflowPersistence, [
					{ workflow: OPTION_WORKFLOW, storage: OPTION_STORAGE, owner: 'runner' },
				]),
		],
		[
			'new Phase: missing required option workflow; expected a workflow',
			() => Reflect.construct(Phase, [OPTION_PHASE_SNAPSHOT, {}]),
		],
		[
			'new Phase: missing required option escalate; expected a function',
			() => Reflect.construct(Phase, [OPTION_PHASE_SNAPSHOT, { workflow: OPTION_WORKFLOW }]),
		],
		[
			'new Phase: missing required option lifecycle; expected a lifecycle',
			() =>
				Reflect.construct(Phase, [
					OPTION_PHASE_SNAPSHOT,
					{ workflow: OPTION_WORKFLOW, escalate: Math.abs },
				]),
		],
		[
			'new Phase: missing required option now; expected a function',
			() =>
				Reflect.construct(Phase, [
					OPTION_PHASE_SNAPSHOT,
					{ workflow: OPTION_WORKFLOW, escalate: Math.abs, lifecycle: LIFECYCLE_FIXTURE },
				]),
		],
		[
			'new Phase: missing required option id; expected a non-empty string',
			() => Reflect.construct(Phase, [{}, OPTION_PHASE_MOUNT]),
		],
		[
			'new Phase: missing required option name; expected a non-empty string',
			() => Reflect.construct(Phase, [{ id: 'build' }, OPTION_PHASE_MOUNT]),
		],
		[
			'new Phase: missing required option status; expected one of pending, running, completed, failed, skipped, or stopped',
			() => Reflect.construct(Phase, [{ id: 'build', name: 'Build' }, OPTION_PHASE_MOUNT]),
		],
		[
			'new Phase: missing required option bail; expected a boolean',
			() =>
				Reflect.construct(Phase, [
					{ id: 'build', name: 'Build', status: 'pending' },
					OPTION_PHASE_MOUNT,
				]),
		],
		[
			'new Phase: missing required option tasks; expected an array',
			() =>
				Reflect.construct(Phase, [
					{ id: 'build', name: 'Build', status: 'pending', bail: false },
					OPTION_PHASE_MOUNT,
				]),
		],
		[
			'new Task: missing required option phase; expected a phase',
			() => Reflect.construct(Task, [OPTION_TASK_SNAPSHOT, {}]),
		],
		[
			'new Task: missing required option escalate; expected a function',
			() => Reflect.construct(Task, [OPTION_TASK_SNAPSHOT, { phase: OPTION_PHASE }]),
		],
		[
			'new Task: missing required option lifecycle; expected a lifecycle',
			() =>
				Reflect.construct(Task, [
					OPTION_TASK_SNAPSHOT,
					{ phase: OPTION_PHASE, escalate: Math.abs },
				]),
		],
		[
			'new Task: missing required option now; expected a function',
			() =>
				Reflect.construct(Task, [
					OPTION_TASK_SNAPSHOT,
					{ phase: OPTION_PHASE, escalate: Math.abs, lifecycle: LIFECYCLE_FIXTURE },
				]),
		],
		[
			'new Task: missing required option id; expected a non-empty string',
			() => Reflect.construct(Task, [{}, OPTION_TASK_MOUNT]),
		],
		[
			'new Task: missing required option name; expected a non-empty string',
			() => Reflect.construct(Task, [{ id: 'compile' }, OPTION_TASK_MOUNT]),
		],
		[
			'new Task: missing required option status; expected one of pending, running, completed, failed, skipped, or stopped',
			() => Reflect.construct(Task, [{ id: 'compile', name: 'Compile' }, OPTION_TASK_MOUNT]),
		],
		[
			'new Task: missing required option metadata; expected an object',
			() =>
				Reflect.construct(Task, [
					{ id: 'compile', name: 'Compile', status: 'pending' },
					OPTION_TASK_MOUNT,
				]),
		],
		[
			'new Task: missing required option attempts; expected a safe integer',
			() =>
				Reflect.construct(Task, [
					{ id: 'compile', name: 'Compile', status: 'pending', metadata: {} },
					OPTION_TASK_MOUNT,
				]),
		],
		[
			'new Workflow: missing required option lifecycle; expected a lifecycle',
			() => Reflect.construct(Workflow, [OPTION_WORKFLOW_SNAPSHOT, {}]),
		],
		[
			'new Workflow: missing required option now; expected a function',
			() =>
				Reflect.construct(Workflow, [OPTION_WORKFLOW_SNAPSHOT, { lifecycle: LIFECYCLE_FIXTURE }]),
		],
		[
			'new WorkflowManager: missing required option lifecycle; expected a lifecycle',
			() => Reflect.construct(WorkflowManager, [{}]),
		],
		[
			'new WorkflowManager: missing required option now; expected a function',
			() => Reflect.construct(WorkflowManager, [{ lifecycle: LIFECYCLE_FIXTURE }]),
		],
		[
			'new FlowRunner: missing required option handler; expected a function',
			() => Reflect.construct(FlowRunner, [{}]),
		],
		[
			'createWorkflowStorage: missing required option database; expected a workflow database',
			() => Reflect.apply(createWorkflowStorage, undefined, [{}]),
		],
	])('forwards the refusal message "%s" unchanged', (message, construct) => {
		const outcome = attempt(construct)
		expect(outcome).toMatchObject({ success: false, error: { message } })
		expect(isWorkflowError(Reflect.get(outcome, 'error'))).toBe(true)
	})
})

describe('moveEntry', () => {
	it('returns a copy with the entry moved and leaves the input unchanged', () => {
		const entries = ['build', 'test', 'ship']
		expect(moveEntry(entries, 0, 2)).toStrictEqual(['test', 'ship', 'build'])
		expect(moveEntry(entries, 2, 0)).toStrictEqual(['ship', 'build', 'test'])
		expect(entries).toStrictEqual(['build', 'test', 'ship'])
	})

	it.for<[string, number]>([
		['past the end', 3],
		['fractional', 1.5],
		['negative', -1],
	])('returns an unchanged copy that is not the input for a source position %s', ([, from]) => {
		const entries = ['build', 'test', 'ship']
		const moved = moveEntry(entries, from, 0)
		expect(moved).toStrictEqual(['build', 'test', 'ship'])
		expect(moved).not.toBe(entries)
	})
})

describe('scanSnapshotContext', () => {
	it('names the first malformed phase and task of a snapshot', () => {
		const snapshot = definitionToSnapshot(DEFINITION, 7)
		const phase = snapshot.phases[0]
		const task = phase?.tasks[0]
		expect(
			scanSnapshotContext({
				...snapshot,
				phases: [{ ...phase, tasks: [{ ...task, attempts: -1 }] }],
			}),
		).toStrictEqual({ phase: 'build', task: 'compile' })
		expect(scanSnapshotContext({ ...snapshot, phases: [{ ...phase, bail: 'no' }] })).toStrictEqual({
			phase: 'build',
		})
		expect(scanSnapshotContext(snapshot)).toBeUndefined()
		expect(scanSnapshotContext('release')).toBeUndefined()
	})

	it('names only the first of two malformed phases', () => {
		const snapshot = definitionToSnapshot(DEFINITION, 7)
		const phase = snapshot.phases[0]
		expect(
			scanSnapshotContext({
				...snapshot,
				phases: [
					{ ...phase, bail: 'no' },
					{ ...phase, id: 'test', bail: 'no' },
				],
			}),
		).toStrictEqual({ phase: 'build' })
	})

	it('returns `undefined` rather than throwing for a throwing accessor', () => {
		const throwing = Object.defineProperty({}, 'phases', {
			enumerable: true,
			get: () => {
				throw new Error('unreadable')
			},
		})
		expect(scanSnapshotContext(throwing)).toBeUndefined()
	})
})

// === Entities

describe('matchesTerminal', () => {
	it.each([
		['pending', false],
		['running', false],
		['completed', true],
		['failed', true],
		['skipped', true],
		['stopped', true],
	] as const)('reads %s as terminal %s', (status, terminal) => {
		expect(matchesTerminal(status)).toBe(terminal)
	})
})

describe('computePhasePresence', () => {
	it('sets each flag a task holds and none for an empty phase, in a frozen record', () => {
		const records = [
			computePhasePresence([]),
			computePhasePresence(['completed', 'pending', 'failed']),
			computePhasePresence(['stopped', 'skipped']),
		]
		expect(records).toStrictEqual([
			{
				level: 'phase',
				started: false,
				open: false,
				failed: false,
				stopped: false,
				completed: false,
			},
			{
				level: 'phase',
				started: true,
				open: true,
				failed: true,
				stopped: false,
				completed: true,
			},
			{
				level: 'phase',
				started: true,
				open: false,
				failed: false,
				stopped: true,
				completed: false,
			},
		])
		expect(records.map((record) => Object.isFrozen(record))).toStrictEqual([true, true, true])
	})

	it('reads presence and never a count across a list that holds each status twice', () => {
		expect(
			computePhasePresence([
				'failed',
				'failed',
				'stopped',
				'stopped',
				'completed',
				'completed',
				'running',
				'running',
			]),
		).toStrictEqual({
			level: 'phase',
			started: true,
			open: true,
			failed: true,
			stopped: true,
			completed: true,
		})
	})
})

describe('computePhaseStatus', () => {
	it.for<[string, LifecycleStatus, readonly LifecycleStatus[]]>([
		['no tasks', 'pending', []],
		['two pending tasks', 'pending', ['pending', 'pending']],
		['a completed and a pending task', 'running', ['completed', 'pending']],
		['two completed tasks', 'completed', ['completed', 'completed']],
		['a completed and a failed task', 'failed', ['completed', 'failed']],
		['two skipped tasks', 'skipped', ['skipped', 'skipped']],
		['a completed and a stopped task', 'stopped', ['completed', 'stopped']],
	])('derives the phase status of %s as %s', ([, status, statuses]) => {
		expect(computePhaseStatus(statuses, LIFECYCLE_FIXTURE)).toBe(status)
	})
})

describe('computeWorkflowStatus', () => {
	it.for<[string, LifecycleStatus, ReadonlyArray<{ status: LifecycleStatus; bail: boolean }>]>([
		['one pending phase', 'pending', [{ status: 'pending', bail: false }]],
		['one failed phase that bails', 'failed', [{ status: 'failed', bail: true }]],
		['one failed phase that does not bail', 'completed', [{ status: 'failed', bail: false }]],
		[
			'a completed and a running phase',
			'running',
			[
				{ status: 'completed', bail: false },
				{ status: 'running', bail: false },
			],
		],
		['one stopped phase', 'stopped', [{ status: 'stopped', bail: false }]],
	])('derives the workflow status of %s as %s', ([, status, phases]) => {
		expect(computeWorkflowStatus(phases, LIFECYCLE_FIXTURE)).toBe(status)
	})
})

describe('computeWorkflowPresence', () => {
	it('sets the `halted` flag of a failed phase under a `bail` policy of `true` and the `completed` flag under a `bail` policy of `false`', () => {
		const records = [
			computeWorkflowPresence([{ status: 'failed', bail: true }]),
			computeWorkflowPresence([
				{ status: 'failed', bail: false },
				{ status: 'pending', bail: true },
			]),
			computeWorkflowPresence([
				{ status: 'failed', bail: true },
				{ status: 'completed', bail: true },
			]),
		]
		expect(records).toStrictEqual([
			{
				level: 'workflow',
				halted: true,
				started: true,
				open: false,
				stopped: false,
				completed: false,
			},
			{
				level: 'workflow',
				halted: false,
				started: true,
				open: true,
				stopped: false,
				completed: true,
			},
			{
				level: 'workflow',
				halted: true,
				started: true,
				open: false,
				stopped: false,
				completed: true,
			},
		])
		expect(records.map((record) => Object.isFrozen(record))).toStrictEqual([true, true, true])
	})

	it('sets the `stopped`, `open`, and `completed` flags from the status alone and none for an empty workflow', () => {
		const records = [
			computeWorkflowPresence([
				{ status: 'stopped', bail: false },
				{ status: 'running', bail: true },
				{ status: 'completed', bail: true },
			]),
			computeWorkflowPresence([]),
		]
		expect(records).toStrictEqual([
			{
				level: 'workflow',
				halted: false,
				started: true,
				open: true,
				stopped: true,
				completed: true,
			},
			{
				level: 'workflow',
				halted: false,
				started: false,
				open: false,
				stopped: false,
				completed: false,
			},
		])
		expect(records.map((record) => Object.isFrozen(record))).toStrictEqual([true, true])
	})
})

describe('computeBoundary', () => {
	it.each([
		[[], 0],
		[['pending', 'pending'], 0],
		[['completed', 'running', 'pending'], 2],
		[['completed', 'pending', 'running', 'pending'], 3],
		[['completed', 'skipped'], 2],
	] as const)('places the pending suffix of %s at %s', (statuses, boundary) => {
		expect(computeBoundary(statuses)).toBe(boundary)
	})
})

describe('matchesFrontier', () => {
	const TASKS = [taskDefinitionToSnapshot({ id: 'compile', name: 'Compile' })]
	const PENDING: PhaseSnapshot = {
		id: 'pending',
		name: 'Pending',
		status: 'pending',
		bail: false,
		tasks: TASKS,
	}
	const COMPLETED: PhaseSnapshot = {
		...PENDING,
		id: 'completed',
		status: 'completed',
		tasks: [
			{
				...taskDefinitionToSnapshot({ id: 'compile', name: 'Compile' }),
				status: 'completed',
				attempts: 1,
			},
		],
	}
	const RUNNING: PhaseSnapshot = {
		...PENDING,
		id: 'running',
		status: 'running',
		tasks: [
			{
				...taskDefinitionToSnapshot({ id: 'compile', name: 'Compile' }),
				status: 'running',
				attempts: 1,
			},
		],
	}
	// A caller stopped one task before the phase started, so the phase derives `running` with no attempt.
	const FORCED: PhaseSnapshot = {
		...PENDING,
		id: 'forced',
		status: 'running',
		tasks: [
			{ ...taskDefinitionToSnapshot({ id: 'lint', name: 'Lint' }), status: 'stopped' },
			...TASKS,
		],
	}

	it('accepts phases that started in order', () => {
		expect(matchesFrontier([COMPLETED, RUNNING, PENDING])).toBe(true)
		expect(matchesFrontier([])).toBe(true)
	})

	it('refuses a started phase after a pending phase with tasks', () => {
		expect(matchesFrontier([PENDING, COMPLETED])).toBe(false)
		expect(matchesFrontier([RUNNING, COMPLETED])).toBe(false)
	})

	it('lets a run pass a pending phase with no tasks and a forced phase', () => {
		expect(matchesFrontier([{ ...PENDING, tasks: [] }, RUNNING])).toBe(true)
		expect(
			matchesFrontier([{ ...PENDING, status: 'skipped', override: 'skipped' }, COMPLETED]),
		).toBe(true)
		expect(
			matchesFrontier([PENDING, { ...COMPLETED, status: 'stopped', override: 'stopped' }]),
		).toBe(true)
	})

	it('blocks after a failed phase only under a `bail` policy of `true`', () => {
		const failed: PhaseSnapshot = { ...COMPLETED, id: 'failed', status: 'failed' }
		expect(matchesFrontier([failed, RUNNING])).toBe(true)
		expect(matchesFrontier([{ ...failed, bail: true }, RUNNING])).toBe(false)
	})

	it('refuses a second running phase whose task holds an attempt', () => {
		expect(matchesFrontier([RUNNING, { ...RUNNING, id: 'second' }])).toBe(false)
		expect(matchesFrontier([COMPLETED, { ...RUNNING, id: 'first' }, RUNNING])).toBe(false)
	})

	it('counts a running phase toward the bound only when one of its tasks holds an attempt', () => {
		expect(matchesFrontier([RUNNING, FORCED])).toBe(true)
		expect(matchesFrontier([COMPLETED, RUNNING, FORCED, PENDING])).toBe(true)
		expect(matchesFrontier([FORCED, { ...FORCED, id: 'later' }])).toBe(true)
	})

	it('still blocks a later launched phase after a running phase whose tasks hold no attempt', () => {
		expect(matchesFrontier([FORCED, RUNNING])).toBe(false)
		expect(matchesFrontier([FORCED, COMPLETED])).toBe(false)
	})
})

describe('normalizeTaskFailure', () => {
	it('keeps a catalog origin and a non-empty message in a frozen copy', () => {
		const input: TaskFailure = { origin: 'timeout', message: 'Deadline passed' }
		const normalized = normalizeTaskFailure(input)
		expect(normalized).toStrictEqual({ origin: 'timeout', message: 'Deadline passed' })
		expect(normalized).not.toBe(input)
		expect(Object.isFrozen(normalized)).toBe(true)
	})

	it('replaces an unknown origin and an empty message in a frozen copy', () => {
		const normalized: unknown = Reflect.apply(normalizeTaskFailure, undefined, [
			{ origin: 'crash', message: '' },
		])
		expect(normalized).toStrictEqual({ origin: 'handler', message: 'unknown failure' })
		expect(Object.isFrozen(normalized)).toBe(true)
		expect(normalizeTaskFailure({ origin: 'recovery', message: '' }).origin).toBe('recovery')
	})
})

describe('buildTaskResult', () => {
	it('stamps the task, phase, and workflow lineage beside the outcome and time', () => {
		const workflow = { id: 'release', name: 'Release' }
		const context = buildTaskContext(buildPhaseContext(workflow, { id: 'build', name: 'Build' }), {
			id: 'compile',
			name: 'Compile',
		})
		const result = buildTaskResult(
			context,
			'failed',
			{ success: false, error: { origin: 'handler', message: 'exit 2' } },
			12,
		)
		expect(result).toStrictEqual({
			task: context,
			phase: context.phase,
			workflow,
			status: 'failed',
			result: { success: false, error: { origin: 'handler', message: 'exit 2' } },
			timestamp: 12,
		})
		expect(isTaskResult(result)).toBe(true)
		expect(Object.isFrozen(result)).toBe(true)
	})

	it.for([
		['completed', { success: true, value: { files: ['index.js'] } }],
		['completed', { success: true, value: null }],
		['failed', { success: false, error: { origin: 'timeout', message: 'deadline passed' } }],
	] as const)('builds a %s result that the `isTaskResult` guard accepts', ([status, outcome]) => {
		const context = buildTaskContext(
			buildPhaseContext(
				{ id: 'release', name: 'Release', description: 'Ship it' },
				{ id: 'build', name: 'Build' },
			),
			{ id: 'compile', name: 'Compile' },
		)
		expect(isTaskResult(buildTaskResult(context, status, outcome, 0))).toBe(true)
	})
})

describe('wrapSnapshotError', () => {
	it('wraps a foreign rejection in a `STORAGE` error carrying it as cause beside the operation and the id', () => {
		const fault = new Error('disk full')
		const wrapped = wrapSnapshotError(fault, 'set', 'release')
		expect(wrapped).toMatchObject({
			name: 'WorkflowError',
			code: 'STORAGE',
			message: 'Snapshot store set failed for workflow "release"',
		})
		expect(wrapped.context).toStrictEqual({ operation: 'set', id: 'release' })
		expect(wrapped.cause).toBe(fault)
	})

	it('returns a `WorkflowError` instance unchanged', () => {
		const corrupt = new WorkflowError('row is corrupt', { code: 'RESTORE' })
		expect(wrapSnapshotError(corrupt, 'get', 'release')).toBe(corrupt)
	})

	it('wraps a revoked proxy without reading it', () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const wrapped = wrapSnapshotError(proxy, 'get', 'release')
		expect([wrapped.code, Object.is(wrapped.cause, proxy)]).toStrictEqual(['STORAGE', true])
	})
})

// === Generic substrate

describe('wrapQueueError', () => {
	it.each([
		['invalid', 'SCHEDULE'],
		['duplicate', 'SCHEDULE'],
		['stopped', 'SCHEDULE'],
		['aborted', 'SCHEDULE'],
		['destroyed', 'SCHEDULE'],
		['cleared', 'SCHEDULE'],
		['timeout', 'SCHEDULE'],
		['store', 'STORAGE'],
		['cleanup', 'STORAGE'],
	] as const)(
		'wraps a %s queue error as a %s error with the queue error as its cause',
		(code, expected) => {
			const error = new QueueError(`queue ${code}`, { code })
			const wrapped = wrapQueueError(error)
			expect(isWorkflowError(wrapped)).toBe(true)
			expect([wrapped.code, wrapped.message, wrapped.cause, wrapped.context]).toStrictEqual([
				expected,
				`queue ${code}`,
				error,
				{ queue: code },
			])
		},
	)
})

// === Stores

describe('buildEntryId', () => {
	it('pads the sequence to the digit count of the largest safe integer', () => {
		expect([
			ENTRY_SEQUENCE_WIDTH,
			buildEntryId('release', 0),
			buildEntryId('release', 10),
			buildEntryId('release', Number.MAX_SAFE_INTEGER),
		]).toEqual([
			16,
			'release:0000000000000000',
			'release:0000000000000010',
			'release:9007199254740991',
		])
	})

	it('sorts the ids of one run as text in sequence order, which unpadded ids do not', () => {
		const sequences = [100, 9, Number.MAX_SAFE_INTEGER, 10, 0]
		const padded = sequences.map((sequence) => buildEntryId('release', sequence)).toSorted()
		const unpadded = sequences.map((sequence) => `release:${sequence}`).toSorted()
		expect(padded).toEqual(
			[0, 9, 10, 100, Number.MAX_SAFE_INTEGER].map((sequence) => buildEntryId('release', sequence)),
		)
		expect(unpadded).toEqual([
			'release:0',
			'release:10',
			'release:100',
			'release:9',
			'release:9007199254740991',
		])
	})
})

describe('buildEntryQuery', () => {
	it('reads every id of the run from the opening entry when no bound is given', () => {
		expect(buildEntryQuery('release')).toEqual({
			conditions: [
				{
					column: 'id',
					operator: 'from',
					values: ['release:0000000000000000'],
					connector: 'and',
				},
				{
					column: 'id',
					operator: 'to',
					values: ['release:9007199254740991'],
					connector: 'and',
				},
				{ column: 'run', operator: 'equals', values: ['release'], connector: 'and' },
			],
			order: [{ column: 'id', direction: 'ascending' }],
		})
	})

	it('reads only the ids above the `after` bound when one is given', () => {
		expect(buildEntryQuery('release', 4).conditions?.[0]).toEqual({
			column: 'id',
			operator: 'above',
			values: ['release:0000000000000004'],
			connector: 'and',
		})
	})
})

describe('admitJSONValue', () => {
	it('returns an owned, deeply frozen copy of an admitted value', () => {
		const admitted = admitJSONValue(ENTRY_FIXTURE, isWorkflowEntry, 'RESTORE', 'Journal entry')
		const owned = [admitted].flatMap((result) => (result.success ? [result.value] : []))
		expect(owned).toEqual([ENTRY_FIXTURE])
		expect(
			owned.flatMap((value) => [Object.is(value, ENTRY_FIXTURE), Object.isFrozen(value.path)]),
		).toEqual([false, true])
	})

	it('refuses a value the guard rejects with the given code', () => {
		const refused = admitJSONValue(
			{ ...ENTRY_FIXTURE, owner: '' },
			isWorkflowEntry,
			'RESTORE',
			'Journal entry',
		)
		expect(refused).toMatchObject({
			success: false,
			error: { name: 'WorkflowError', code: 'RESTORE', message: 'Journal entry is malformed' },
		})
	})

	it('refuses a value that is not plain JSON data, keeping the read failure as cause', () => {
		const refused = admitJSONValue(
			{ ...ENTRY_FIXTURE, timestamp: Number.NaN },
			isWorkflowEntry,
			'INVARIANT',
			'Journal entry',
		)
		expect(refused).toMatchObject({
			success: false,
			error: {
				name: 'WorkflowError',
				code: 'INVARIANT',
				message: 'Journal entry is not plain JSON data',
				cause: expect.any(Error),
			},
		})
	})
})

describe('requireJSONValue', () => {
	it('returns the owned, deeply frozen copy of an admitted value', () => {
		const owned = requireJSONValue(ENTRY_FIXTURE, isWorkflowEntry, 'RESTORE', 'Journal entry')
		expect(owned).toEqual(ENTRY_FIXTURE)
		expect([Object.is(owned, ENTRY_FIXTURE), Object.isFrozen(owned.path)]).toStrictEqual([
			false,
			true,
		])
	})

	it('throws the refusal of a value the guard rejects, carrying the given code', () => {
		expect(() =>
			requireJSONValue(
				{ ...ENTRY_FIXTURE, owner: '' },
				isWorkflowEntry,
				'RESTORE',
				'Journal entry',
			),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'RESTORE',
				message: 'Journal entry is malformed',
			}),
		)
	})

	it('throws the refusal of a value that is not plain JSON data, keeping the read failure as cause', () => {
		expect(() =>
			requireJSONValue(
				{ ...ENTRY_FIXTURE, timestamp: Number.NaN },
				isWorkflowEntry,
				'INVARIANT',
				'Journal entry',
			),
		).toThrow(
			expect.objectContaining({
				code: 'INVARIANT',
				message: 'Journal entry is not plain JSON data',
				cause: expect.any(Error),
			}),
		)
	})
})

describe('findEntryMismatch', () => {
	it('returns `undefined` for a row whose key columns equal the entry fields', () => {
		expect(
			findEntryMismatch(
				{ id: ENTRY_FIXTURE.id, run: 'release', sequence: 9, entry: {} },
				ENTRY_FIXTURE,
			),
		).toBeUndefined()
	})

	it.each([
		['id', { id: 'release:9', run: 'release', sequence: 9, entry: {} }],
		['run', { id: ENTRY_FIXTURE.id, run: 'release:1', sequence: 9, entry: {} }],
		['sequence', { id: ENTRY_FIXTURE.id, run: 'release', sequence: 10, entry: {} }],
	])('names the %s column when only that column disagrees with the entry', (column, row) => {
		expect(findEntryMismatch(row, ENTRY_FIXTURE)).toBe(column)
	})

	it('names the id column first when every key column disagrees', () => {
		expect(
			findEntryMismatch({ id: 'release:9', run: 'beta', sequence: 1, entry: {} }, ENTRY_FIXTURE),
		).toBe('id')
	})
})

describe('matchesEntryKey', () => {
	it.each([
		['the opening entry id of the run', buildEntryId('release', 0)],
		['an entry id of the run', ENTRY_FIXTURE.id],
		['the largest entry id of the run', buildEntryId('release', Number.MAX_SAFE_INTEGER)],
	])('accepts %s', (_, key) => {
		expect(matchesEntryKey(key, 'release')).toBe(true)
	})

	it.each([
		['an entry id of a run that extends the run id', buildEntryId('release:1', 9)],
		['an entry id of another run', buildEntryId('beta', 9)],
		['an unpadded id', 'release:9'],
		['a padded fractional suffix', 'release:00000000000000.5'],
		['a padded `NaN` suffix', 'release:0000000000000NaN'],
		['a hexadecimal suffix', 'release:0x00000000000009'],
		['a negative suffix', 'release:-000000000000009'],
		['the bare run prefix', 'release:'],
		['the run id alone', 'release'],
		['a numeric key', 9],
	])('rejects %s', (_, key) => {
		expect(matchesEntryKey(key, 'release')).toBe(false)
	})
})

describe('requireArgument', () => {
	it('returns an argument the guard accepts', () => {
		expect([
			requireArgument(
				'release',
				isNonEmptyString,
				'Journal store load',
				'run',
				'a non-empty string',
			),
			requireArgument(
				undefined,
				optionalOf(isSequence),
				'Journal store load',
				'after',
				'a sequence',
			),
		]).toStrictEqual(['release', undefined])
	})

	it('throws the `INVARIANT` error that names the method, the argument, the value, and what to send', () => {
		expect(() =>
			requireArgument(-1, isSequence, 'Journal store load', 'after', 'a non-negative safe integer'),
		).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				message:
					'Journal store load refused the after argument -1; send a non-negative safe integer',
				context: { door: 'Journal store load', argument: 'after' },
			}),
		)
	})
})

describe('buildClaimError', () => {
	it('builds a `CLAIM` error naming the stored id and keeping the refusal as cause', () => {
		const refusal = new Error('duplicate key')
		const claim = buildClaimError(ENTRY_FIXTURE.id, refusal)
		expect(claim).toMatchObject({
			name: 'WorkflowError',
			code: 'CLAIM',
			message: 'Journal entry "release:0000000000000009" is already stored',
			context: { id: ENTRY_FIXTURE.id },
		})
		expect(claim.cause).toBe(refusal)
	})
})

describe('wrapJournalError', () => {
	it('wraps a foreign rejection in a `STORAGE` error carrying it as cause beside the operation and the id', () => {
		const fault = new Error('disk full')
		const wrapped = wrapJournalError(fault, 'load', 'release')
		expect(wrapped).toMatchObject({
			name: 'WorkflowError',
			code: 'STORAGE',
			message: 'Journal store load failed for "release"',
			context: { operation: 'load', id: 'release' },
		})
		expect(wrapped.cause).toBe(fault)
	})

	it('omits the id from a `clear` failure', () => {
		const wrapped = wrapJournalError(new Error('disk full'), 'clear')
		expect([wrapped.message, wrapped.context]).toStrictEqual([
			'Journal store clear failed',
			{ operation: 'clear' },
		])
	})

	it('returns a `WorkflowError` instance unchanged', () => {
		const corrupt = new WorkflowError('row is corrupt', { code: 'RESTORE' })
		expect(wrapJournalError(corrupt, 'load', 'release')).toBe(corrupt)
	})

	it('wraps a revoked proxy without reading it', () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const wrapped = wrapJournalError(proxy, 'save', ENTRY_FIXTURE.id)
		expect([wrapped.code, Object.is(wrapped.cause, proxy)]).toEqual(['STORAGE', true])
	})
})

describe('buildArgumentError', () => {
	it('builds an `INVARIANT` error naming the method, the argument, the value, and what to send', () => {
		expect(
			buildArgumentError('Journal store load', 'after', -1, 'a non-negative safe integer'),
		).toMatchObject({
			name: 'WorkflowError',
			code: 'INVARIANT',
			message: 'Journal store load refused the after argument -1; send a non-negative safe integer',
			context: { door: 'Journal store load', argument: 'after' },
		})
	})
})

describe('buildRowFaultError', () => {
	it('builds a `RESTORE` error naming the read and keeping the database refusal as cause', () => {
		const refusal = new Error('row fails the table contract')
		const fault = buildRowFaultError('Journal', 'release', refusal)
		expect(fault).toMatchObject({
			name: 'WorkflowError',
			code: 'RESTORE',
			message: 'Journal row read for "release" fails the table contract',
			context: { id: 'release' },
		})
		expect(fault.cause).toBe(refusal)
	})
})

describe('buildRowMismatchError', () => {
	it.each([
		[
			'a journal row whose `id` column disagrees',
			['Journal', 'release:9', 'id', ENTRY_FIXTURE.id],
			'Journal row "release:9" disagrees on its id column with "release:0000000000000009"',
		],
		[
			'a journal row whose `run` column disagrees',
			['Journal', ENTRY_FIXTURE.id, 'run', 'release:1'],
			'Journal row "release:0000000000000009" disagrees on its run column with "release:1"',
		],
		[
			'a journal row whose `sequence` column disagrees',
			['Journal', ENTRY_FIXTURE.id, 'sequence', 10],
			'Journal row "release:0000000000000009" disagrees on its sequence column with 10',
		],
		[
			'a snapshot row whose snapshot names another workflow',
			['Snapshot', 'release', 'snapshot', 'hotfix'],
			'Snapshot row "release" disagrees on its snapshot column with "hotfix"',
		],
	] as const)(
		'builds a `RESTORE` error naming the column and its value for %s',
		(_, [subject, key, column, value], message) => {
			const mismatch = buildRowMismatchError(subject, key, column, value)
			expect([mismatch.name, mismatch.code, mismatch.message]).toStrictEqual([
				'WorkflowError',
				'RESTORE',
				message,
			])
			expect(mismatch.context).toStrictEqual({ key, column, value })
		},
	)
})

// === Runner

const RUNNER_DEFINITION = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [
		{
			id: 'build',
			name: 'Build',
			concurrency: 2,
			tasks: [
				{ id: 'compile', name: 'Compile', behavior: 'compile', retries: 1, timeout: 50 },
				{ id: 'lint', name: 'Lint' },
			],
		},
	],
})

describe('wrapPoolError', () => {
	it.for<[PoolCode, string]>([
		['invalid', 'SCHEDULE'],
		['create', 'SCHEDULE'],
		['cleanup', 'SCHEDULE'],
		['destroyed', 'INVARIANT'],
	])('wraps a %s pool error as a %s error with the pool error as its cause', ([code, wrapped]) => {
		const error = new PoolError({ code })
		const result = wrapPoolError(error)
		expect(isWorkflowError(result)).toBe(true)
		expect([result.code, result.message, result.cause, result.context]).toStrictEqual([
			wrapped,
			error.message,
			error,
			{ pool: code },
		])
	})
})

describe('computeRunReadiness', () => {
	it('reads a pending tree whose behaviors resolve as ready, and a destroyed flag first', () => {
		const snapshot = createWorkflow(RUNNER_DEFINITION).snapshot()
		expect([
			computeRunReadiness(snapshot, false, ['compile']),
			computeRunReadiness(snapshot, true, ['compile']),
		]).toStrictEqual(['ready', 'destroyed'])
	})

	it('reads a missing behavior as unresolved and a task-free tree as empty', () => {
		const snapshot = createWorkflow(RUNNER_DEFINITION).snapshot()
		const empty = createWorkflow({ id: 'empty', name: 'Empty', phases: [] }).snapshot()
		expect([
			computeRunReadiness(snapshot, false, ['lint']),
			computeRunReadiness(empty, false, []),
		]).toStrictEqual(['unresolved', 'empty'])
	})

	it('reads a started tree as the `running` readiness and a forced tree as the `terminal` readiness', () => {
		const started = createWorkflow(RUNNER_DEFINITION)
		started.phase('build')?.task('compile')?.start()
		const stopped = createWorkflow(RUNNER_DEFINITION)
		stopped.stop()
		expect([
			computeRunReadiness(started.snapshot(), false, ['compile']),
			computeRunReadiness(stopped.snapshot(), false, ['compile']),
		]).toStrictEqual(['running', 'terminal'])
	})

	it('reads a destroyed flag over a running tree as destroyed', () => {
		const started = createWorkflow(RUNNER_DEFINITION)
		started.phase('build')?.task('compile')?.start()
		expect(computeRunReadiness(started.snapshot(), true, ['compile'])).toBe('destroyed')
	})

	it('reads a pending tree whose terminal task names an absent behavior as ready', () => {
		const snapshot = createWorkflow(RUNNER_DEFINITION).snapshot()
		const phase = requireValue(snapshot.phases[0])
		const skipped: PhaseSnapshot = {
			...phase,
			tasks: phase.tasks.map((task) => ({ ...task, status: 'skipped' })),
		}
		const settled = { ...snapshot, phases: [skipped] }
		expect([
			computeRunReadiness(settled, false, []),
			computeRunReadiness(snapshot, false, []),
		]).toStrictEqual(['ready', 'unresolved'])
	})

	it('reads a recovered running tree on to ready or unresolved, and a recovered terminal tree as terminal', () => {
		const started = createWorkflow(RUNNER_DEFINITION)
		started.phase('build')?.task('compile')?.start()
		const stopped = createWorkflow(RUNNER_DEFINITION)
		stopped.stop()
		expect([
			computeRunReadiness(started.snapshot(), false, ['compile'], true),
			computeRunReadiness(started.snapshot(), false, [], true),
			computeRunReadiness(stopped.snapshot(), false, ['compile'], true),
		]).toStrictEqual(['ready', 'unresolved', 'terminal'])
	})
})

describe('matchesRetryableRefusal', () => {
	it.for<[boolean, string, unknown]>([
		[
			true,
			'a storage refusal whose cause is retryable',
			new WorkflowError('busy', { code: 'STORAGE', cause: { context: { retryable: true } } }),
		],
		[
			false,
			'a storage refusal whose cause is not retryable',
			new WorkflowError('full', { code: 'STORAGE', cause: { context: { retryable: false } } }),
		],
		[
			false,
			'a storage refusal with a plain error cause',
			new WorkflowError('full', { code: 'STORAGE', cause: new Error('disk') }),
		],
		[false, 'a storage refusal without a cause', new WorkflowError('busy', { code: 'STORAGE' })],
		[
			false,
			'a storage refusal whose cause carries the `retryable` flag as a string',
			new WorkflowError('busy', { code: 'STORAGE', cause: { context: { retryable: 'true' } } }),
		],
		[
			false,
			'a claim refusal whose cause is retryable',
			new WorkflowError('claimed', { code: 'CLAIM', cause: { context: { retryable: true } } }),
		],
		[
			false,
			'a foreign value carrying the retryable context',
			{ code: 'STORAGE', cause: { context: { retryable: true } } },
		],
		[
			false,
			'a storage refusal whose cause context throws on read',
			new WorkflowError('busy', {
				code: 'STORAGE',
				cause: Object.defineProperty({}, 'context', {
					get: () => {
						throw new Error('unreadable')
					},
				}),
			}),
		],
	])('answers %s for %s', ([expected, , error]) => {
		expect(matchesRetryableRefusal(error)).toBe(expected)
	})

	it('answers false for a storage refusal whose cause context is a revoked proxy', () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const error = new WorkflowError('busy', { code: 'STORAGE', cause: { context: proxy } })
		expect(matchesRetryableRefusal(error)).toBe(false)
	})
})

describe('inferCheckpoint', () => {
	it.for<{ entry: WorkflowEntryInput; checkpoint: WorkflowCheckpoint }>([
		{ entry: { event: 'execute', path: [] }, checkpoint: 'initial' },
		{ entry: { event: 'restore', path: [] }, checkpoint: 'initial' },
		{ entry: { event: 'start', path: ['build', 'compile'], attempt: 1 }, checkpoint: 'attempt' },
		{ entry: { event: 'fail', path: ['build', 'compile'] }, checkpoint: 'settlement' },
		{
			entry: { event: 'stop', path: ['build', 'compile'], rule: 'taskLifecycle-3' },
			checkpoint: 'settlement',
		},
		{ entry: { event: 'stop', path: ['build', 'compile'] }, checkpoint: 'change' },
		{ entry: { event: 'skip', path: ['build', 'compile'] }, checkpoint: 'change' },
		{ entry: { event: 'add', path: ['build', 'compile'] }, checkpoint: 'change' },
		{ entry: { event: 'skip', path: ['build'] }, checkpoint: 'change' },
		{ entry: { event: 'pause', path: [] }, checkpoint: 'change' },
	])(
		'names the $checkpoint checkpoint for the $entry.event entry at path $entry.path',
		({ entry, checkpoint }) => {
			expect(inferCheckpoint(entry)).toBe(checkpoint)
		},
	)
})

describe('buildReplayError', () => {
	it('builds a `RESTORE` error naming the entry, its event, its path, and the reason', () => {
		const error = buildReplayError(
			{
				id: 'release:0000000000000003',
				run: 'release',
				sequence: 3,
				event: 'fail',
				owner: 'a',
				timestamp: 1,
				path: ['build', 'compile'],
			},
			'it names no task',
		)
		expect([error.code, error.context]).toStrictEqual([
			'RESTORE',
			{ id: 'release:0000000000000003', event: 'fail' },
		])
		expect(error.message).toContain('it names no task')
		expect(error.message).toContain('build/compile')
	})
})

describe('normalizeSnapshot', () => {
	it('derives each phase and the workflow from their children and keeps each override', () => {
		const snapshot = createWorkflow(FOLD_DEFINITION).snapshot()
		const phase = requireValue(snapshot.phases[0])
		const skipped: LifecycleStatus = 'skipped'
		const stale: WorkflowSnapshot = {
			...snapshot,
			paused: true,
			phases: [
				{ ...phase, tasks: phase.tasks.map((task) => ({ ...task, status: skipped })) },
				...snapshot.phases.slice(1),
			],
		}
		const normalized = normalizeSnapshot(stale, LIFECYCLE_FIXTURE)
		const overridden = normalizeSnapshot({ ...stale, override: 'stopped' }, LIFECYCLE_FIXTURE)
		const halted = normalizeSnapshot(
			{
				...stale,
				phases: [
					requireValue(stale.phases[0]),
					{ ...requireValue(stale.phases[1]), override: 'stopped' },
				],
			},
			LIFECYCLE_FIXTURE,
		)
		expect([normalized.phases[0]?.status, normalized.status, normalized.paused]).toStrictEqual([
			'skipped',
			'running',
			true,
		])
		expect([overridden.status, overridden.paused]).toStrictEqual(['stopped', false])
		expect([
			halted.phases.map((entry) => entry.status),
			halted.phases.map((entry) => entry.tasks.map((task) => task.status)),
		]).toStrictEqual([
			['skipped', 'stopped'],
			[['skipped'], ['pending']],
		])
	})
})

describe('foldEntry', () => {
	it('moves a task through a start, restores a stored result verbatim, and stamps the later entry time', () => {
		const opening = createWorkflow(FOLD_DEFINITION, { now: () => 1 }).snapshot()
		const started = foldEntry(opening, FOLD_START, LIFECYCLE_FIXTURE)
		const running = requireValue(started.success ? started.value : undefined)
		const stored = requireValue(
			createWorkflow(FOLD_DEFINITION, { now: () => 9 })
				.phase('build')
				?.task('lint'),
		)
		stored.start()
		stored.complete('linted')
		const completed = foldEntry(
			running,
			{
				...FOLD_START,
				sequence: 2,
				timestamp: 50,
				event: 'complete',
				result: requireValue(stored.result),
			},
			LIFECYCLE_FIXTURE,
		)
		const lint = completed.success ? completed.value.phases[0]?.tasks[0] : undefined
		expect([
			running.phases[0]?.tasks[0]?.activity?.updated,
			running.status,
			running.updated,
			lint?.status,
			lint?.attempts,
			lint?.result,
			completed.success && completed.value.sequence,
			completed.success && completed.value.updated,
		]).toStrictEqual([41, 'running', 41, 'completed', 1, stored.result, 2, 50])
	})

	it('folds a restore claim, a gate, and a forced phase and workflow status', () => {
		const opening = createWorkflow(FOLD_DEFINITION, { now: () => 1 }).snapshot()
		const restored = foldEntry(
			opening,
			{ ...FOLD_START, event: 'restore', path: [] },
			LIFECYCLE_FIXTURE,
		)
		const paused = foldEntry(
			opening,
			{ ...FOLD_START, event: 'pause', path: [] },
			LIFECYCLE_FIXTURE,
		)
		const skipped = foldEntry(
			opening,
			{ ...FOLD_START, event: 'skip', path: ['ship'] },
			LIFECYCLE_FIXTURE,
		)
		const stopped = foldEntry(
			opening,
			{ ...FOLD_START, event: 'stop', path: [] },
			LIFECYCLE_FIXTURE,
		)
		expect([
			restored.success && restored.value.phases,
			paused.success && paused.value.paused,
			skipped.success && skipped.value.phases[1]?.status,
			stopped.success && stopped.value.status,
		]).toStrictEqual([opening.phases, true, 'skipped', 'stopped'])
	})

	it('opens the gate a `pause` entry closed on a later `resume` entry and keeps the later entry time', () => {
		const opening = createWorkflow(FOLD_DEFINITION, { now: () => 1 }).snapshot()
		const paused = foldEntry(
			opening,
			{ ...FOLD_START, event: 'pause', path: [] },
			LIFECYCLE_FIXTURE,
		)
		const resumed = foldEntry(
			requireValue(paused.success ? paused.value : undefined),
			{ ...FOLD_START, sequence: 2, timestamp: 30, event: 'resume', path: [] },
			LIFECYCLE_FIXTURE,
		)
		expect(
			resumed.success ? [resumed.value.paused, resumed.value.sequence, resumed.value.updated] : [],
		).toStrictEqual([false, 2, 41])
	})

	it.for<[string, readonly WorkflowEntry[], WorkflowEntry, string]>([
		[
			'a sequence gap',
			[],
			{ ...FOLD_START, sequence: 2 },
			'it does not carry the expected sequence 1',
		],
		[
			'a refused transition',
			[],
			{ ...FOLD_START, event: 'complete', result: FOLD_RESULT },
			'TASK_TRANSITIONS rule',
		],
		[
			'a settlement without a result',
			[FOLD_START],
			{ ...FOLD_START, sequence: 2, event: 'fail' },
			'it carries no result',
		],
		[
			'an unknown task',
			[],
			{ ...FOLD_START, path: ['build', 'deploy'] },
			'it names no task; name one of "lint"',
		],
		[
			'an unknown phase',
			[],
			{ ...FOLD_START, event: 'skip', path: ['deploy'] },
			'it names no phase; name one of "build", "ship"',
		],
		[
			'a structural edit',
			[],
			{ ...FOLD_START, event: 'remove' },
			'the fold replays only lifecycle events as data',
		],
		['a start on the workflow', [], { ...FOLD_START, path: [] }, 'the workflow is "pending"'],
		[
			'a stop on a stopped workflow',
			[{ ...FOLD_START, event: 'stop', path: [] }],
			{ ...FOLD_START, sequence: 2, event: 'stop', path: [] },
			'the workflow is "stopped"',
		],
		['a start on a phase', [], { ...FOLD_START, path: ['build'] }, 'the phase is "pending"'],
		[
			'a skip on a skipped phase',
			[{ ...FOLD_START, event: 'skip', path: ['ship'] }],
			{ ...FOLD_START, sequence: 2, event: 'skip', path: ['ship'] },
			'the phase is "skipped"',
		],
	])('refuses %s with a `RESTORE` error that names its reason', ([, prior, refused, reason]) => {
		const base = prior.reduce<Result<WorkflowSnapshot, WorkflowError>>(
			(state, entry) => (state.success ? foldEntry(state.value, entry, LIFECYCLE_FIXTURE) : state),
			success(createWorkflow(FOLD_DEFINITION, { now: () => 1 }).snapshot()),
		)
		const folded = foldEntry(
			requireValue(base.success ? base.value : undefined),
			refused,
			LIFECYCLE_FIXTURE,
		)
		expect(folded.success ? undefined : [folded.error.code, folded.error.message]).toStrictEqual([
			'RESTORE',
			expect.stringContaining(reason),
		])
	})
})

describe('foldTaskEntry', () => {
	it('consumes an attempt and opens an activity frame stamped at the entry on a start', () => {
		const lint = requireValue(
			createWorkflow(FOLD_DEFINITION, { now: () => 1 }).snapshot().phases[0]?.tasks[0],
		)
		const folded = foldTaskEntry(lint, FOLD_START, LIFECYCLE_FIXTURE)
		expect(folded.success ? folded.value : undefined).toStrictEqual({
			...lint,
			status: 'running',
			attempts: 1,
			activity: { operations: [], constraints: [], updated: 41 },
		})
	})

	it.for<[string, WorkflowEntry, string]>([
		[
			'a structural edit',
			{ ...FOLD_START, event: 'add' },
			'the fold replays only lifecycle events as data',
		],
		[
			'a refused transition',
			{ ...FOLD_START, event: 'complete', result: FOLD_RESULT },
			'TASK_TRANSITIONS rule',
		],
	])('refuses %s with a `RESTORE` error', ([, entry, reason]) => {
		const folded = foldTaskEntry(
			requireValue(createWorkflow(FOLD_DEFINITION).snapshot().phases[0]?.tasks[0]),
			entry,
			LIFECYCLE_FIXTURE,
		)
		expect(folded.success ? undefined : [folded.error.code, folded.error.message]).toStrictEqual([
			'RESTORE',
			expect.stringContaining(reason),
		])
	})
})

describe('buildReplayFailure', () => {
	it('carries the `RESTORE` error that the `buildReplayError` helper builds for the same entry and reason', () => {
		const refused = buildReplayFailure(FOLD_START, 'it names no task')
		expect([refused.success, refused.error]).toStrictEqual([
			false,
			buildReplayError(FOLD_START, 'it names no task'),
		])
	})
})

describe('matchesSequence', () => {
	it('accepts the entry after the snapshot and refuses a gap or a repeat', () => {
		const opening = createWorkflow(FOLD_DEFINITION).snapshot()
		expect([
			matchesSequence(opening, FOLD_START),
			matchesSequence(opening, { ...FOLD_START, sequence: 2 }),
			matchesSequence(opening, { ...FOLD_START, sequence: 0 }),
		]).toStrictEqual([true, false, false])
	})
})

describe('buildSequenceFailure', () => {
	it('builds the `RESTORE` failure naming the sequence after the snapshot for a gap or a repeat', () => {
		const opening = createWorkflow(FOLD_DEFINITION).snapshot()
		const entry = { ...FOLD_START, sequence: 2 }
		const gap = buildSequenceFailure(opening, entry)
		const repeat = buildSequenceFailure(opening, { ...FOLD_START, sequence: 0 })
		expect([gap.error.message, repeat.error.code]).toStrictEqual([
			expect.stringContaining('it does not carry the expected sequence 1'),
			'RESTORE',
		])
		expect(gap).toStrictEqual(
			buildReplayFailure(entry, 'it does not carry the expected sequence 1'),
		)
	})
})

describe('replaceEntry', () => {
	it('replaces the second phase whose id matches and keeps the first phase as the same entry', () => {
		const phases = createWorkflow(FOLD_DEFINITION).snapshot().phases
		const ship: PhaseSnapshot = { ...requireValue(phases[1]), override: 'skipped' }
		const replaced = replaceEntry(phases, ship)
		expect([replaced.length, replaced[0] === phases[0], replaced[1]]).toStrictEqual([2, true, ship])
		expect(phases[1]?.override).toBeUndefined()
	})

	it('returns an equal copy when no phase carries the id', () => {
		const phases = createWorkflow(FOLD_DEFINITION).snapshot().phases
		const replaced = replaceEntry(phases, { ...requireValue(phases[0]), id: 'deploy' })
		expect([replaced, replaced === phases]).toStrictEqual([phases, false])
	})
})

describe('computeReplayBase', () => {
	it('replays every entry over a snapshot cache', () => {
		const cached = { ...createWorkflow(FOLD_DEFINITION).snapshot(), sequence: 1 }
		expect(computeReplayBase(cached, [FOLD_START])).toStrictEqual([cached, [FOLD_START]])
	})

	it('replays the entries after an opening entry at sequence 0 without a cache', () => {
		const snapshot = createWorkflow(FOLD_DEFINITION, { now: () => 1 }).snapshot()
		const opening: WorkflowEntry = {
			...FOLD_START,
			id: 'release:0',
			sequence: 0,
			event: 'execute',
			path: [],
			snapshot,
		}
		expect(computeReplayBase(undefined, [opening, FOLD_START])).toStrictEqual([
			{ ...snapshot, sequence: 0 },
			[FOLD_START],
		])
	})

	it.for<[string, (opening: WorkflowEntry) => readonly WorkflowEntry[]]>([
		['an empty journal', () => []],
		['a journal that opens with another event', () => [FOLD_START]],
		['an opening entry past sequence 0', (opening) => [{ ...opening, sequence: 1 }]],
		[
			'an opening entry without a snapshot',
			() => [{ ...FOLD_START, sequence: 0, event: 'execute' }],
		],
	])('returns undefined for %s without a cache', ([, journal]) => {
		const opening: WorkflowEntry = {
			...FOLD_START,
			id: 'release:0',
			sequence: 0,
			event: 'execute',
			path: [],
			snapshot: createWorkflow(FOLD_DEFINITION).snapshot(),
		}
		expect(computeReplayBase(undefined, journal(opening))).toBeUndefined()
	})
})

describe('matchesStructural', () => {
	it('accepts the four structural edits and refuses every other journal event', () => {
		const structural: readonly WorkflowEntryEvent[] = ['add', 'remove', 'move', 'update']
		expect([
			structural.every(matchesStructural),
			WORKFLOW_ENTRY_EVENTS.filter((event) => !structural.includes(event)).some(matchesStructural),
		]).toStrictEqual([true, false])
	})
})

describe('computeNodePath', () => {
	it('computes one id for a phase and the phase id then the task id for a task', () => {
		const build = requireValue(createWorkflow(RUNNER_DEFINITION).phase('build'))
		const compile = requireValue(build.task('compile'))
		expect([computeNodePath(build), computeNodePath(compile)]).toStrictEqual([
			['build'],
			['build', 'compile'],
		])
	})
})

describe('collectTasks', () => {
	it('lists the tasks of each phase in phase order and then task order', () => {
		const tree = createWorkflow({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [
						{ id: 'compile', name: 'Compile' },
						{ id: 'lint', name: 'Lint' },
					],
				},
				{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload' }] },
			],
		})
		expect(collectTasks(tree.phases.phases()).map((task) => task.id)).toStrictEqual([
			'compile',
			'lint',
			'upload',
		])
	})

	it('lists no task for an empty list of phases', () => {
		expect(collectTasks([])).toStrictEqual([])
	})
})

describe('buildFault', () => {
	it('builds a frozen fault from the checkpoint and the error message', () => {
		const fault = buildFault('final', new Error('disk full'))
		expect([fault, Object.isFrozen(fault)]).toStrictEqual([
			{ checkpoint: 'final', message: 'disk full' },
			true,
		])
	})

	it.for<[string, WorkflowEntryInput, Record<string, unknown>]>([
		[
			'a task entry',
			{ event: 'start', path: ['build', 'compile'], attempt: 2 },
			{ task: 'compile', attempt: 2 },
		],
		['a phase entry', { event: 'skip', path: ['build'] }, {}],
		['a workflow entry', { event: 'execute', path: [] }, {}],
	])('carries the task and attempt of %s only when the entry names them', ([, entry, named]) => {
		expect(buildFault(inferCheckpoint(entry), 'refused', entry)).toStrictEqual({
			checkpoint: inferCheckpoint(entry),
			message: 'refused',
			...named,
		})
	})
})

describe('buildWorkflowResult', () => {
	it('reads the status and the results of a settled tree at the call', () => {
		const tree = createWorkflow(RUNNER_DEFINITION)
		const compile = requireValue(tree.phase('build')?.task('compile'))
		const lint = requireValue(tree.phase('build')?.task('lint'))
		compile.start()
		compile.complete('built')
		lint.start()
		lint.complete('linted')
		const settled = buildWorkflowResult(tree)
		expect([
			settled.status,
			settled.results.map((result) => [result.task.id, result.status]),
		]).toStrictEqual([
			'completed',
			[
				['compile', 'completed'],
				['lint', 'completed'],
			],
		])
	})

	it('omits the `durable` field and the `fault` field without storage and carries both with storage', () => {
		const tree = createWorkflow(RUNNER_DEFINITION)
		const fault = buildFault('final', new Error('disk full'))
		const plain = buildWorkflowResult(tree)
		const faulted = buildWorkflowResult(tree, false, fault)
		const durable = buildWorkflowResult(tree, true)
		expect([plain, Object.isFrozen(plain)]).toStrictEqual([
			{ workflow: tree, status: 'pending', results: [] },
			true,
		])
		expect([faulted.durable, faulted.fault, durable.durable, 'fault' in durable]).toStrictEqual([
			false,
			fault,
			true,
			false,
		])
	})
})

describe('phaseSnapshotToDefinition', () => {
	it('projects a pending phase to the definition that rebuilds its snapshot, its description included', () => {
		const build = requireValue(RUNNER_DEFINITION.phases[0])
		const phase = requireValue(
			createWorkflow({
				...RUNNER_DEFINITION,
				phases: [{ ...build, description: 'Builds the sources' }],
			}).snapshot().phases[0],
		)
		// An entity snapshot owns frozen copies, so the round trip compares values, not prototypes.
		expect(phaseDefinitionToSnapshot(phaseSnapshotToDefinition(phase), !phase.bail)).toEqual(phase)
		expect(phaseSnapshotToDefinition(phase).description).toBe('Builds the sources')
	})
})

describe('taskSnapshotToDefinition', () => {
	it('projects a pending task to the definition that rebuilds its snapshot, its description included', () => {
		const build = requireValue(RUNNER_DEFINITION.phases[0])
		const task = requireValue(
			createWorkflow({
				...RUNNER_DEFINITION,
				phases: [
					{
						...build,
						tasks: [{ ...requireValue(build.tasks[0]), description: 'Runs the compiler' }],
					},
				],
			}).snapshot().phases[0]?.tasks[0],
		)
		expect(taskDefinitionToSnapshot(taskSnapshotToDefinition(task))).toEqual(task)
		expect(taskSnapshotToDefinition(task)).toStrictEqual({
			id: 'compile',
			name: 'Compile',
			description: 'Runs the compiler',
			behavior: 'compile',
			retries: 1,
			timeout: 50,
		})
	})
})

describe('matchesRunBounds', () => {
	it('accepts in-range bounds and an omitted run timeout', () => {
		const snapshot = createWorkflow(RUNNER_DEFINITION).snapshot()
		expect([
			matchesRunBounds(snapshot, undefined, 100),
			matchesRunBounds(snapshot, 100, 100),
		]).toStrictEqual([true, true])
	})

	it('refuses a run timeout of zero, past the limit, or fractional', () => {
		const snapshot = createWorkflow(RUNNER_DEFINITION).snapshot()
		expect([
			matchesRunBounds(snapshot, 0, 100),
			matchesRunBounds(snapshot, 101, 100),
			matchesRunBounds(snapshot, 1.5, 100),
		]).toStrictEqual([false, false, false])
	})

	it('refuses a task deadline past the limit, a negative retry count, and a zero concurrency', () => {
		const snapshot = createWorkflow(RUNNER_DEFINITION).snapshot()
		const phase = requireValue(snapshot.phases[0])
		const task = requireValue(phase.tasks[0])
		const retried = { ...snapshot, phases: [{ ...phase, tasks: [{ ...task, retries: -1 }] }] }
		const capped = { ...snapshot, phases: [{ ...phase, concurrency: 0 }] }
		expect([
			matchesRunBounds(snapshot, undefined, 49),
			matchesRunBounds(retried, undefined, 100),
			matchesRunBounds(capped, undefined, 100),
		]).toStrictEqual([false, false, false])
	})

	it('skips the bounds of a terminal task', () => {
		const workflow = createWorkflow(RUNNER_DEFINITION)
		workflow.phase('build')?.task('compile')?.skip()
		const snapshot = workflow.snapshot()
		const phase = requireValue(snapshot.phases[0])
		const task = requireValue(phase.tasks[0])
		const settled = { ...snapshot, phases: [{ ...phase, tasks: [{ ...task, timeout: 0 }] }] }
		expect(matchesRunBounds(settled, undefined, 100)).toBe(true)
	})

	it('skips the bounds of a terminal phase', () => {
		const workflow = createWorkflow(RUNNER_DEFINITION)
		workflow.phase('build')?.skip()
		const snapshot = workflow.snapshot()
		const phase = requireValue(snapshot.phases[0])
		const capped = { ...snapshot, phases: [{ ...phase, concurrency: 0 }] }
		expect([phase.status, matchesRunBounds(capped, undefined, 100)]).toStrictEqual([
			'skipped',
			true,
		])
	})
})

describe('matchesRetryable', () => {
	it.for<[number, number | undefined, boolean]>([
		[0, undefined, true],
		[1, undefined, false],
		[2, 2, true],
		[3, 2, false],
	])('reads %s launches under %s retries as retryable %s', ([attempts, retries, expected]) => {
		expect(matchesRetryable(attempts, retries)).toBe(expected)
	})
})

describe('computeSweepEvent', () => {
	it.for<[LifecycleStatus, LifecycleStatus, LifecycleEvent]>([
		['stopped', 'running', 'stop'],
		['running', 'stopped', 'stop'],
		['running', 'running', 'skip'],
		['failed', 'completed', 'skip'],
	])(
		'settles a pending task under a %s workflow and a %s phase by %s',
		([workflow, phase, event]) => {
			expect(computeSweepEvent(workflow, phase)).toBe(event)
		},
	)

	it('matches each answer with a move the task table accepts from the pending status', () => {
		expect(
			[computeSweepEvent('stopped', 'running'), computeSweepEvent('running', 'running')].map(
				(event) => LIFECYCLE_FIXTURE.transition({ from: 'pending', event, retryable: false }),
			),
		).toMatchObject([
			{ accepted: true, to: 'stopped' },
			{ accepted: true, to: 'skipped' },
		])
	})
})

describe('computeTaskPath', () => {
	it('lists the phase id, then the task id', () => {
		const task = requireValue(createWorkflow(RUNNER_DEFINITION).phase('build')?.task('lint'))
		expect(computeTaskPath(task)).toStrictEqual(['build', 'lint'])
	})
})

describe('admitHandlerValue', () => {
	it.for<[string, unknown]>([
		['null', null],
		['a record', { artifact: 'build.tar' }],
		['a list', [1, 'two', false]],
	])('admits %s as the task result', ([, value]) => {
		expect(admitHandlerValue(value, 'compile', 1)).toStrictEqual({ success: true, value })
	})

	it.for<[string, unknown]>([
		['undefined', undefined],
		['a function', () => 'build.tar'],
		['a non-finite number', Number.NaN],
	])(
		'refuses %s with a `MUTATION` code whose message and context name the task and the attempt',
		([, value]) => {
			const admitted = admitHandlerValue(value, 'compile', 2)
			expect(admitted).toMatchObject({
				success: false,
				error: { code: 'MUTATION', context: { task: 'compile', attempt: 2 } },
			})
			expect(Reflect.get(Object(Reflect.get(admitted, 'error')), 'message')).toMatch(
				/^Handler of task "compile" returned .+ on attempt 2, which is not plain JSON data; return a JSON value/u,
			)
		},
	)
})

describe('rejectFailure', () => {
	it('returns the promise a successful call produced', async () => {
		const produced = Promise.resolve(7)
		const result = rejectFailure(attempt(() => produced))
		expect(result).toBe(produced)
		await expect(result).resolves.toBe(7)
	})

	it('rejects with the exact error a failed call threw', async () => {
		const thrown = new Error('enqueue refused')
		await expect(
			rejectFailure(
				attempt((): Promise<number> => {
					throw thrown
				}),
			),
		).rejects.toBe(thrown)
	})
})

describe('buildWorkflowOptionFields', () => {
	it('resolves the five tree fields and omits the absent ones', () => {
		const hooks = { stop: Math.abs }
		expect(
			resolveOptionFields(
				{ on: hooks, bail: true, silence: 30 },
				buildWorkflowOptionFields(silenceContract.is),
			),
		).toStrictEqual({ on: hooks, bail: true, silence: 30 })
	})

	it.for<[string, Readonly<Record<string, unknown>>]>([
		['a non-boolean bail', { bail: 'yes' }],
		['a non-function error handler', { error: 'log' }],
		['a non-record phases bag', { phases: ['build'] }],
		['a silence window the guard refuses', { silence: 0 }],
		['a non-object hooks bag', { on: 'stop' }],
	])('refuses %s', ([, bag]) => {
		expect(() => resolveOptionFields(bag, buildWorkflowOptionFields(silenceContract.is))).toThrow(
			expect.objectContaining({ name: 'ContractError' }),
		)
	})
})
