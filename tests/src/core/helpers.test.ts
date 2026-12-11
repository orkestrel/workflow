import type { Expression } from '@orkestrel/reason'
import type { PhaseSnapshot, TaskResult } from '@src/core'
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
	insertEntry,
	isWorkflowError,
	isWorkflowSnapshot,
	matchesContext,
	matchesKeys,
	moveEntry,
	phaseContract,
	phaseDefinitionToSnapshot,
	ruleToAdmission,
	ruleToDerivation,
	ruleToSettlement,
	ruleToTransition,
	scanDuplicateIds,
	scanSnapshotContext,
	taskDefinitionToSnapshot,
	taskUpdateContract,
	workflowContract,
} from '@src/core'
import { generateAttempts, wrapQueueError } from '@src/core'
import {
	buildTaskResult,
	collectPhasePresence,
	collectWorkflowPresence,
	computeBoundary,
	isTaskResult,
	matchesFrontier,
	matchesTerminal,
	normalizeTaskFailure,
} from '@src/core'
import { FAULT_TEXT_LIMIT } from '@orkestrel/contract'
import { QueueError } from '@orkestrel/queue'
import { createAtom, createCompound, createRule } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

const DEFINITION_TASK = {
	id: 'compile',
	name: 'Compile',
	behavior: 'tsc',
	retries: 2,
	timeout: 5000,
}
const DEFINITION_PHASE = { id: 'build', name: 'Build', tasks: [DEFINITION_TASK], concurrency: 2 }
const DEFINITION = { id: 'release', name: 'Release', phases: [DEFINITION_PHASE] }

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
		expect(describeWorkflowFaults('Workflow definition', workflowContract.schema, [], [])).toBe(
			'Workflow definition refused: it could not be read; send plain JSON data',
		)
	})

	it('lists the repeated ids before the faults under one heading', () => {
		const text = describeWorkflowFaults(
			'Workflow definition',
			workflowContract.schema,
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

	it('stays within the `FAULT_TEXT_LIMIT` constant for many faults and repeated ids', () => {
		const faults = Array.from({ length: 300 }, (_, index) => ({
			reason: 'extra' as const,
			path: [`unexpected${index}`],
		}))
		const duplicates = Array.from({ length: 300 }, (_, index) => ['phases', String(index), 'id'])
		const text = describeWorkflowFaults(
			'Workflow definition',
			workflowContract.schema,
			faults,
			duplicates,
		)
		expect(text.length).toBeLessThanOrEqual(FAULT_TEXT_LIMIT)
		expect(text).toContain('unexpected0')
	})
})

describe('admitDefinition', () => {
	it('returns an owned copy of an admitted definition', () => {
		const admitted = admitDefinition(
			workflowContract,
			DEFINITION,
			'SCHEDULE',
			'Workflow definition',
		)
		expect(admitted).toEqual({ success: true, value: DEFINITION })
		expect(admitted.success && admitted.value !== DEFINITION).toBe(true)
		expect(admitted.success && admitted.value.phases !== DEFINITION.phases).toBe(true)
	})

	it('refuses with every contract fault and every repeated id listed in the context', () => {
		const refused = admitDefinition(
			workflowContract,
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
			phaseContract,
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
		const refused = admitDefinition(workflowContract, 'release', 'SCHEDULE', 'Workflow definition')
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
		const refused = admitDefinition(workflowContract, throwing, 'SCHEDULE', 'Workflow definition')
		expect(!refused.success && refused.error.cause).toMatchObject({ code: 'structure' })
	})

	it.for([1, 2, 3, 4, 5])(
		'admits no repeated phase id when the phases repeat for the first %i reads only',
		(limit) => {
			const reads = { count: 0 }
			const changing = Object.defineProperty({ id: 'release', name: 'Release' }, 'phases', {
				enumerable: true,
				get: () => {
					reads.count += 1
					return reads.count <= limit ? [DEFINITION_PHASE, DEFINITION_PHASE] : [DEFINITION_PHASE]
				},
			})
			const admitted = admitDefinition(
				workflowContract,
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
		['a numeric string, with no repair', { name: 3 }, 'name'],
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
	it('copies the identity fields of a node and omits an absent description', () => {
		const context = buildWorkflowContext({ id: 'release', name: 'Release' })
		expect(context).toStrictEqual({ id: 'release', name: 'Release' })
		expect(Object.isFrozen(context)).toBe(true)
		expect(
			buildWorkflowContext({ id: 'release', name: 'Release', description: 'Ships' }),
		).toStrictEqual({
			id: 'release',
			name: 'Release',
			description: 'Ships',
		})
	})
})

describe('buildPhaseContext', () => {
	it('carries the workflow lineage', () => {
		expect(
			buildPhaseContext({ id: 'release', name: 'Release' }, { id: 'build', name: 'Build' }),
		).toStrictEqual({
			id: 'build',
			name: 'Build',
			workflow: { id: 'release', name: 'Release' },
		})
	})
})

describe('buildTaskContext', () => {
	it('carries the phase and the workflow lineage', () => {
		const phase = buildPhaseContext(
			{ id: 'release', name: 'Release' },
			{ id: 'build', name: 'Build' },
		)
		expect(buildTaskContext(phase, { id: 'compile', name: 'Compile' })).toStrictEqual({
			id: 'compile',
			name: 'Compile',
			phase: { id: 'build', name: 'Build', workflow: { id: 'release', name: 'Release' } },
		})
	})
})

describe('matchesContext', () => {
	it('compares the id, the name, and the description', () => {
		const context = { id: 'build', name: 'Build' }
		expect([
			matchesContext(context, { id: 'build', name: 'Build' }),
			matchesContext(context, { id: 'build', name: 'Build', description: 'Builds' }),
			matchesContext(context, { id: 'build', name: 'Build all' }),
			matchesContext(context, { id: 'test', name: 'Build' }),
		]).toStrictEqual([true, false, false, false])
	})
})

describe('matchesKeys', () => {
	it('accepts a record whose own keys all appear in the list', () => {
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

	it('applies the effective `bail` to each phase that declares none', () => {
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
	it('inherits the workflow `bail` and omits an absent `concurrency`', () => {
		expect(phaseDefinitionToSnapshot({ id: 'test', name: 'Test', tasks: [] }, true)).toStrictEqual({
			id: 'test',
			name: 'Test',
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
})

describe('insertEntry', () => {
	it('returns a copy with the entry inserted and leaves the input unchanged', () => {
		const entries = ['build', 'test']
		expect(insertEntry(entries, 1, 'lint')).toStrictEqual(['build', 'lint', 'test'])
		expect(insertEntry(entries, 2, 'ship')).toStrictEqual(['build', 'test', 'ship'])
		expect(entries).toStrictEqual(['build', 'test'])
	})
})

describe('moveEntry', () => {
	it('returns a copy with the entry moved and leaves the input unchanged', () => {
		const entries = ['build', 'test', 'ship']
		expect(moveEntry(entries, 0, 2)).toStrictEqual(['test', 'ship', 'build'])
		expect(moveEntry(entries, 2, 0)).toStrictEqual(['ship', 'build', 'test'])
		expect(moveEntry(entries, 3, 0)).toStrictEqual(['build', 'test', 'ship'])
		expect(moveEntry(entries, 1.5, 0)).toStrictEqual(['build', 'test', 'ship'])
		expect(moveEntry(entries, -1, 0)).toStrictEqual(['build', 'test', 'ship'])
		expect(entries).toStrictEqual(['build', 'test', 'ship'])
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

describe('collectPhasePresence', () => {
	it('sets each flag a task holds and none for an empty phase', () => {
		expect(collectPhasePresence([])).toStrictEqual({
			level: 'phase',
			started: false,
			open: false,
			failed: false,
			stopped: false,
			completed: false,
		})
		expect(collectPhasePresence(['completed', 'pending', 'failed'])).toStrictEqual({
			level: 'phase',
			started: true,
			open: true,
			failed: true,
			stopped: false,
			completed: true,
		})
		expect(collectPhasePresence(['stopped', 'skipped'])).toStrictEqual({
			level: 'phase',
			started: true,
			open: false,
			failed: false,
			stopped: true,
			completed: false,
		})
	})

	it('reads presence and never a count', () => {
		expect(collectPhasePresence(['running', 'running', 'completed'])).toStrictEqual(
			collectPhasePresence(['completed', 'running']),
		)
	})
})

describe('collectWorkflowPresence', () => {
	it('reads a failed phase as halted under `bail` true and as completed under `bail` false', () => {
		expect(collectWorkflowPresence([{ status: 'failed', bail: true }])).toStrictEqual({
			level: 'workflow',
			halted: true,
			started: true,
			open: false,
			stopped: false,
			completed: false,
		})
		expect(
			collectWorkflowPresence([
				{ status: 'failed', bail: false },
				{ status: 'pending', bail: true },
			]),
		).toStrictEqual({
			level: 'workflow',
			halted: false,
			started: true,
			open: true,
			stopped: false,
			completed: true,
		})
	})

	it('sets the `stopped`, `running`, and `completed` flags from the status alone', () => {
		expect(
			collectWorkflowPresence([
				{ status: 'stopped', bail: false },
				{ status: 'running', bail: true },
				{ status: 'completed', bail: true },
			]),
		).toStrictEqual({
			level: 'workflow',
			halted: false,
			started: true,
			open: true,
			stopped: true,
			completed: true,
		})
		expect(collectWorkflowPresence([]).started).toBe(false)
	})
})

describe('computeBoundary', () => {
	it.each([
		[[], 0],
		[['pending', 'pending'], 0],
		[['completed', 'running', 'pending'], 2],
		[['completed', 'pending', 'running', 'pending'], 3],
		[['completed', 'skipped'], 2],
	] as const)('places the pending suffix of %j at %s', (statuses, boundary) => {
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
	const COMPLETED: PhaseSnapshot = { ...PENDING, id: 'completed', status: 'completed' }
	const RUNNING: PhaseSnapshot = { ...PENDING, id: 'running', status: 'running' }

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

	it('blocks after a failed phase only under `bail` true', () => {
		const failed: PhaseSnapshot = { ...PENDING, status: 'failed' }
		expect(matchesFrontier([failed, RUNNING])).toBe(true)
		expect(matchesFrontier([{ ...failed, bail: true }, RUNNING])).toBe(false)
	})

	it('refuses a second running phase', () => {
		expect(matchesFrontier([RUNNING, { ...RUNNING, id: 'second', tasks: [] }])).toBe(false)
		expect(matchesFrontier([{ ...RUNNING, id: 'first', tasks: [] }, RUNNING])).toBe(false)
	})
})

describe('normalizeTaskFailure', () => {
	it('keeps a catalog origin and a non-empty message', () => {
		expect(normalizeTaskFailure({ origin: 'timeout', message: 'Deadline passed' })).toStrictEqual({
			origin: 'timeout',
			message: 'Deadline passed',
		})
	})

	it('replaces an unknown origin and an empty message', () => {
		const normalized: unknown = Reflect.apply(normalizeTaskFailure, undefined, [
			{ origin: 'crash', message: '' },
		])
		expect(normalized).toStrictEqual({ origin: 'handler', message: 'unknown failure' })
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
})

// === Generic substrate

describe('wrapQueueError', () => {
	it.each([
		'invalid',
		'duplicate',
		'stopped',
		'aborted',
		'destroyed',
		'cleared',
		'timeout',
		'store',
		'cleanup',
	] as const)(
		'wraps a %s queue error as a `SCHEDULE` error with the queue error as its cause',
		(code) => {
			const error = new QueueError(`queue ${code}`, { code })
			const wrapped = wrapQueueError(error)
			expect(isWorkflowError(wrapped)).toBe(true)
			expect([wrapped.code, wrapped.message, wrapped.cause, wrapped.context]).toStrictEqual([
				'SCHEDULE',
				`queue ${code}`,
				error,
				{ queue: code },
			])
		},
	)
})

describe('generateAttempts', () => {
	it('yields 1, 2, and 3 on successive reads', () => {
		const attempts = generateAttempts()
		expect([attempts.next(), attempts.next(), attempts.next()]).toStrictEqual([
			{ value: 1, done: false },
			{ value: 2, done: false },
			{ value: 3, done: false },
		])
	})

	it('keeps two iterators independent', () => {
		const first = generateAttempts()
		const second = generateAttempts()
		first.next()
		first.next()
		expect([second.next().value, first.next().value, second.next().value]).toEqual([1, 3, 2])
	})
})
