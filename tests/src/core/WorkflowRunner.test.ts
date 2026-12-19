import type {
	TaskControllerInterface,
	TaskResult,
	WorkflowDefinition,
	WorkflowEntry,
	WorkflowError,
	WorkflowInterface,
	WorkflowRegistry,
	WorkflowResult,
	WorkflowSnapshot,
	WorkflowStorage,
} from '@src/core'
import type { Result } from '@orkestrel/contract'
import { createAbort } from '@orkestrel/abort'
import { createTokenBudget } from '@orkestrel/budget'
import { pickDefined, settle, success } from '@orkestrel/contract'
import { isPoolError } from '@orkestrel/pool'
import {
	createRecorder,
	requireValue,
	waitForAbort,
	waitForCondition,
	waitForDelay,
	waitForEvent,
} from '@orkestrel/test'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import {
	buildEntryId,
	computePhasePresence,
	computeWorkflowPresence,
	createFlowPacer,
	createInMemoryWorkflowStorage,
	createWorkflow,
	createWorkflowRunner,
	definitionToSnapshot,
	foldEntry,
	inferCheckpoint,
	isWorkflowError,
	Workflow,
	WorkflowRunner,
} from '@src/core'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
	BUSY_ERROR,
	FULL_DISK_ERROR,
	LIFECYCLE_FIXTURE,
	ScriptedJournalStore,
	TestClock,
} from '../../setup.js'

const RELEASE_DEFINITION: WorkflowDefinition = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'compile', name: 'Compile', behavior: 'fail' },
				{ id: 'lint', name: 'Lint', behavior: 'slow' },
			],
		},
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload', behavior: 'pass' }] },
	],
})

const SINGLE = Object.freeze({
	id: 'single',
	name: 'Single',
	phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
})
const MISSPELLED = Object.freeze({ ...SINGLE, phase: [] })

const DURABLE_DEFINITION: WorkflowDefinition = Object.freeze({
	id: 'durable',
	name: 'Durable',
	phases: [
		{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] },
		{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'pass' }] },
	],
})

const RECOVER_DEFINITION: WorkflowDefinition = Object.freeze({
	id: 'recover',
	name: 'Recover',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'done', name: 'Done', behavior: 'pass' },
				{ id: 'once', name: 'Once', behavior: 'hang' },
				{ id: 'twice', name: 'Twice', behavior: 'hang', retries: 1 },
			],
		},
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload', behavior: 'pass' }] },
	],
})

// The phase handoff a runner that skips the settlement gate needs to start the next task fits in this window on a loaded host.
const HANDOFF_WINDOW_MS = 100

const PLANTED_OPENING: WorkflowEntry = Object.freeze({
	id: buildEntryId('planted', 0),
	run: 'planted',
	sequence: 0,
	event: 'execute',
	owner: 'runner-a',
	timestamp: 1,
	path: [],
	snapshot: definitionToSnapshot(
		{
			id: 'planted',
			name: 'Planted',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		},
		1,
	),
})
const PLANTED_RESULT: TaskResult = Object.freeze({
	task: {
		id: 'a',
		name: 'A',
		phase: { id: 'one', name: 'One', workflow: { id: 'planted', name: 'Planted' } },
	},
	phase: { id: 'one', name: 'One', workflow: { id: 'planted', name: 'Planted' } },
	workflow: { id: 'planted', name: 'Planted' },
	status: 'completed',
	result: success('passed'),
	timestamp: 2,
})
// The table refuses a `complete` event on a task that never started.
const PLANTED_COMPLETE: WorkflowEntry = Object.freeze({
	id: buildEntryId('planted', 1),
	run: 'planted',
	sequence: 1,
	event: 'complete',
	owner: 'runner-a',
	timestamp: 2,
	path: ['one', 'a'],
	result: PLANTED_RESULT,
})

const PLANTED_START: WorkflowEntry = Object.freeze({
	id: buildEntryId('planted', 1),
	run: 'planted',
	sequence: 1,
	event: 'start',
	owner: 'runner-a',
	timestamp: 2,
	path: ['one', 'a'],
	attempt: 1,
})
const PLANTED_FINAL: WorkflowEntry = Object.freeze({
	...PLANTED_COMPLETE,
	id: buildEntryId('planted', 2),
	sequence: 2,
})

const BAILING: WorkflowDefinition = Object.freeze({
	id: 'bailing',
	name: 'Bailing',
	bail: true,
	phases: [
		{
			id: 'one',
			name: 'One',
			concurrency: 1,
			tasks: [
				{ id: 'a', name: 'A', behavior: 'fail' },
				{ id: 'b', name: 'B', behavior: 'pass' },
			],
		},
	],
})

const QUEUED: WorkflowDefinition = Object.freeze({
	id: 'queued',
	name: 'Queued',
	phases: [
		{
			id: 'one',
			name: 'One',
			concurrency: 1,
			tasks: [
				{ id: 'a', name: 'A', behavior: 'hang' },
				{ id: 'b', name: 'B', behavior: 'pass' },
			],
		},
	],
})

const BLOCKED: WorkflowDefinition = Object.freeze({
	id: 'blocked',
	name: 'Blocked',
	phases: [
		{ id: 'zero', name: 'Zero', tasks: [{ id: 'z', name: 'Z', behavior: 'hold' }] },
		{
			id: 'one',
			name: 'One',
			concurrency: 1,
			tasks: [
				{ id: 'a', name: 'A', behavior: 'hang' },
				{ id: 'b', name: 'B', behavior: 'pass' },
			],
		},
	],
})

const SWEPT_OPENING: WorkflowEntry = Object.freeze({
	id: buildEntryId('swept', 0),
	run: 'swept',
	sequence: 0,
	event: 'execute',
	owner: 'runner-a',
	timestamp: 1,
	path: [],
	snapshot: definitionToSnapshot(
		{
			id: 'swept',
			name: 'Swept',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] },
				{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'pass' }] },
			],
		},
		1,
	),
})
const SWEPT_START: WorkflowEntry = Object.freeze({
	id: buildEntryId('swept', 1),
	run: 'swept',
	sequence: 1,
	event: 'start',
	owner: 'runner-a',
	timestamp: 2,
	path: ['one', 'a'],
	attempt: 1,
})

const FORCED_STATUSES: ReadonlyArray<
	readonly [string, (tree: WorkflowInterface) => void, ReadonlyArray<string | readonly string[]>]
> = Object.freeze([
	[
		'workflow skip',
		(tree) => tree.skip(),
		['execute', ['start', 'one/a'], ['skip', ''], ['stop', 'one/a']],
	],
	[
		'workflow stop',
		(tree) => tree.stop(),
		['execute', ['start', 'one/a'], ['stop', ''], ['stop', 'one/a']],
	],
	[
		'phase skip',
		(tree) => tree.phase('one')?.skip(),
		['execute', ['start', 'one/a'], ['skip', 'one'], ['stop', 'one/a']],
	],
	[
		'phase stop',
		(tree) => tree.phase('one')?.stop(),
		['execute', ['start', 'one/a'], ['stop', 'one'], ['stop', 'one/a']],
	],
	[
		'task skip',
		(tree) => tree.phase('one')?.task('a')?.skip(),
		['execute', ['start', 'one/a'], ['skip', 'one/a']],
	],
	[
		'task stop',
		(tree) => tree.phase('one')?.task('a')?.stop(),
		['execute', ['start', 'one/a'], ['stop', 'one/a']],
	],
])

const REFUSED_RECOVERIES: ReadonlyArray<
	readonly [
		string,
		readonly WorkflowEntry[],
		string,
		WorkflowRegistry,
		(runner: { destroy(): Promise<void> }) => Promise<void>,
	]
> = Object.freeze([
	[
		'a journal entry the table refuses',
		[PLANTED_OPENING, PLANTED_COMPLETE],
		'TASK_TRANSITIONS rule',
		{ pass: () => 'passed' },
		() => Promise.resolve(),
	],
	[
		'a structural entry that names no phase',
		[
			PLANTED_OPENING,
			{
				id: buildEntryId('planted', 1),
				run: 'planted',
				sequence: 1,
				event: 'add',
				owner: 'runner-a',
				timestamp: 2,
				path: ['deploy', 'notify'],
				definition: { id: 'notify', name: 'Notify' },
				index: 0,
			},
		],
		'it names no phase; name one of "one"',
		{ pass: () => 'passed' },
		() => Promise.resolve(),
	],
	[
		'a journal with a sequence gap',
		[
			PLANTED_OPENING,
			PLANTED_START,
			{ ...PLANTED_COMPLETE, id: buildEntryId('planted', 3), sequence: 3 },
		],
		'it does not carry the expected sequence 2',
		{ pass: () => 'passed' },
		() => Promise.resolve(),
	],
	[
		'a behavior no registry names',
		[PLANTED_OPENING],
		'names no registered behavior; register the behavior beside "build" in the options.functions registry before calling restore',
		{ build: () => 'built' },
		() => Promise.resolve(),
	],
	[
		'a runner whose destroy method was called',
		[PLANTED_OPENING],
		'call the restore method on a runner whose destroy method was not called',
		{ pass: () => 'passed' },
		(runner: { destroy(): Promise<void> }) => runner.destroy(),
	],
])

const SCHEDULE_REFUSALS: ReadonlyArray<
	readonly [string, WorkflowDefinition, number | undefined, string | undefined]
> = Object.freeze([
	['a refused definition', MISSPELLED, undefined, undefined],
	['a tree with no task', { id: 'empty', name: 'Empty', phases: [] }, undefined, 'runAdmission-5'],
	['a zero run timeout', SINGLE, 0, 'runAdmission-6'],
	['a run timeout past the maximum', SINGLE, MAX_TIMEOUT_MS + 1, 'runAdmission-6'],
	['a fractional run timeout', SINGLE, 1.5, 'runAdmission-6'],
])

describe('WorkflowRunner', () => {
	it('settles a graceful run with the status the lifecycle derives from its own tree', async () => {
		const compiled = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				fail: () => {
					compiled.abort()
					throw new Error('compile broke')
				},
				slow: async () => {
					await waitForAbort(compiled.signal)
					return 'linted'
				},
				pass: () => 'uploaded',
			},
		})
		const result = await runner.execute(RELEASE_DEFINITION, { bail: false })
		const phases = result.workflow.phases.phases()
		const derived = LIFECYCLE_FIXTURE.derive(
			computeWorkflowPresence(phases.map((phase) => ({ status: phase.status, bail: phase.bail }))),
		)
		expect(result.status).toBe(derived.status)
		expect(result.status).toBe('completed')
		expect(phases.map((phase) => phase.status)).toStrictEqual(
			phases.map(
				(phase) =>
					LIFECYCLE_FIXTURE.derive(
						computePhasePresence(phase.tasks.tasks().map((task) => task.status)),
					).status,
			),
		)
		expect(result.results).toStrictEqual(result.workflow.results())
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['compile', 'failed'],
			['lint', 'completed'],
			['upload', 'completed'],
		])
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'handler', message: 'compile broke' },
		})
		await runner.destroy()
	})

	it.for([2, 8])(
		'derives each phase once at construction and once per task transition in a run of %s phases',
		async (count) => {
			const derives = createRecorder<readonly [level: string]>()
			const runner = createWorkflowRunner({
				lifecycle: {
					definitions: LIFECYCLE_FIXTURE.definitions,
					transition: (subject) => LIFECYCLE_FIXTURE.transition(subject),
					derive: (presence) => {
						derives.handler(presence.level)
						return LIFECYCLE_FIXTURE.derive(presence)
					},
					admit: (subject) => LIFECYCLE_FIXTURE.admit(subject),
					settle: (subject) => LIFECYCLE_FIXTURE.settle(subject),
				},
				functions: { pass: () => 'done' },
			})
			const result = await runner.execute({
				id: 'tall',
				name: 'Tall',
				phases: Array.from({ length: count }, (_, index) => ({
					id: `p${index}`,
					name: `P${index}`,
					tasks: ['first', 'second'].map((id) => ({
						id: `${id}${index}`,
						name: `${id} ${index}`,
						behavior: 'pass',
					})),
				})),
			})
			await runner.destroy()
			expect(result.status).toBe('completed')
			expect(result.results).toHaveLength(2 * count)
			expect(derives.calls.filter(([level]) => level === 'phase')).toHaveLength(5 * count)
		},
	)

	it('settles a bailing run failed, stops the sibling, and skips the later phase', async () => {
		const runner = createWorkflowRunner({
			functions: {
				fail: () => {
					throw new Error('compile broke')
				},
				slow: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
				pass: () => 'uploaded',
			},
		})
		const result = await runner.execute(RELEASE_DEFINITION, { bail: true })
		const phases = result.workflow.phases.phases()
		expect(result.status).toBe(
			LIFECYCLE_FIXTURE.derive(
				computeWorkflowPresence(
					phases.map((phase) => ({ status: phase.status, bail: phase.bail })),
				),
			).status,
		)
		expect(result.status).toBe('failed')
		expect(
			phases.flatMap((phase) => phase.tasks.tasks().map((task) => [task.id, task.status])),
		).toStrictEqual([
			['compile', 'failed'],
			['lint', 'stopped'],
			['upload', 'skipped'],
		])
		await runner.destroy()
	})

	it.for<[string, boolean, boolean, string, number | undefined, readonly string[], string]>([
		[
			'a bailing phase under a workflow that does not bail',
			false,
			true,
			'hang',
			undefined,
			['failed', 'stopped', 'skipped'],
			'failed',
		],
		[
			'a phase that does not bail under a bailing workflow',
			true,
			false,
			'pass',
			1,
			['failed', 'completed', 'completed'],
			'completed',
		],
	])(
		'applies the phase `bail` field over the workflow `bail` field for %s',
		async ([, workflowBail, phaseBail, sibling, concurrency, statuses, status]) => {
			const runner = createWorkflowRunner({
				functions: {
					fail: () => {
						throw new Error('compile broke')
					},
					hang: async (controller) => {
						await waitForAbort(controller.signal)
						throw controller.signal.reason
					},
					pass: () => 'done',
				},
			})
			const result = await runner.execute({
				id: 'policy',
				name: 'Policy',
				bail: workflowBail,
				phases: [
					{
						id: 'build',
						name: 'Build',
						bail: phaseBail,
						...pickDefined({ concurrency }),
						tasks: [
							{ id: 'compile', name: 'Compile', behavior: 'fail' },
							{ id: 'lint', name: 'Lint', behavior: sibling },
						],
					},
					{ id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload', behavior: 'pass' }] },
				],
			})
			expect(
				result.workflow.phases
					.phases()
					.flatMap((phase) => phase.tasks.tasks().map((task) => task.status)),
			).toStrictEqual(statuses)
			expect(result.status).toBe(status)
			await runner.destroy()
		},
	)

	it('reads attempts 1, 2, and 3 under one task id when a handler fails twice', async () => {
		const attempts = createRecorder<readonly [string, number]>()
		const runner = createWorkflowRunner({
			functions: {
				flaky: (controller) => {
					attempts.handler(controller.task.id, controller.attempt)
					if (controller.attempt < 3) throw new Error(`attempt ${controller.attempt} failed`)
					return controller.attempt
				},
			},
		})
		const result = await runner.execute({
			id: 'retry',
			name: 'Retry',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'fetch', name: 'Fetch', behavior: 'flaky', retries: 2 }],
				},
			],
		})
		const task = requireValue(result.workflow.phase('one')?.task('fetch'))
		expect(attempts.calls).toStrictEqual([
			['fetch', 1],
			['fetch', 2],
			['fetch', 3],
		])
		expect(task.attempts).toBe(3)
		expect(task.status).toBe('completed')
		expect(result.results[0]?.result).toStrictEqual({ success: true, value: 3 })
		await runner.destroy()
	})

	it('fails an attempt whose handler returns a non-JSON value with the `handler` origin and retries it', async () => {
		const runner = createWorkflowRunner({
			functions: {
				opaque: (controller) => Reflect.get(Object([undefined, Math.max]), controller.attempt - 1),
			},
		})
		const result = await runner.execute({
			id: 'opaque',
			name: 'Opaque',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'a', name: 'A', behavior: 'opaque', retries: 1 }],
				},
			],
		})
		const task = requireValue(result.workflow.phase('one')?.task('a'))
		expect([task.status, task.attempts]).toStrictEqual(['failed', 2])
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'handler', message: expect.stringMatching(/not plain JSON data/u) },
		})
		await runner.destroy()
	})

	it('fails a task with the `timeout` origin after its final attempt expires', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		const result = await runner.execute({
			id: 'deadline',
			name: 'Deadline',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'wait', name: 'Wait', behavior: 'hang', timeout: 5, retries: 1 }],
				},
			],
		})
		expect(result.status).toBe('completed')
		expect(requireValue(result.workflow.phase('one')?.task('wait')).attempts).toBe(2)
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'timeout' },
		})
		await runner.destroy()
	})

	it('fails a bailing run with the `timeout` origin and skips the later phase when an attempt expires', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				pass: () => 'done',
			},
		})
		const result = await runner.execute({
			id: 'expired',
			name: 'Expired',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'a', name: 'A', behavior: 'hang', timeout: 5 }],
				},
				{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'pass' }] },
			],
		})
		expect(result.status).toBe('failed')
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'timeout' },
		})
		expect(requireValue(result.workflow.phase('two')?.task('b')).status).toBe('skipped')
		await runner.destroy()
	})

	it('returns every lease it acquires after an abort, a bail, a handler error, and a timeout', async () => {
		const acquires = createRecorder<readonly []>()
		const releases = createRecorder<readonly []>()
		const resources = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => 'connection',
				on: { acquire: acquires.handler, release: releases.handler },
				max: 2,
			},
			functions: {
				hang: async (controller) => {
					resources.handler(controller.resource)
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				fail: (controller) => {
					resources.handler(controller.resource)
					throw new Error('broken')
				},
			},
		})
		const caller = createAbort()
		const aborted = runner.execute(
			{
				id: 'aborted',
				name: 'Aborted',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			},
			{ signal: caller.signal },
		)
		await waitForCondition('the hanging attempt leased', () => resources.count === 1)
		caller.abort('caller stop')
		expect((await aborted).status).toBe('stopped')
		await waitForCondition(
			'the aborted attempt returned its lease',
			() => releases.count === acquires.count,
		)
		const bailed = await runner.execute({
			id: 'bailed',
			name: 'Bailed',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [
						{ id: 'a', name: 'A', behavior: 'hang' },
						{ id: 'b', name: 'B', behavior: 'fail' },
					],
				},
			],
		})
		expect(bailed.status).toBe('failed')
		await waitForCondition(
			'the bailed attempts returned their leases',
			() => releases.count === acquires.count,
		)
		const errored = await runner.execute({
			id: 'errored',
			name: 'Errored',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'fail' }] }],
		})
		expect(errored.results[0]?.result).toMatchObject({ error: { origin: 'handler' } })
		await waitForCondition(
			'the failed attempt returned its lease',
			() => releases.count === acquires.count,
		)
		const expired = await runner.execute({
			id: 'expired',
			name: 'Expired',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang', timeout: 5 }] },
			],
		})
		expect(expired.results[0]?.result).toMatchObject({ error: { origin: 'timeout' } })
		await waitForCondition(
			'the expired attempt returned its lease',
			() => releases.count === acquires.count,
		)
		expect(acquires.count).toBeGreaterThanOrEqual(4)
		const leased = resources.count
		const pending = runner.execute({
			id: 'destroyed',
			name: 'Destroyed',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		})
		await waitForCondition('the last attempt leased', () => resources.count === leased + 1)
		await runner.destroy()
		expect((await pending).status).toBe('stopped')
		expect(resources.calls.every(([value]) => value === 'connection')).toBe(true)
	})

	it('removes every listener it adds to the workflow, phase, and task emitters on each settle path', async () => {
		const paths: ReadonlyArray<readonly [string, number | undefined]> = [
			['pass', undefined],
			['fail', undefined],
			['halt', undefined],
			['hang', 5],
		]
		const trees = paths.map(([behavior, timeout]) =>
			createWorkflow(
				{
					id: behavior,
					name: 'Balance',
					phases: [
						{
							id: 'one',
							name: 'One',
							tasks: [{ id: 'a', name: 'A', behavior, ...pickDefined({ timeout }) }],
						},
					],
				},
				{ lifecycle: LIFECYCLE_FIXTURE, silence: 1_000 },
			),
		)
		const runner = createWorkflowRunner({
			functions: {
				pass: () => 'done',
				fail: () => {
					throw new Error('broken')
				},
				halt: (controller) => {
					requireValue(trees.find((tree) => tree.id === controller.task.phase.workflow.id)).stop()
					return 'halted'
				},
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		// Timers stay outside this proof: the host's own wait timers move the active timer count.
		const before = trees.map((tree) => [
			tree.emitter.count(),
			requireValue(tree.phase('one')).emitter.count(),
			requireValue(tree.phase('one')?.task('a')).emitter.count(),
		])
		const results = await Promise.all(trees.map((tree) => runner.execute(tree)))
		expect(
			results.map((result) => requireValue(result.workflow.phase('one')?.task('a')).status),
		).toStrictEqual(['completed', 'failed', 'stopped', 'failed'])
		expect(
			trees.map((tree) => [
				tree.emitter.count(),
				requireValue(tree.phase('one')).emitter.count(),
				requireValue(tree.phase('one')?.task('a')).emitter.count(),
			]),
		).toStrictEqual(before)
		await runner.destroy()
	})

	it('refuses `report` and `pulse` calls from a handle whose attempt lost the task', async () => {
		const handles = createRecorder<readonly [TaskControllerInterface]>()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async (controller) => {
					handles.handler(controller)
					await waitForAbort(gate.signal)
					return 'late'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'fence',
				name: 'Fence',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [{ id: 'a', name: 'A', behavior: 'hold', retries: 3 }],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const run = runner.execute(workflow)
		await waitForCondition('the first attempt began', () => handles.count === 1)
		const handle = requireValue(handles.calls[0])[0]
		expect(handle.report({ note: 'owned' }).success).toBe(true)
		expect(handle.pulse()).toBe(true)
		requireValue(workflow.phase('one')?.task('a')).start()
		expect(handle.report({ note: 'stale' })).toMatchObject({
			success: false,
			error: { code: 'TRANSITION' },
		})
		expect(handle.pulse()).toBe(false)
		gate.abort()
		const result = await run
		expect(requireValue(result.workflow.phase('one')?.task('a')).result).toBeUndefined()
		await runner.destroy()
	})

	it('refuses `report` and `pulse` calls after the attempt signal aborts while the retry waits on a paused queue', async () => {
		const readings = createRecorder<readonly [unknown, boolean, number]>()
		const workflow = createWorkflow(
			{
				id: 'expiry',
				name: 'Expiry',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [{ id: 'a', name: 'A', behavior: 'stubborn', timeout: 5, retries: 1 }],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		const runner = createWorkflowRunner({
			functions: {
				stubborn: async (controller) => {
					if (controller.attempt > 1) return controller.attempt
					workflow.pause()
					await waitForAbort(controller.signal)
					readings.handler(controller.report({ note: 'late' }), controller.pulse(), task.attempts)
					return controller.attempt
				},
			},
		})
		const run = runner.execute(workflow)
		await waitForCondition('the expired attempt reported', () => readings.count === 1)
		expect(readings.calls[0]).toMatchObject([
			{ success: false, error: { code: 'TRANSITION' } },
			false,
			1,
		])
		workflow.resume()
		const result = await run
		expect(result.results[0]?.result).toStrictEqual({ success: true, value: 2 })
		await runner.destroy()
	})

	it('settles the run stopped and aborts each started attempt on each bound', async () => {
		const starts = createRecorder<readonly [string]>()
		const reasons = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					starts.handler(controller.task.phase.workflow.id)
					await waitForAbort(controller.signal)
					reasons.handler(controller.task.phase.workflow.id)
					throw controller.signal.reason
				},
			},
		})
		const definition: WorkflowDefinition = {
			id: 'bounded',
			name: 'Bounded',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		}
		const caller = createAbort()
		const signalled = runner.execute(definition, { signal: caller.signal })
		await waitForCondition('the signalled attempt began', () => starts.count === 1)
		caller.abort('caller reason')
		const timed = runner.execute({ ...definition, id: 'timed' }, { timeout: 10 })
		const budget = createTokenBudget({ max: 1 })
		const charged = runner.execute({ ...definition, id: 'charged' }, { budget })
		await waitForCondition('the charged attempt began', () =>
			starts.calls.some(([id]) => id === 'charged'),
		)
		budget.consume({ prompt: 0, completion: 1, total: 1 })
		const results = await Promise.all([signalled, timed, charged])
		expect(results.map((result) => result.status)).toStrictEqual(['stopped', 'stopped', 'stopped'])
		expect(
			results.map((result) => requireValue(result.workflow.phase('one')?.task('a')).status),
		).toStrictEqual(['stopped', 'stopped', 'stopped'])
		expect(reasons.calls.map(([id]) => id).toSorted()).toStrictEqual(
			starts.calls.map(([id]) => id).toSorted(),
		)
		expect(starts.calls.map(([id]) => id)).toEqual(expect.arrayContaining(['bounded', 'charged']))
		await runner.destroy()
	})

	it('settles a run stopped without calling a handler when a bound fired before admission', async () => {
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.phase.workflow.id)
					return 'done'
				},
			},
		})
		const definition: WorkflowDefinition = {
			id: 'bounded',
			name: 'Bounded',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		}
		const caller = createAbort()
		caller.abort('caller stop')
		const parent = createAbort()
		parent.abort('parent stop')
		const spent = createTokenBudget({ max: 1 })
		spent.consume({ prompt: 0, completion: 1, total: 1 })
		const results = await Promise.all([
			runner.execute({ ...definition, id: 'signalled' }, { signal: caller.signal }),
			runner.execute({ ...definition, id: 'spent' }, { budget: spent }),
			runner.execute({ ...definition, id: 'empty' }, { budget: createTokenBudget({ max: 0 }) }),
			runner.execute(
				{ ...definition, id: 'parented' },
				{ budget: createTokenBudget({ max: 10, signal: parent.signal }) },
			),
		])
		expect(results.map((result) => result.status)).toStrictEqual([
			'stopped',
			'stopped',
			'stopped',
			'stopped',
		])
		expect(calls.count).toBe(0)
		await runner.destroy()
	})

	it('keeps the run timeout counting while the workflow is paused', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const workflow = createWorkflow(
			{
				id: 'paused',
				name: 'Paused',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		workflow.pause()
		const result = await runner.execute(workflow, { timeout: 10 })
		expect(result.status).toBe('stopped')
		expect(requireValue(workflow.phase('one')?.task('a')).status).toBe('stopped')
		await runner.destroy()
	})

	it('stops a paused run when its budget is exhausted', async () => {
		const starts = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			functions: { pass: () => 'done' },
			on: { start: (workflow) => starts.handler(workflow.id) },
		})
		const workflow = createWorkflow(
			{
				id: 'paused-budget',
				name: 'Paused budget',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		workflow.pause()
		const budget = createTokenBudget({ max: 1 })
		const run = runner.execute(workflow, { budget })
		await waitForCondition('the paused run started', () => starts.count === 1)
		budget.consume({ prompt: 0, completion: 1, total: 1 })
		const result = await run
		expect(result.status).toBe('stopped')
		expect(requireValue(workflow.phase('one')?.task('a')).status).toBe('stopped')
		await runner.destroy()
	})

	it('runs phases in order and caps each phase at its concurrency', async () => {
		const events = createRecorder<readonly [string]>()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				work: async (controller) => {
					events.handler(`start ${controller.task.id}`)
					await waitForAbort(gate.signal)
					events.handler(`end ${controller.task.id}`)
					return null
				},
			},
		})
		const run = runner.execute({
			id: 'ordered',
			name: 'Ordered',
			phases: [
				{
					id: 'one',
					name: 'One',
					concurrency: 2,
					tasks: [
						{ id: 'a', name: 'A', behavior: 'work' },
						{ id: 'b', name: 'B', behavior: 'work' },
						{ id: 'c', name: 'C', behavior: 'work' },
					],
				},
				{ id: 'two', name: 'Two', tasks: [{ id: 'd', name: 'D', behavior: 'work' }] },
			],
		})
		await waitForCondition('two attempts began', () => events.count === 2)
		gate.abort()
		await run
		const order = events.calls.map(([entry]) => entry)
		expect(order.slice(0, 2)).toStrictEqual(['start a', 'start b'])
		expect(order.indexOf('start c')).toBeGreaterThan(order.indexOf('end a'))
		expect(order.indexOf('start d')).toBeGreaterThan(order.indexOf('end c'))
		await runner.destroy()
	})

	it('parks dispatch on a workflow pause and resumes it on the resume', async () => {
		const starts = createRecorder<readonly [string]>()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async (controller) => {
					starts.handler(controller.task.id)
					await waitForAbort(gate.signal)
					return null
				},
				work: (controller) => {
					starts.handler(controller.task.id)
					return null
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'gated',
				name: 'Gated',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hold' },
							{ id: 'b', name: 'B', behavior: 'work' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const first = requireValue(workflow.phase('one')?.task('a'))
		const settled = waitForEvent(
			(listener) => first.emitter.once('complete', listener),
			'the first task completed',
		)
		const run = runner.execute(workflow)
		await waitForCondition('the first task started', () => starts.count === 1)
		workflow.pause()
		gate.abort()
		await settled
		// delay-control: absence window in which an ungated queue would start the second task.
		await waitForDelay(20)
		expect([starts.count, workflow.phase('one')?.task('b')?.status]).toStrictEqual([1, 'pending'])
		workflow.resume()
		expect((await run).status).toBe('completed')
		expect(starts.calls).toStrictEqual([['a'], ['b']])
		await runner.destroy()
	})

	it('parks dispatch on a phase pause and resumes it on the phase resume', async () => {
		const starts = createRecorder<readonly [string]>()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async (controller) => {
					starts.handler(controller.task.id)
					await waitForAbort(gate.signal)
					return null
				},
				work: (controller) => {
					starts.handler(controller.task.id)
					return null
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'gated',
				name: 'Gated',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hold' },
							{ id: 'b', name: 'B', behavior: 'work' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const phase = requireValue(workflow.phase('one'))
		const first = requireValue(phase.task('a'))
		const settled = waitForEvent(
			(listener) => first.emitter.once('complete', listener),
			'the first task completed',
		)
		const run = runner.execute(workflow)
		await waitForCondition('the first task started', () => starts.count === 1)
		phase.pause()
		gate.abort()
		await settled
		// delay-control: absence window in which an ungated queue would start the second task.
		await waitForDelay(20)
		expect([starts.count, phase.task('b')?.status, workflow.paused]).toStrictEqual([
			1,
			'pending',
			false,
		])
		phase.resume()
		expect((await run).status).toBe('completed')
		expect(starts.calls).toStrictEqual([['a'], ['b']])
		await runner.destroy()
	})

	it('parks only the phase paused before its run while another run completes', async () => {
		const runner = createWorkflowRunner({ functions: { work: () => 'done' } })
		const [parked, free] = ['parked', 'free'].map((id) =>
			createWorkflow(
				{
					id,
					name: 'Gated',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'work' }] }],
				},
				{ lifecycle: LIFECYCLE_FIXTURE },
			),
		)
		const phase = requireValue(parked?.phase('one'))
		phase.pause()
		const run = runner.execute(requireValue(parked))
		expect((await runner.execute(requireValue(free))).status).toBe('completed')
		// delay-control: absence window in which an ungated phase queue would launch the task.
		await waitForDelay(20)
		const task = requireValue(phase.task('a'))
		expect([task.status, task.attempts]).toStrictEqual(['pending', 0])
		phase.resume()
		expect((await run).status).toBe('completed')
		await runner.destroy()
	})

	it('runs a task a handler appends while the workflow is paused after the resume', async () => {
		const workflow = createWorkflow(
			{
				id: 'grow',
				name: 'Grow',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'spawn' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const runner = createWorkflowRunner({
			functions: {
				spawn: () => {
					workflow.pause()
					requireValue(workflow.phase('one')).add({ id: 'late', name: 'Late', behavior: 'pass' })
					return 'spawned'
				},
				pass: () => 'appended',
			},
		})
		const first = requireValue(workflow.phase('one')?.task('a'))
		const settled = waitForEvent(
			(listener) => first.emitter.once('complete', listener),
			'the spawning task completed',
		)
		const run = runner.execute(workflow)
		await settled
		// delay-control: absence window in which an ungated queue would launch the appended task.
		await waitForDelay(20)
		expect(workflow.phase('one')?.task('late')?.status).toBe('pending')
		workflow.resume()
		const result = await run
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['a', 'completed'],
			['late', 'completed'],
		])
		await runner.destroy()
	})

	it('stops a running task with an abort and settles pending work stopped on workflow stop', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'graceful',
				name: 'Graceful',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hang', retries: 2 },
							{ id: 'b', name: 'B', behavior: 'hang' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const started = waitForEvent(
			(listener) => workflow.emitter.once('start', listener),
			'the workflow started',
		)
		const run = runner.execute(workflow)
		await started
		workflow.stop()
		const result = await run
		expect(result.status).toBe('stopped')
		const a = requireValue(workflow.phase('one')?.task('a'))
		expect([a.status, a.attempts]).toStrictEqual(['stopped', 1])
		expect(requireValue(workflow.phase('one')?.task('b')).status).toBe('stopped')
		await runner.destroy()
	})

	it('stops a paused run whose phase queue holds a pending entry on workflow stop', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
				pass: () => 'done',
			},
		})
		const workflow = createWorkflow(
			{
				id: 'parked',
				name: 'Parked',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'hang' },
							{ id: 'b', name: 'B', behavior: 'pass' },
						],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const first = requireValue(workflow.phase('one')?.task('a'))
		const started = waitForEvent(
			(listener) => first.emitter.once('start', listener),
			'the first task started',
		)
		const run = runner.execute(workflow)
		await started
		workflow.pause()
		workflow.stop()
		const result = await run
		expect(result.status).toBe('stopped')
		expect(
			workflow
				.phase('one')
				?.tasks.tasks()
				.map((task) => task.status),
		).toStrictEqual(['stopped', 'stopped'])
		await runner.destroy()
	})

	it('stops a running task and settles the run stopped when its workflow is destroyed mid-run', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'razed',
				name: 'Razed',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		const started = waitForEvent(
			(listener) => task.emitter.once('start', listener),
			'the task started',
		)
		const run = runner.execute(workflow)
		await started
		workflow.destroy()
		const result = await run
		expect([result.status, task.status, task.attempts]).toStrictEqual(['stopped', 'stopped', 1])
		await runner.destroy()
	})

	it.for<['stop' | 'skip', readonly string[]]>([
		['stop', ['stopped', 'stopped', 'completed']],
		['skip', ['completed', 'skipped', 'completed']],
	])(
		'aborts the handler of one running task on a task `%s` call while its sibling runs',
		async ([verb, statuses]) => {
			const gate = createAbort()
			const entered = createRecorder<readonly [string]>()
			const aborted = createRecorder<readonly [string]>()
			const runner = createWorkflowRunner({
				functions: {
					hang: async (controller) => {
						entered.handler(controller.task.id)
						await waitForAbort(controller.signal)
						aborted.handler(controller.task.id)
						return 'never'
					},
					pass: async () => {
						await waitForAbort(gate.signal)
						return 'passed'
					},
				},
			})
			const workflow = createWorkflow(
				{
					id: 'single',
					name: 'Single',
					phases: [
						{
							id: 'one',
							name: 'One',
							tasks: [
								{ id: 'a', name: 'A', behavior: 'hang' },
								{ id: 'b', name: 'B', behavior: 'pass' },
							],
						},
					],
				},
				{ lifecycle: LIFECYCLE_FIXTURE },
			)
			const task = requireValue(workflow.phase('one')?.task('a'))
			const run = runner.execute(workflow)
			await waitForCondition('the hanging handler began', () => entered.count === 1)
			task[verb]()
			await waitForCondition('the hanging handler aborted', () => aborted.count === 1)
			const sibling = requireValue(workflow.phase('one')?.task('b')).status
			gate.abort()
			const result = await run
			expect(sibling).toBe('running')
			expect([
				result.status,
				...requireValue(result.workflow.phase('one'))
					.tasks.tasks()
					.map((entry) => entry.status),
			]).toStrictEqual(statuses)
			await runner.destroy()
		},
	)

	it.for<['stop' | 'skip', readonly string[]]>([
		['stop', ['stopped', 'stopped', 'stopped', 'completed']],
		['skip', ['skipped', 'stopped', 'completed', 'completed']],
	])('aborts the running task of a phase on a phase `%s` call', async ([verb, statuses]) => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
				pass: () => 'done',
			},
		})
		const workflow = createWorkflow(
			{
				id: 'cut',
				name: 'Cut',
				phases: [
					{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] },
					{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'pass' }] },
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const phase = requireValue(workflow.phase('one'))
		const task = requireValue(phase.task('a'))
		const started = waitForEvent(
			(listener) => task.emitter.once('start', listener),
			'the task started',
		)
		const run = runner.execute(workflow)
		await started
		phase[verb]()
		const result = await run
		expect([
			phase.status,
			task.status,
			result.status,
			result.workflow.phase('two')?.task('b')?.status,
		]).toStrictEqual(statuses)
		await runner.destroy()
	})

	it('runs a task a handler appends to its own phase in the same run', async () => {
		const workflow = createWorkflow(
			{
				id: 'grow',
				name: 'Grow',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'spawn' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const runner = createWorkflowRunner({
			functions: {
				spawn: (controller) => {
					requireValue(workflow.phase(controller.task.phase.id)).add({
						id: 'late',
						name: 'Late',
						behavior: 'pass',
					})
					return 'spawned'
				},
				pass: () => 'appended',
			},
		})
		const result = await runner.execute(workflow)
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['a', 'completed'],
			['late', 'completed'],
		])
		await runner.destroy()
	})

	it('fails a task appended with an unregistered behavior with a message that names each registered behavior', async () => {
		const workflow = createWorkflow(
			{
				id: 'grow',
				name: 'Grow',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'spawn' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const runner = createWorkflowRunner({
			functions: {
				spawn: (controller) => {
					requireValue(workflow.phase(controller.task.phase.id)).add({
						id: 'late',
						name: 'Late',
						behavior: 'absent',
					})
					return 'spawned'
				},
			},
		})
		onTestFinished(() => runner.destroy())
		const result = await runner.execute(workflow)
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['a', 'completed'],
			['late', 'failed'],
		])
		expect(result.results[1]?.result).toMatchObject({
			error: {
				message:
					'Behavior "absent" is not registered in the options.functions registry; register it there or name one of "spawn"',
			},
		})
		await runner.destroy()
	})

	it('runs a phase a handler appends to its workflow in the same run', async () => {
		const workflow = createWorkflow(
			{
				id: 'grow',
				name: 'Grow',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'extend' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const runner = createWorkflowRunner({
			functions: {
				extend: () => {
					expect(
						workflow.add({
							id: 'two',
							name: 'Two',
							tasks: [{ id: 'late', name: 'Late', behavior: 'pass' }],
						}).success,
					).toBe(true)
					return 'extended'
				},
				pass: () => 'appended',
			},
		})
		const result = await runner.execute(workflow)
		expect(result.status).toBe('completed')
		expect(result.results.map((entry) => [entry.task.id, entry.status])).toStrictEqual([
			['a', 'completed'],
			['late', 'completed'],
		])
		await runner.destroy()
	})

	it('skips an empty phase and completes the populated phase after it', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const result = await runner.execute({
			id: 'sparse',
			name: 'Sparse',
			phases: [
				{ id: 'empty', name: 'Empty', tasks: [] },
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] },
			],
		})
		expect(result.status).toBe('completed')
		expect(result.workflow.phases.phases().map((phase) => phase.status)).toStrictEqual([
			'skipped',
			'completed',
		])
		await runner.destroy()
	})

	it('hands a later phase the results of the earlier phase through `results` calls', async () => {
		const runner = createWorkflowRunner({
			functions: {
				build: () => 'built',
				read: (controller) => controller.results().map((entry) => entry.task.id),
			},
		})
		const result = await runner.execute({
			id: 'chain',
			name: 'Chain',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'build' }] },
				{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'read' }] },
			],
		})
		expect(result.results[1]?.result).toStrictEqual({ success: true, value: ['a'] })
		await runner.destroy()
	})

	it('runs a caller-built tree as the same entity and refuses a started, settled, or destroyed tree', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const definition: WorkflowDefinition = {
			id: 'owned',
			name: 'Owned',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		}
		const workflow = createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE })
		const result = await runner.execute(workflow)
		expect(result.workflow).toBe(workflow)
		await expect(runner.execute(workflow)).rejects.toMatchObject({
			code: 'TRANSITION',
			context: { rule: 'runAdmission-3', tree: 'terminal' },
		})
		const started = createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE })
		requireValue(started.phase('one')?.task('a')).start()
		await expect(runner.execute(started)).rejects.toMatchObject({
			code: 'TRANSITION',
			context: { rule: 'runAdmission-2', tree: 'running' },
		})
		const destroyed = createWorkflow(definition, { lifecycle: LIFECYCLE_FIXTURE })
		destroyed.destroy()
		await expect(runner.execute(destroyed)).rejects.toMatchObject({
			code: 'TRANSITION',
			context: { rule: 'runAdmission-4', tree: 'destroyed' },
		})
		const unresolved = createWorkflow(
			{
				...definition,
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'absent' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		await expect(runner.execute(unresolved)).rejects.toMatchObject({
			code: 'TRANSITION',
			context: { rule: 'runAdmission-1', tree: 'unresolved' },
		})
		await runner.destroy()
		await expect(runner.execute(definition)).rejects.toMatchObject({
			code: 'TRANSITION',
			context: { rule: 'runAdmission-4', tree: 'destroyed' },
		})
	})

	it('rejects a second run of a workflow id this runner holds with a `CLAIM` code', async () => {
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return null
				},
			},
		})
		const definition: WorkflowDefinition = {
			id: 'single',
			name: 'Single',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
		}
		const first = runner.execute(definition)
		await expect(runner.execute(definition)).rejects.toMatchObject({
			code: 'CLAIM',
			context: { rule: 'runAdmission-7' },
		})
		gate.abort()
		expect((await first).status).toBe('completed')
		await runner.destroy()
	})

	it.for(SCHEDULE_REFUSALS)(
		'rejects %s with a `SCHEDULE` code',
		async ([, definition, timeout, rule]) => {
			const runner = createWorkflowRunner()
			await expect(runner.execute(definition, pickDefined({ timeout }))).rejects.toMatchObject({
				code: 'SCHEDULE',
				context: pickDefined({ rule }),
			})
			await runner.destroy()
		},
	)

	it('wraps a pool create failure in a `SCHEDULE` error and settles the tree stopped', async () => {
		const runner = createWorkflowRunner<number>({
			pool: {
				create: () => {
					throw new Error('no connection')
				},
			},
			functions: { pass: () => 'done' },
		})
		const workflow = createWorkflow(
			{
				id: 'starved',
				name: 'Starved',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const rejection = await runner.execute(workflow).then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(isWorkflowError(rejection)).toBe(true)
		expect(rejection).toMatchObject({ code: 'SCHEDULE', context: { pool: 'create' } })
		expect(isPoolError(Reflect.get(Object(rejection), 'cause'))).toBe(true)
		expect(workflow.status).toBe('stopped')
		await runner.destroy()
	})

	it('wraps a pool cleanup failure in a `SCHEDULE` error', async () => {
		const runner = createWorkflowRunner<number>({
			pool: {
				create: () => 1,
				validate: () => false,
				destroy: () => {
					throw new Error('dispose failed')
				},
				max: 1,
			},
			functions: { pass: () => 'done' },
		})
		await expect(
			runner.execute({
				id: 'dirty',
				name: 'Dirty',
				phases: [
					{
						id: 'one',
						name: 'One',
						concurrency: 1,
						tasks: [
							{ id: 'a', name: 'A', behavior: 'pass' },
							{ id: 'b', name: 'B', behavior: 'pass' },
						],
					},
				],
			}),
		).rejects.toMatchObject({ code: 'SCHEDULE', context: { pool: 'cleanup' } })
		await runner.destroy()
	})

	it('completes a one-task run under a pool `min` floor and creates its one resource', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
				min: 1,
				restarts: 0,
			},
			functions: {
				use: (controller) => {
					calls.handler(controller.resource)
					return 'done'
				},
			},
		})
		const result = await runner.execute(
			{
				id: 'floor',
				name: 'Floor',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
			},
			{ timeout: 300 },
		)
		expect(result.status).toBe('completed')
		expect(calls.calls).toStrictEqual([['socket']])
		expect(created.count).toBe(1)
		await runner.destroy()
	})

	it('leases the one floor resource to each of three tasks in sequence and creates it once', async () => {
		const created = createRecorder<readonly []>()
		const resources = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return `socket-${created.count}`
				},
				min: 1,
				restarts: 0,
			},
			functions: {
				use: (controller) => {
					resources.handler(controller.resource)
					return controller.resource
				},
			},
		})
		const result = await runner.execute(
			{
				id: 'sequence',
				name: 'Sequence',
				phases: [
					{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] },
					{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'use' }] },
					{ id: 'three', name: 'Three', tasks: [{ id: 'c', name: 'C', behavior: 'use' }] },
				],
			},
			{ timeout: 300 },
		)
		expect(result.status).toBe('completed')
		expect(resources.calls).toStrictEqual([['socket-1'], ['socket-1'], ['socket-1']])
		expect(created.count).toBe(1)
		await runner.destroy()
	})

	it('rejects a run with a `SCHEDULE` error when the floor start fails and starts the pool again for the next run', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					if (created.count === 1) throw new Error('no connection')
					return 'socket'
				},
				min: 1,
				restarts: 0,
			},
			functions: {
				use: (controller) => {
					calls.handler(controller.resource)
					return 'done'
				},
			},
		})
		const rejection = await runner
			.execute(
				{
					id: 'refused',
					name: 'Refused',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
				},
				{ timeout: 300 },
			)
			.then(
				() => undefined,
				(error: unknown) => error,
			)
		expect(isWorkflowError(rejection)).toBe(true)
		expect(rejection).toMatchObject({ code: 'SCHEDULE', context: { pool: 'create' } })
		const cause = Reflect.get(Object(rejection), 'cause')
		expect(isPoolError(cause)).toBe(true)
		expect(cause).toMatchObject({ code: 'create', cause: { message: 'no connection' } })
		expect(calls.count).toBe(0)
		const result = await runner.execute(
			{
				id: 'recovered',
				name: 'Recovered',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
			},
			{ timeout: 300 },
		)
		expect(result.status).toBe('completed')
		expect(calls.calls).toStrictEqual([['socket']])
		expect(created.count).toBe(2)
		await runner.destroy()
	})

	it('stops a run at its `timeout` while the pool start waits on its create hook and destroys after the hook settles', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly []>()
		const gate = createAbort()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: async () => {
					created.handler()
					await waitForAbort(gate.signal)
					return 'socket'
				},
				min: 1,
				restarts: 0,
			},
			functions: {
				use: () => {
					calls.handler()
					return 'done'
				},
			},
		})
		const result = await runner.execute(
			{
				id: 'parked',
				name: 'Parked',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
			},
			{ timeout: 50 },
		)
		expect(result.status).toBe('stopped')
		expect(created.count).toBe(1)
		expect(calls.count).toBe(0)
		const barrier = runner.destroy()
		gate.abort()
		await expect(barrier).resolves.toBeUndefined()
		expect(created.count).toBe(1)
	})

	it('fails a task at its attempt deadline while the pool start waits on its create hook', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly []>()
		const gate = createAbort()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: async () => {
					created.handler()
					await waitForAbort(gate.signal)
					return 'socket'
				},
				min: 1,
				restarts: 0,
			},
			functions: {
				use: () => {
					calls.handler()
					return 'done'
				},
			},
		})
		const result = await runner.execute(
			{
				id: 'deadline',
				name: 'Deadline',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [{ id: 'a', name: 'A', behavior: 'use', timeout: 20 }],
					},
				],
			},
			{ timeout: 1000 },
		)
		expect(requireValue(result.workflow.phase('one')?.task('a')).status).toBe('failed')
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: { origin: 'timeout' },
		})
		expect(created.count).toBe(1)
		expect(calls.count).toBe(0)
		const barrier = runner.destroy()
		gate.abort()
		await expect(barrier).resolves.toBeUndefined()
	})

	it('rejects a later run with a `SCHEDULE` error after a started floor spends its restarts', async () => {
		const created = createRecorder<readonly []>()
		const destroyed = createRecorder<readonly []>()
		const calls = createRecorder<readonly [string]>()
		const loss = createAbort()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
				on: { destroy: destroyed.handler },
				watch: (_resource, signal) => waitForAbort(AbortSignal.any([loss.signal, signal])),
				min: 1,
				restarts: 0,
			},
			functions: {
				use: (controller) => {
					calls.handler(controller.resource)
					return 'done'
				},
			},
		})
		const first = await runner.execute(
			{
				id: 'first',
				name: 'First',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
			},
			{ timeout: 300 },
		)
		expect(first.status).toBe('completed')
		loss.abort()
		await waitForCondition('the pool disposed its lost idle record', () => destroyed.count === 1)
		const rejection = await runner
			.execute(
				{
					id: 'second',
					name: 'Second',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
				},
				{ timeout: 300 },
			)
			.then(
				() => undefined,
				(error: unknown) => error,
			)
		expect(rejection).toMatchObject({ code: 'SCHEDULE', context: { pool: 'create' } })
		expect(isPoolError(Reflect.get(Object(rejection), 'cause'))).toBe(true)
		expect(calls.calls).toStrictEqual([['socket']])
		expect(created.count).toBe(1)
		await runner.destroy()
	})

	it('still completes a run under a pool without a floor', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
			},
			functions: {
				use: (controller) => {
					calls.handler(controller.resource)
					return 'done'
				},
			},
		})
		const result = await runner.execute(
			{
				id: 'lazy',
				name: 'Lazy',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
			},
			{ timeout: 300 },
		)
		expect(result.status).toBe('completed')
		expect(calls.calls).toStrictEqual([['socket']])
		expect(created.count).toBe(1)
		await runner.destroy()
	})

	it('wraps a refused pool option and a refused run concurrency at construction', () => {
		expect(() => createWorkflowRunner<number>({ pool: { create: () => 1, max: 0 } })).toThrow(
			expect.objectContaining({
				code: 'SCHEDULE',
				context: expect.objectContaining({ pool: 'invalid' }),
				cause: expect.objectContaining({ code: 'invalid' }),
			}),
		)
		expect(() => createWorkflowRunner({ concurrency: 0 })).toThrow(
			expect.objectContaining({
				code: 'SCHEDULE',
				context: expect.objectContaining({ queue: 'invalid' }),
				cause: expect.objectContaining({ code: 'invalid' }),
			}),
		)
	})

	it.for([
		['with', { storage: createInMemoryWorkflowStorage() }],
		['without', {}],
	] as const)(
		'refuses a bag without an `owner` token %s a `storage` option at the class door',
		([, durability]) => {
			expect(() =>
				Reflect.construct(WorkflowRunner, [
					{
						pacer: createFlowPacer(),
						functions: {},
						lifecycle: LIFECYCLE_FIXTURE,
						now: () => 1_000,
						pool: { create: () => undefined },
						...durability,
					},
				]),
			).toThrow(
				expect.objectContaining({
					code: 'SCHEDULE',
					message: expect.stringContaining('owner'),
					context: { door: 'new WorkflowRunner' },
				}),
			)
		},
	)

	it('journals every entry of a run under the `owner` token passed to the class door', async () => {
		const storage = createInMemoryWorkflowStorage()
		const runner = new WorkflowRunner({
			pacer: createFlowPacer(),
			functions: { pass: () => 'done' },
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 1_000,
			pool: { create: () => undefined },
			storage,
			owner: 'runner-a',
		})
		const result = await runner.execute(DURABLE_DEFINITION)
		expect(result.durable).toBe(true)
		const entries = await storage.journal.load(result.workflow.id)
		expect([...new Set(entries.map((entry) => entry.owner))]).toStrictEqual(['runner-a'])
		await runner.destroy()
	})

	it('produces equal snapshots stamped by one fixed clock from two runs over a recorded pacer', async () => {
		const yields = createRecorder<readonly []>()
		const definition: WorkflowDefinition = {
			id: 'replay',
			name: 'Replay',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] },
				{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B', behavior: 'pass' }] },
			],
		}
		const runners = [new TestClock(1_000), new TestClock(1_000)].map((clock) =>
			createWorkflowRunner({
				now: () => clock.now(),
				pacer: {
					yield: () => {
						yields.handler()
						return Promise.resolve()
					},
					delay: () => Promise.resolve(),
				},
				functions: { pass: (controller) => controller.task.id },
			}),
		)
		const first = await requireValue(runners[0]).execute(definition)
		const second = await requireValue(runners[1]).execute(definition)
		expect(JSON.stringify(first.workflow.snapshot())).toBe(
			JSON.stringify(second.workflow.snapshot()),
		)
		expect(first.results).toStrictEqual(second.results)
		expect([
			first.workflow.snapshot().created,
			first.workflow.snapshot().updated,
			...first.results.map((entry) => entry.timestamp),
		]).toStrictEqual([1_000, 1_000, 1_000, 1_000])
		expect(yields.count).toBe(2)
		await Promise.all(runners.map((runner) => runner.destroy()))
	})

	it('emits the `start` event with the run tree before the first handler and the `finish` event with the result', async () => {
		const events = createRecorder<readonly [string, unknown]>()
		const runner = createWorkflowRunner({
			on: {
				start: (workflow) => events.handler('start', workflow),
				finish: (result) => events.handler('finish', result),
			},
			functions: {
				pass: () => {
					events.handler('handler', undefined)
					return 'done'
				},
			},
		})
		const result = await runner.execute({
			id: 'observed',
			name: 'Observed',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		})
		expect(events.calls.map(([event]) => event)).toStrictEqual(['start', 'handler', 'finish'])
		expect(events.calls[0]?.[1]).toBe(result.workflow)
		expect(events.calls[2]?.[1]).toBe(result)
		await runner.destroy()
	})

	it('builds the run tree with the `on`, `error`, `phases`, and `silence` run options', async () => {
		const errors = createRecorder<readonly [unknown, string]>()
		const inputs = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner({
			functions: {
				read: (controller) => {
					inputs.handler(controller.input)
					return null
				},
			},
		})
		const result = await runner.execute(
			{
				id: 'shaped',
				name: 'Shaped',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'read' }] }],
			},
			{
				on: {
					start: () => {
						throw new Error('listener broke')
					},
				},
				error: errors.handler,
				phases: { one: { tasks: { a: { metadata: { target: 'linux' } } } } },
				silence: 30,
			},
		)
		expect(result.status).toBe('completed')
		expect(errors.calls).toMatchObject([[{ message: 'listener broke' }, 'start']])
		expect(inputs.calls).toEqual([[{ target: 'linux' }]])
		expect(requireValue(result.workflow.phase('one')?.task('a')).silence).toBe(30)
		await runner.destroy()
	})

	it('holds one handler in flight across two runs under a pool `max` field of 1', async () => {
		const events = createRecorder<readonly [string]>()
		const gate = createAbort()
		const runner = createWorkflowRunner<string>({
			pool: { create: () => 'socket', max: 1 },
			functions: {
				hold: async () => {
					events.handler('enter')
					await waitForAbort(gate.signal)
					events.handler('exit')
					return null
				},
			},
		})
		const trees = ['first', 'second'].map((id) =>
			createWorkflow(
				{
					id,
					name: 'Shared',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
				},
				{ lifecycle: LIFECYCLE_FIXTURE },
			),
		)
		const started = Promise.all(
			trees.map((tree) =>
				waitForEvent(
					(listener) => requireValue(tree.phase('one')?.task('a')).emitter.once('start', listener),
					'an attempt began',
				),
			),
		)
		const runs = trees.map((tree) => runner.execute(tree))
		await started
		// delay-control: absence window in which a second lease would let the second handler enter.
		await waitForDelay(20)
		gate.abort()
		const results = await Promise.all(runs)
		expect(results.map((result) => result.status)).toStrictEqual(['completed', 'completed'])
		expect(events.calls).toStrictEqual([['enter'], ['exit'], ['enter'], ['exit']])
		await runner.destroy()
	})

	it('destroys its pool and emitter after a `destroy` call and returns one barrier on each call', async () => {
		const created = createRecorder<readonly []>()
		const destroyed = createRecorder<readonly []>()
		const finishes = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner<string>({
			on: { finish: (result) => finishes.handler(result) },
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
				destroy: () => destroyed.handler(),
			},
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const run = runner.execute({
			id: 'teardown',
			name: 'Teardown',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'a', name: 'A', behavior: 'hang', timeout: 60_000 }],
				},
			],
		})
		await waitForCondition('the attempt leased', () => created.count === 1)
		const barrier = runner.destroy()
		expect(runner.destroy()).toBe(barrier)
		await barrier
		expect((await run).status).toBe('stopped')
		expect(destroyed.count).toBe(created.count)
		expect(runner.emitter.destroyed).toBe(true)
		expect(finishes.count).toBe(1)
	})

	it('rejects its `destroy` barrier with a `SCHEDULE` error when the pool destroy hook throws', async () => {
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => 'socket',
				destroy: () => {
					throw new Error('close failed')
				},
			},
			functions: { pass: (controller) => controller.resource },
		})
		const result = await runner.execute({
			id: 'closing',
			name: 'Closing',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		})
		expect(result.results[0]?.result).toStrictEqual({ success: true, value: 'socket' })
		await expect(runner.destroy()).rejects.toMatchObject({
			code: 'SCHEDULE',
			context: { pool: 'cleanup' },
		})
		expect(runner.emitter.destroyed).toBe(true)
	})

	it('resolves an empty list from `restore` calls without storage', async () => {
		const runner = createWorkflowRunner()
		await expect(runner.restore()).resolves.toStrictEqual([])
		await runner.destroy()
	})

	it('settles two back-to-back runs of one workflow id on one runner', async () => {
		const runner = createWorkflowRunner({ functions: { pass: () => 'done' } })
		const definition: WorkflowDefinition = {
			id: 'again',
			name: 'Again',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
		}
		const first = await runner.execute(definition)
		const second = await runner.execute(definition)
		expect([first.status, second.status]).toStrictEqual(['completed', 'completed'])
		await runner.destroy()
	})

	it('stops a running task whose retry a bail drops, as the bail stops an aborted sibling', async () => {
		const runner = createWorkflowRunner({
			functions: {
				fail: () => {
					throw new Error('broken')
				},
			},
		})
		const result = await runner.execute({
			id: 'dropped',
			name: 'Dropped',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					concurrency: 1,
					tasks: [
						{ id: 'a', name: 'A', behavior: 'fail', retries: 1 },
						{ id: 'b', name: 'B', behavior: 'fail' },
					],
				},
			],
		})
		const a = requireValue(result.workflow.phase('one')?.task('a'))
		expect([a.status, a.attempts]).toStrictEqual(['stopped', 1])
		expect(result.status).toBe('failed')
		await runner.destroy()
	})

	it('rejects a run whose budget another in-flight run holds with a `SCHEDULE` code', async () => {
		const gate = createAbort()
		const runner = createWorkflowRunner({
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return null
				},
			},
		})
		const budget = createTokenBudget({ id: 'tokens', max: 10 })
		const first = runner.execute(
			{
				id: 'first',
				name: 'First',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
			},
			{ budget },
		)
		const refusal = await runner
			.execute(
				{
					id: 'second',
					name: 'Second',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
				},
				{ budget },
			)
			.then(
				() => undefined,
				(error: unknown) => error,
			)
		expect(refusal).toMatchObject({ code: 'SCHEDULE', context: { rule: 'runAdmission-6' } })
		expect(Reflect.get(Object(refusal), 'message')).toMatch(/tokens.*first/u)
		gate.abort()
		expect((await first).status).toBe('completed')
		const third = await runner.execute(
			{
				id: 'third',
				name: 'Third',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
			},
			{ budget },
		)
		expect(third.status).toBe('completed')
		await runner.destroy()
	})

	it('settles a run waiting on a full run queue stopped as soon as its signal aborts', async () => {
		const gate = createAbort()
		const runner = createWorkflowRunner({
			concurrency: 1,
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return null
				},
			},
		})
		const first = runner.execute({
			id: 'first',
			name: 'First',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
		})
		const caller = createAbort()
		const settled = createRecorder<readonly [string]>()
		const waiting = runner.execute(
			{
				id: 'waiting',
				name: 'Waiting',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] }],
			},
			{ signal: caller.signal },
		)
		void waiting.then((result) => settled.handler(result.status))
		caller.abort('caller stop')
		await waitForCondition('the waiting run settled', () => settled.count === 1)
		expect(settled.calls).toStrictEqual([['stopped']])
		gate.abort()
		expect((await first).status).toBe('completed')
		await runner.destroy()
	})

	it('keeps a lease until a handler that ignores its signal settles', async () => {
		const uses = createRecorder<readonly [string, number]>()
		const gate = createAbort()
		const runner = createWorkflowRunner<string>({
			pool: { create: () => 'socket', max: 1 },
			functions: {
				stubborn: async (controller) => {
					uses.handler(`start ${controller.resource}`, controller.attempt)
					if (controller.attempt === 1) {
						await waitForAbort(controller.signal)
						await waitForAbort(gate.signal)
					}
					uses.handler(`end ${controller.resource}`, controller.attempt)
					return controller.attempt
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'stubborn',
				name: 'Stubborn',
				phases: [
					{
						id: 'one',
						name: 'One',
						tasks: [{ id: 'a', name: 'A', behavior: 'stubborn', timeout: 100, retries: 1 }],
					},
				],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		const launched = waitForEvent(
			(listener) => task.emitter.once('start', listener),
			'the first attempt began',
		)
		const run = runner.execute(workflow)
		await launched
		await waitForEvent(
			(listener) => task.emitter.once('start', listener),
			'the second attempt began',
		)
		gate.abort()
		const result = await run
		expect(uses.calls).toStrictEqual([
			['start socket', 1],
			['end socket', 1],
			['start socket', 2],
			['end socket', 2],
		])
		expect(result.results[0]?.result).toStrictEqual({ success: true, value: 2 })
		await runner.destroy()
	})

	it('returns one teardown barrier and refuses a run from a listener the teardown abort triggers', async () => {
		const starts = createRecorder<readonly []>()
		const barriers = createRecorder<readonly [Promise<void>]>()
		const refusals = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					starts.handler()
					await waitForAbort(controller.signal)
					return 'never'
				},
			},
		})
		const run = runner.execute(
			{
				id: 'nested',
				name: 'Nested',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			},
			{
				on: {
					stop: () => {
						barriers.handler(runner.destroy())
						void runner
							.execute({
								id: 'late',
								name: 'Late',
								phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] }],
							})
							.then(undefined, (error: unknown) => refusals.handler(error))
					},
				},
			},
		)
		await waitForCondition('the attempt began', () => starts.count === 1)
		const barrier = runner.destroy()
		await barrier
		expect(barriers.count).toBe(1)
		expect(barriers.calls[0]?.[0]).toBe(barrier)
		await waitForCondition('the late run settled', () => refusals.count === 1)
		expect(refusals.calls[0]?.[0]).toMatchObject({ code: 'TRANSITION' })
		expect((await run).status).toBe('stopped')
	})

	it.for<['report' | 'pulse']>([['report'], ['pulse']])(
		'lapses a silent task after its window and re-arms the window on a `%s` call',
		async ([verb]) => {
			const silences = createRecorder<readonly []>()
			const readings = createRecorder<readonly [boolean]>()
			const workflow = createWorkflow(
				{
					id: 'quiet',
					name: 'Quiet',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'quiet' }] }],
				},
				{
					lifecycle: LIFECYCLE_FIXTURE,
					silence: 5,
					phases: { one: { tasks: { a: { on: { silence: () => silences.handler() } } } } },
				},
			)
			const task = requireValue(workflow.phase('one')?.task('a'))
			const runner = createWorkflowRunner({
				functions: {
					quiet: async (controller) => {
						await waitForCondition('the first window lapsed', () => silences.count === 1)
						readings.handler(task.silent)
						const committed =
							verb === 'report' ? controller.report({ note: 'alive' }).success : controller.pulse()
						expect(committed).toBe(true)
						readings.handler(task.silent)
						await waitForCondition('the second window lapsed', () => silences.count === 2)
						readings.handler(task.silent)
						return 'done'
					},
				},
			})
			const result = await runner.execute(workflow)
			expect(result.status).toBe('completed')
			expect(readings.calls).toStrictEqual([[true], [false], [true]])
			await runner.destroy()
		},
	)

	it('keeps the outcome of a handler that settled before a sibling bail aborts its task', async () => {
		const gate = createAbort()
		const starts = createRecorder<readonly []>()
		const runner = createWorkflowRunner({
			functions: {
				fail: async () => {
					starts.handler()
					await waitForAbort(gate.signal)
					throw new Error('broken')
				},
				pass: async () => {
					starts.handler()
					await waitForAbort(gate.signal)
					return 'built'
				},
			},
		})
		const run = runner.execute({
			id: 'photo',
			name: 'Photo finish',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [
						{ id: 'a', name: 'A', behavior: 'fail' },
						{ id: 'b', name: 'B', behavior: 'pass' },
					],
				},
			],
		})
		await waitForCondition('both attempts began', () => starts.count === 2)
		gate.abort()
		const result = await run
		const b = requireValue(result.workflow.phase('one')?.task('b'))
		expect([b.status, b.result?.result]).toStrictEqual([
			'completed',
			{ success: true, value: 'built' },
		])
		await runner.destroy()
	})

	it('records a deadline message for an attempt whose timeout expires', async () => {
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		const result = await runner.execute({
			id: 'deadline',
			name: 'Deadline',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'wait', name: 'Wait', behavior: 'hang', timeout: 5 }],
				},
			],
		})
		expect(result.results[0]?.result).toMatchObject({
			success: false,
			error: {
				origin: 'timeout',
				message: expect.stringMatching(/Attempt 1 .*passed its 5 ms deadline/u),
			},
		})
		await runner.destroy()
	})

	it('leases no resource and calls no handler while its task is paused', async () => {
		const created = createRecorder<readonly []>()
		const calls = createRecorder<readonly []>()
		const runner = createWorkflowRunner<string>({
			pool: {
				create: () => {
					created.handler()
					return 'socket'
				},
			},
			functions: {
				work: () => {
					calls.handler()
					return 'done'
				},
			},
		})
		const workflow = createWorkflow(
			{
				id: 'parked',
				name: 'Parked',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'work' }] }],
			},
			{ lifecycle: LIFECYCLE_FIXTURE },
		)
		const task = requireValue(workflow.phase('one')?.task('a'))
		task.pause()
		const launched = waitForEvent(
			(listener) => task.emitter.once('start', listener),
			'the attempt began',
		)
		const run = runner.execute(workflow)
		await launched
		// delay-control: absence window in which an ungated attempt would lease and call its handler.
		await waitForDelay(10)
		expect([created.count, calls.count]).toStrictEqual([0, 0])
		task.resume()
		expect((await run).status).toBe('completed')
		expect([created.count, calls.count]).toStrictEqual([1, 1])
		await runner.destroy()
	})

	it('rejects a run whose id another owner claimed with a `CLAIM` code and leaves the job row that owner left untouched', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		await expect(
			runner.execute({
				id: 'planted',
				name: 'Planted',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			}),
		).rejects.toMatchObject({ code: 'CLAIM' })
		await runner.destroy()
		expect([
			await storage.jobs.load(),
			(await storage.journal.load('planted')).map((entry) => entry.owner),
			calls.count,
		]).toStrictEqual([[{ id: 'planted', input: 'planted', attempts: 0 }], ['runner-a'], 0])
	})

	it('journals a durable run, caches its snapshot at the last entry, and rejects a second run of its stored id with a `CLAIM` code until its rows are removed', async () => {
		const storage = createInMemoryWorkflowStorage()
		const runners = ['runner-a', 'runner-b'].map((owner) =>
			createWorkflowRunner({
				storage,
				owner,
				now: () => 5,
				functions: { pass: (controller) => controller.task.id },
			}),
		)
		const result = await requireValue(runners[0]).execute(DURABLE_DEFINITION)
		const entries = await storage.journal.load('durable')
		const snapshot = await storage.snapshots.get('durable')
		expect([result.status, result.durable, result.fault]).toStrictEqual([
			'completed',
			true,
			undefined,
		])
		expect(
			entries.map((entry) => [entry.sequence, entry.event, entry.path.join('/'), entry.owner]),
		).toStrictEqual([
			[0, 'execute', '', 'runner-a'],
			[1, 'start', 'one/a', 'runner-a'],
			[2, 'complete', 'one/a', 'runner-a'],
			[3, 'start', 'two/b', 'runner-a'],
			[4, 'complete', 'two/b', 'runner-a'],
		])
		expect([snapshot?.sequence, snapshot?.status, await storage.jobs.load()]).toStrictEqual([
			4,
			'completed',
			[],
		])
		await expect(requireValue(runners[1]).execute(DURABLE_DEFINITION)).rejects.toMatchObject({
			code: 'CLAIM',
		})
		await expect(
			requireValue(runners[1]).execute(createWorkflow(DURABLE_DEFINITION)),
		).rejects.toMatchObject({
			code: 'CLAIM',
		})
		expect([
			(await storage.journal.load('durable')).length,
			await storage.jobs.load(),
		]).toStrictEqual([5, []])
		await storage.journal.remove('durable')
		await storage.snapshots.delete('durable')
		expect((await requireValue(runners[1]).execute(DURABLE_DEFINITION)).durable).toBe(true)
		await Promise.all(runners.map((runner) => runner.destroy()))
	})

	it('writes identical journals from two durable runs over one fixed clock and a recorded pacer', async () => {
		const yields = createRecorder<readonly []>()
		const storages = [createInMemoryWorkflowStorage(), createInMemoryWorkflowStorage()]
		const runners = storages.map((storage) =>
			createWorkflowRunner({
				storage,
				owner: 'runner-a',
				now: () => 1_000,
				pacer: {
					yield: () => {
						yields.handler()
						return Promise.resolve()
					},
					delay: () => Promise.resolve(),
				},
				functions: { pass: (controller) => controller.task.id },
			}),
		)
		await requireValue(runners[0]).execute(DURABLE_DEFINITION)
		await requireValue(runners[1]).execute(DURABLE_DEFINITION)
		const journals = await Promise.all(storages.map((storage) => storage.journal.load('durable')))
		expect(JSON.stringify(journals[0])).toBe(JSON.stringify(journals[1]))
		expect([journals[0]?.length, yields.count]).toStrictEqual([5, 2])
		expect(journals[0]?.every((entry) => entry.timestamp === 1_000)).toBe(true)
		await Promise.all(runners.map((runner) => runner.destroy()))
	})

	it('stops a run whose attempt `start` write fails before its handler runs, with an `attempt` fault and a `durable` field of the `false` value', async () => {
		const inner = createInMemoryWorkflowStorage()
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				journal: new ScriptedJournalStore(inner.journal, {
					refusal: FULL_DISK_ERROR,
					event: 'start',
				}),
			},
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		const result = await runner.execute(DURABLE_DEFINITION)
		expect([result.status, result.durable, result.fault, calls.count]).toStrictEqual([
			'stopped',
			false,
			{ checkpoint: 'attempt', message: FULL_DISK_ERROR.message, task: 'a', attempt: 1 },
			0,
		])
		expect((await inner.journal.load('durable')).map((entry) => entry.event)).toStrictEqual([
			'execute',
		])
		expect([await inner.snapshots.get('durable'), await inner.jobs.load()]).toStrictEqual([
			undefined,
			[],
		])
		await runner.destroy()
	})

	it('writes a settlement again after a retryable refusal and a read of its own claim, and completes durable', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: BUSY_ERROR,
			event: 'complete',
			limit: 1,
		})
		const runner = createWorkflowRunner({
			storage: { ...inner, journal },
			functions: { pass: () => 'passed' },
		})
		const result = await runner.execute(DURABLE_DEFINITION)
		const settlements = journal.saves.calls.filter(([entry]) => entry.event === 'complete')
		expect([result.status, result.durable, settlements.length, journal.loads.calls]).toStrictEqual([
			'completed',
			true,
			3,
			[['durable', 1]],
		])
		await runner.destroy()
	})

	it('stops a run whose settlement write fails before the next phase starts an attempt, with a `settlement` fault', async () => {
		const inner = createInMemoryWorkflowStorage()
		const calls = createRecorder<readonly [string]>()
		const tree = createWorkflow(DURABLE_DEFINITION)
		const next = requireValue(tree.phase('two')?.task('b'))
		const reached = createAbort()
		next.emitter.on('start', () => reached.abort())
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				// The refusal waits until task `b` starts, or past the phase handoff when the runner holds `b` back.
				journal: new ScriptedJournalStore(inner.journal, {
					refusal: FULL_DISK_ERROR,
					event: 'complete',
					delay: HANDOFF_WINDOW_MS,
					gate: reached.signal,
				}),
			},
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		const result = await runner.execute(tree)
		expect([result.status, result.durable, result.fault, calls.calls, next.attempts]).toStrictEqual(
			[
				'stopped',
				false,
				{ checkpoint: 'settlement', message: FULL_DISK_ERROR.message, task: 'a' },
				[['a']],
				0,
			],
		)
		await runner.destroy()
	})

	it('restores an outstanding run once, never runs a settled task again, fails a running task with no attempt left, and restarts one with an attempt left', async () => {
		const storage = createInMemoryWorkflowStorage()
		const crashed = createWorkflowRunner({
			storage,
			owner: 'runner-a',
			now: () => 1_000,
			functions: {
				pass: (controller) => controller.task.id,
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		onTestFinished(() => crashed.destroy())
		const tree = createWorkflow(RECOVER_DEFINITION, { now: () => 1_000 })
		const stale = crashed.execute(tree)
		await waitForCondition(
			'the crashed run journaled the `done` task completion and the `once` and `twice` task starts',
			async () => {
				const marks = (await storage.journal.load('recover')).map(
					(entry) => `${entry.event} ${entry.path.join('/')}`,
				)
				return ['complete build/done', 'start build/once', 'start build/twice'].every((mark) =>
					marks.includes(mark),
				)
			},
		)
		tree.phase('ship')?.add({ id: 'notify', name: 'Notify', behavior: 'pass' })
		await waitForCondition('the crashed run journaled the added task', async () =>
			(await storage.journal.load('recover')).some(
				(entry) => entry.event === 'add' && entry.path.join('/') === 'ship/notify',
			),
		)
		const opened = await storage.journal.load('recover')
		const handlerCalls = createRecorder<readonly [string, number]>()
		const restorer = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			now: () => 2_000,
			functions: {
				pass: (controller) => {
					handlerCalls.handler(controller.task.id, controller.attempt)
					return controller.task.id
				},
				hang: (controller) => {
					handlerCalls.handler(controller.task.id, controller.attempt)
					return 'resumed'
				},
			},
		})
		onTestFinished(() => restorer.destroy())
		const [result, ...others] = await restorer.restore()
		const recovered = requireValue(result)
		expect([others, recovered.status, recovered.durable, recovered.fault]).toStrictEqual([
			[],
			'completed',
			true,
			undefined,
		])
		expect(handlerCalls.calls).toStrictEqual([
			['twice', 2],
			['upload', 1],
			['notify', 1],
		])
		expect(
			recovered.results.map((entry) => [entry.task.id, entry.status, entry.timestamp]),
		).toStrictEqual([
			['done', 'completed', 1_000],
			['once', 'failed', 2_000],
			['twice', 'completed', 2_000],
			['upload', 'completed', 2_000],
			['notify', 'completed', 2_000],
		])
		// A store copy carries no prototype, so the verbatim check compares values, not prototypes.
		expect(recovered.results[0]).toEqual(tree.phase('build')?.task('done')?.result)
		expect(recovered.results[1]?.result).toMatchObject({ error: { origin: 'recovery' } })
		const journal = await storage.journal.load('recover')
		expect(journal.slice(0, opened.length)).toStrictEqual(opened)
		expect(
			journal
				.slice(opened.length, opened.length + 3)
				.map((entry) => [entry.event, entry.owner, entry.path.join('/')]),
		).toStrictEqual([
			['restore', 'runner-b', ''],
			['fail', 'runner-b', 'build/once'],
			['start', 'runner-b', 'build/twice'],
		])
		expect([
			(await storage.snapshots.get('recover'))?.sequence,
			await storage.jobs.load(),
		]).toStrictEqual([journal.at(-1)?.sequence, []])
		expect(await restorer.restore()).toStrictEqual([])
		await crashed.destroy()
		const lost = await stale
		expect([lost.durable, lost.fault?.message]).toStrictEqual([
			false,
			expect.stringContaining('is already stored'),
		])
		expect(await storage.journal.load('recover')).toStrictEqual(journal)
		await restorer.destroy()
	})

	it('settles the second of two runners that restore one run with an `initial` fault and a `durable` field of the `false` value', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const gate = createAbort()
		const owners = ['runner-b', 'runner-c']
		const runners = owners.map((owner) =>
			createWorkflowRunner({
				storage,
				owner,
				functions: {
					pass: async () => {
						await waitForAbort(gate.signal)
						return 'passed'
					},
				},
			}),
		)
		onTestFinished(async () => {
			gate.abort()
			await Promise.all(runners.map((runner) => runner.destroy()))
		})
		const outcomes = Promise.all(runners.map((runner) => runner.restore()))
		await waitForCondition('the winning restore journaled its attempt start', async () =>
			(await storage.journal.load('planted')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		gate.abort()
		const settled = await outcomes
		const results = settled.flat()
		expect(
			results.map((result) => [result.durable, result.fault?.checkpoint]).toSorted(),
		).toStrictEqual([
			[false, 'initial'],
			[true, undefined],
		])
		expect(results.map((result) => result.workflow.id)).toStrictEqual(['planted', 'planted'])
		const winner = owners.find((_owner, index) => settled[index]?.[0]?.durable === true)
		expect([
			(await storage.journal.load('planted'))
				.filter((entry) => entry.event === 'restore')
				.map((entry) => entry.owner),
			results.find((result) => result.durable === false)?.status,
		]).toStrictEqual([[requireValue(winner)], 'stopped'])
		await Promise.all(runners.map((runner) => runner.destroy()))
	})

	it.for(REFUSED_RECOVERIES)(
		'settles a recovered run with an `initial` fault and keeps its rows and its job for %s',
		async ([, entries, phrase, functions, prepare]) => {
			const storage = createInMemoryWorkflowStorage()
			await Promise.all(entries.map((entry) => storage.journal.save({ ...entry })))
			await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
			const runner = createWorkflowRunner({ storage, functions })
			await prepare(runner)
			const [first] = await runner.restore()
			const [second] = await runner.restore()
			expect([first?.durable, first?.fault?.checkpoint, first?.fault?.message]).toStrictEqual([
				false,
				'initial',
				expect.stringContaining(phrase),
			])
			expect(second?.fault).toStrictEqual(first?.fault)
			expect([
				(await storage.journal.load('planted')).length,
				(await storage.jobs.load()).length,
			]).toStrictEqual([entries.length, 1])
			await runner.destroy()
		},
	)

	it('settles a run with a sequence gap with an `initial` fault and still completes a sound run in the same `restore` call', async () => {
		const storage = createInMemoryWorkflowStorage()
		await Promise.all(
			[
				PLANTED_OPENING,
				PLANTED_START,
				{ ...PLANTED_COMPLETE, id: buildEntryId('planted', 3), sequence: 3 },
				SWEPT_OPENING,
			].map((entry) => storage.journal.save({ ...entry })),
		)
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		await storage.jobs.save({ id: 'swept', input: 'swept', attempts: 0 })
		const runner = createWorkflowRunner({ storage, functions: { pass: () => 'passed' } })
		onTestFinished(() => runner.destroy())
		const results = await runner.restore()
		expect(
			results.map((result) => [
				result.workflow.id,
				result.status,
				result.durable,
				result.fault?.checkpoint,
			]),
		).toStrictEqual([
			['planted', 'running', false, 'initial'],
			['swept', 'completed', true, undefined],
		])
		expect(results[0]?.fault?.message).toContain('it does not carry the expected sequence 2')
	})

	it('names the `execute` remedy in the refusal of a plain `execute` call for a behavior no registry names', async () => {
		const runner = createWorkflowRunner({ functions: { build: () => 'built' } })
		await expect(
			runner.execute({
				...SINGLE,
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] }],
			}),
		).rejects.toThrow(/names no registered behavior; name one of "build" or omit the field$/u)
		await runner.destroy()
	})

	it('restores a run paused, records the resume, and settles it after the resume', async () => {
		const storage = createInMemoryWorkflowStorage()
		const crashed = createWorkflowRunner({
			storage,
			owner: 'runner-a',
			functions: { pass: async (controller) => waitForAbort(controller.signal).then(() => 'late') },
		})
		onTestFinished(() => crashed.destroy())
		const tree = createWorkflow(DURABLE_DEFINITION)
		const stale = crashed.execute(tree)
		await waitForCondition('the first attempt started', async () =>
			(await storage.journal.load('durable')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		tree.pause()
		await waitForCondition('the pause stored', async () =>
			(await storage.journal.load('durable')).some(
				(entry) => entry.event === 'pause' && entry.path.length === 0,
			),
		)
		const started = createRecorder<readonly [WorkflowInterface]>()
		const restorer = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			on: { start: started.handler },
			functions: { pass: () => 'passed' },
		})
		onTestFinished(() => restorer.destroy())
		const restoring = restorer.restore()
		await waitForCondition('the recovered run started', () => started.count === 1)
		const recovered = requireValue(started.calls[0]?.[0])
		expect([recovered.paused, recovered.status]).toStrictEqual([true, 'running'])
		recovered.resume()
		const [result] = await restoring
		expect([result?.status, result?.durable]).toStrictEqual(['completed', true])
		expect((await storage.journal.load('durable')).map((entry) => entry.event)).toContain('resume')
		await crashed.destroy()
		await stale
		await restorer.destroy()
	})

	it('skips a run this runner holds in flight when the `restore` method is called during the `execute` method', async () => {
		const storage = createInMemoryWorkflowStorage()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			storage,
			functions: { pass: async () => waitForAbort(gate.signal).then(() => 'passed') },
		})
		onTestFinished(() => {
			gate.abort()
			return runner.destroy()
		})
		const run = runner.execute(DURABLE_DEFINITION)
		await waitForCondition(
			'the run saved its job',
			async () => (await storage.jobs.load()).length === 1,
		)
		expect(await runner.restore()).toStrictEqual([])
		gate.abort()
		expect((await run).durable).toBe(true)
		await runner.destroy()
	})

	it('settles its teardown barrier and every restored run without a raw error when the `destroy` method is called during the `restore` method', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const acquires = createRecorder<readonly []>()
		const releases = createRecorder<readonly []>()
		const runner = createWorkflowRunner<string>({
			storage,
			pool: {
				create: () => 'connection',
				on: { acquire: acquires.handler, release: releases.handler },
			},
			functions: {
				pass: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		onTestFinished(() => runner.destroy())
		const restoring = runner.restore()
		await waitForCondition('the restored attempt leased', () => acquires.count === 1)
		await runner.destroy()
		const results = await restoring
		expect(results.map((result) => [result.status, result.durable])).toStrictEqual([
			['stopped', true],
		])
		await waitForCondition(
			'the restored attempt returned its lease',
			() => releases.count === acquires.count,
		)
	})

	it('returns every lease a durable run acquires after an abort, a bail, a handler error, and a `destroy` call', async () => {
		const storage = createInMemoryWorkflowStorage()
		const acquires = createRecorder<readonly []>()
		const releases = createRecorder<readonly []>()
		const runner = createWorkflowRunner<string>({
			storage,
			pool: {
				create: () => 'connection',
				on: { acquire: acquires.handler, release: releases.handler },
			},
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				fail: () => {
					throw new Error('broken')
				},
			},
		})
		onTestFinished(() => runner.destroy())
		const caller = createAbort()
		const aborted = runner.execute(
			{
				...SINGLE,
				id: 'aborted',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			},
			{ signal: caller.signal },
		)
		await waitForCondition('the aborted attempt leased', () => acquires.count === 1)
		caller.abort('caller stop')
		const bailed = runner.execute({
			id: 'bailed',
			name: 'Bailed',
			bail: true,
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [
						{ id: 'a', name: 'A', behavior: 'hang' },
						{ id: 'b', name: 'B', behavior: 'fail' },
					],
				},
			],
		})
		const errored = runner.execute({
			id: 'errored',
			name: 'Errored',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'fail' }] }],
		})
		const settled = await Promise.all([aborted, bailed, errored])
		expect(settled.map((result) => [result.status, result.durable])).toStrictEqual([
			['stopped', true],
			['failed', true],
			['completed', true],
		])
		await waitForCondition(
			'the settled attempts returned their leases',
			() => releases.count === acquires.count,
		)
		const destroyed = runner.execute({
			...SINGLE,
			id: 'destroyed',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		})
		await waitForCondition('the last attempt leased', () => acquires.count === releases.count + 1)
		await runner.destroy()
		expect((await destroyed).status).toBe('stopped')
		await waitForCondition(
			'every attempt returned its lease',
			() => releases.count === acquires.count,
		)
	})

	it('leases no resource for an attempt whose `start` write fails', async () => {
		const inner = createInMemoryWorkflowStorage()
		const acquires = createRecorder<readonly []>()
		const releases = createRecorder<readonly []>()
		const runner = createWorkflowRunner<string>({
			storage: {
				...inner,
				journal: new ScriptedJournalStore(inner.journal, {
					refusal: FULL_DISK_ERROR,
					event: 'start',
				}),
			},
			pool: {
				create: () => 'connection',
				on: { acquire: acquires.handler, release: releases.handler },
			},
			functions: { pass: () => 'passed' },
		})
		const result = await runner.execute(DURABLE_DEFINITION)
		await runner.destroy()
		expect([result.status, acquires.count, releases.count]).toStrictEqual(['stopped', 0, 0])
	})

	it('returns the lease of an attempt whose settlement write fails', async () => {
		const inner = createInMemoryWorkflowStorage()
		const acquires = createRecorder<readonly []>()
		const releases = createRecorder<readonly []>()
		const runner = createWorkflowRunner<string>({
			storage: {
				...inner,
				journal: new ScriptedJournalStore(inner.journal, {
					refusal: FULL_DISK_ERROR,
					event: 'complete',
				}),
			},
			pool: {
				create: () => 'connection',
				on: { acquire: acquires.handler, release: releases.handler },
			},
			functions: { pass: () => 'passed' },
		})
		const result = await runner.execute(DURABLE_DEFINITION)
		await runner.destroy()
		expect([result.status, result.fault?.checkpoint, acquires.count, releases.count]).toStrictEqual(
			['stopped', 'settlement', 1, 1],
		)
	})

	it('skips the pending sibling of a failed task in a recovered bailing phase without calling its handler', async () => {
		const storage = createInMemoryWorkflowStorage()
		const hold = createAbort()
		const crashed = createWorkflowRunner({
			storage: {
				...storage,
				// The sweep's `skip` write waits until the case ends, so the run reads as crashed before it.
				journal: new ScriptedJournalStore(storage.journal, {
					refusal: FULL_DISK_ERROR,
					event: 'skip',
					gate: hold.signal,
				}),
			},
			owner: 'runner-a',
			functions: {
				fail: () => {
					throw new Error('broken')
				},
				pass: () => 'passed',
			},
		})
		onTestFinished(() => {
			hold.abort()
			return crashed.destroy()
		})
		const stale = crashed.execute(BAILING)
		await waitForCondition('the crashed run journaled the failure of `a`', async () =>
			(await storage.journal.load('bailing')).some(
				(entry) => entry.event === 'fail' && entry.path.join('/') === 'one/a',
			),
		)
		const calls = createRecorder<readonly [string]>()
		const restorer = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			functions: {
				fail: () => {
					throw new Error('broken')
				},
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		onTestFinished(() => restorer.destroy())
		const [result] = await restorer.restore()
		const recovered = requireValue(result)
		expect([
			recovered.status,
			recovered.durable,
			calls.count,
			requireValue(recovered.workflow.phase('one'))
				.tasks.tasks()
				.map((task) => task.status),
		]).toStrictEqual(['failed', true, 0, ['failed', 'skipped']])
		expect(
			(await storage.journal.load('bailing'))
				.slice(3)
				.map((entry) => [entry.event, entry.owner, entry.path.join('/')]),
		).toStrictEqual([
			['restore', 'runner-b', ''],
			['skip', 'runner-b', 'one/b'],
		])
		hold.abort()
		await stale
		await Promise.all([crashed.destroy(), restorer.destroy()])
	})

	it('claims a recovered tree that already reads terminal, caches its snapshot, removes its job, and resolves durable', async () => {
		const storage = createInMemoryWorkflowStorage()
		await Promise.all(
			[PLANTED_OPENING, PLANTED_START, PLANTED_FINAL].map((entry) =>
				storage.journal.save({ ...entry }),
			),
		)
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		const [result, ...others] = await runner.restore()
		expect([others, result?.status, result?.durable, result?.fault, calls.count]).toStrictEqual([
			[],
			'completed',
			true,
			undefined,
			0,
		])
		expect([
			(await storage.journal.load('planted')).map((entry) => [entry.sequence, entry.event]),
			(await storage.snapshots.get('planted'))?.sequence,
			await storage.jobs.load(),
		]).toStrictEqual([
			[
				[0, 'execute'],
				[1, 'start'],
				[2, 'complete'],
				[3, 'restore'],
			],
			3,
			[],
		])
		expect(await runner.restore()).toStrictEqual([])
		await runner.destroy()
	})

	it('settles a recovered terminal tree whose job removal fails with a `final` fault and a `durable` field of the `false` value', async () => {
		const inner = createInMemoryWorkflowStorage()
		await Promise.all(
			[PLANTED_OPENING, PLANTED_START, PLANTED_FINAL].map((entry) =>
				inner.journal.save({ ...entry }),
			),
		)
		await inner.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				jobs: {
					save: (job) => inner.jobs.save(job),
					load: () => inner.jobs.load(),
					remove: () => Promise.reject(FULL_DISK_ERROR),
					clear: () => inner.jobs.clear(),
				},
			},
			functions: { pass: () => 'passed' },
		})
		const [result] = await runner.restore()
		expect([
			result?.status,
			result?.durable,
			result?.fault,
			(await inner.snapshots.get('planted'))?.sequence,
			(await inner.jobs.load()).length,
		]).toStrictEqual([
			'completed',
			false,
			{ checkpoint: 'final', message: FULL_DISK_ERROR.message },
			3,
			1,
		])
		await runner.destroy()
	})

	it('emits no `start` event and saves no job for a run aborted while its opening claim is pending', async () => {
		const inner = createInMemoryWorkflowStorage()
		const gate = createAbort()
		const caller = createAbort()
		const saves = createRecorder<readonly [string]>()
		const started = createRecorder<readonly [WorkflowInterface]>()
		// The opening save stores at the gate and then refuses, so the writer reads its own claim.
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: FULL_DISK_ERROR,
			event: 'execute',
			stored: true,
			gate: gate.signal,
		})
		const runner = createWorkflowRunner({
			on: { start: started.handler },
			storage: {
				...inner,
				journal,
				jobs: {
					save: (job) => {
						saves.handler(job.id)
						return inner.jobs.save(job)
					},
					load: () => inner.jobs.load(),
					remove: (id) => inner.jobs.remove(id),
					clear: () => inner.jobs.clear(),
				},
			},
			functions: { pass: () => 'passed' },
		})
		const run = runner.execute(DURABLE_DEFINITION, { signal: caller.signal })
		await waitForCondition('the opening save arrived', () => journal.saves.count === 1)
		caller.abort('caller stop')
		gate.abort()
		const result = await run
		await runner.destroy()
		expect([result.status, result.durable, started.count, saves.calls]).toStrictEqual([
			'stopped',
			true,
			0,
			[],
		])
	})

	it.for(FORCED_STATUSES)(
		'journals a caller-forced %s, so the fold of its journal reads the status the run settles with',
		async ([, force, events]) => {
			const storage = createInMemoryWorkflowStorage()
			const runner = createWorkflowRunner({
				storage,
				functions: {
					hang: async (controller) => {
						await waitForAbort(controller.signal)
						throw controller.signal.reason
					},
				},
			})
			onTestFinished(() => runner.destroy())
			const tree = createWorkflow({
				...SINGLE,
				id: 'forced',
				phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
			})
			const run = runner.execute(tree)
			await waitForCondition('the attempt start stored', async () =>
				(await storage.journal.load('forced')).some(
					(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
				),
			)
			force(tree)
			const result = await run
			const [opening, ...rest] = await storage.journal.load('forced')
			const folded = rest.reduce<Result<WorkflowSnapshot, WorkflowError>>(
				(state, entry) =>
					state.success ? foldEntry(state.value, entry, LIFECYCLE_FIXTURE) : state,
				success({ ...requireValue(opening?.snapshot), sequence: 0 }),
			)
			expect([
				opening?.event,
				...rest.map((entry) => [entry.event, entry.path.join('/')]),
			]).toStrictEqual(events)
			expect(folded).toMatchObject({
				success: true,
				value: { status: result.status, phases: [{ status: tree.phase('one')?.status }] },
			})
			expect((await storage.snapshots.get('forced'))?.status).toBe(result.status)
			await runner.destroy()
		},
	)

	it.for<['stop' | 'skip', 'stopped' | 'skipped']>([
		['skip', 'skipped'],
		['stop', 'stopped'],
	])(
		'journals one entry for a caller-forced task %s, which a restoring runner folds without calling the handler of that task',
		async ([event, status]) => {
			const storage = createInMemoryWorkflowStorage()
			const calls = createRecorder<readonly [string]>()
			const crashed = createWorkflowRunner({
				storage,
				owner: 'runner-a',
				functions: {
					hang: async (controller) => {
						await waitForAbort(controller.signal)
						throw controller.signal.reason
					},
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
				},
			})
			onTestFinished(() => crashed.destroy())
			const tree = createWorkflow(QUEUED)
			const stale = crashed.execute(tree)
			await waitForCondition('the attempt start of task `a` stored', async () =>
				(await storage.journal.load('queued')).some(
					(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
				),
			)
			requireValue(tree.phase('one')?.task('b'))[event]()
			await waitForCondition('the forced entry of task `b` stored', async () =>
				(await storage.journal.load('queued')).some((entry) => entry.path.join('/') === 'one/b'),
			)
			const restorer = createWorkflowRunner({
				storage,
				owner: 'runner-b',
				functions: {
					hang: (controller) => {
						calls.handler(controller.task.id)
						return 'resumed'
					},
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
				},
			})
			onTestFinished(() => restorer.destroy())
			const [result] = await restorer.restore()
			expect([
				calls.calls,
				result?.workflow
					.phase('one')
					?.tasks.tasks()
					.map((task) => task.status),
				(await storage.journal.load('queued'))
					.filter((entry) => entry.path.join('/') === 'one/b')
					.map((entry) => [entry.event, entry.owner, entry.rule]),
			]).toStrictEqual([[], ['failed', status], [[event, 'runner-a', undefined]]])
			await crashed.destroy()
			await stale
			await restorer.destroy()
		},
	)

	it.for<
		[
			string,
			string,
			'skipped' | 'stopped',
			ReadonlyArray<readonly [string, string | undefined, string]>,
			readonly string[],
			(tree: WorkflowInterface) => void,
		]
	>([
		[
			'skip of task `b`',
			'b',
			'skipped',
			[['skip', undefined, 'change']],
			[],
			(tree) => requireValue(tree.phase('one')?.task('b')).skip(),
		],
		[
			'stop of task `b`',
			'b',
			'stopped',
			[['stop', undefined, 'change']],
			[],
			(tree) => requireValue(tree.phase('one')?.task('b')).stop(),
		],
		[
			'skip of a task an `add` edit appended',
			'd',
			'skipped',
			[
				['add', undefined, 'change'],
				['skip', undefined, 'change'],
			],
			['b'],
			(tree) => {
				tree.phase('one')?.add({ id: 'd', name: 'D', behavior: 'pass' })
				requireValue(tree.phase('one')?.task('d')).skip()
			},
		],
	])(
		'journals a caller-forced %s before its phase starts, which a restoring runner folds without calling the handler of that task',
		async ([, id, status, entries, handled, force]) => {
			const storage = createInMemoryWorkflowStorage()
			const gate = createAbort()
			const crashed = createWorkflowRunner({
				storage,
				owner: 'runner-a',
				functions: {
					hold: async () => {
						await waitForAbort(gate.signal)
						return 'held'
					},
					pass: () => 'passed',
					hang: async (controller) => {
						await waitForAbort(controller.signal)
						throw controller.signal.reason
					},
				},
			})
			onTestFinished(() => {
				gate.abort()
				return crashed.destroy()
			})
			const tree = createWorkflow(BLOCKED)
			const stale = crashed.execute(tree)
			await waitForCondition('the attempt start of task `z` stored', async () =>
				(await storage.journal.load('blocked')).some(
					(entry) => entry.event === 'start' && entry.path.join('/') === 'zero/z',
				),
			)
			force(tree)
			await waitForCondition(`the forced entry of task ${id} stored`, async () =>
				(await storage.journal.load('blocked')).some(
					(entry) => entry.path.join('/') === `one/${id}` && entry.event !== 'add',
				),
			)
			// The crash lands after phase `zero` settles, while task `a` holds phase `one`.
			gate.abort()
			await waitForCondition('the attempt start of task `a` stored', async () =>
				(await storage.journal.load('blocked')).some(
					(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
				),
			)
			const calls = createRecorder<readonly [string]>()
			const restorer = createWorkflowRunner({
				storage,
				owner: 'runner-b',
				functions: {
					hold: (controller) => {
						calls.handler(controller.task.id)
						return 'held'
					},
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
					hang: (controller) => {
						calls.handler(controller.task.id)
						return 'resumed'
					},
				},
			})
			onTestFinished(() => restorer.destroy())
			const [result] = await restorer.restore()
			expect([
				result?.durable,
				result?.workflow.phase('one')?.task(id)?.status,
				calls.calls.flat().toSorted(),
				(await storage.journal.load('blocked'))
					.filter((entry) => entry.path.join('/') === `one/${id}`)
					.map((entry) => [entry.event, entry.rule, inferCheckpoint(entry)]),
			]).toStrictEqual([true, status, handled, entries])
			await crashed.destroy()
			await stale
			await restorer.destroy()
		},
	)

	it.for<['stop' | 'skip', 'stopped' | 'skipped']>([
		['skip', 'skipped'],
		['stop', 'stopped'],
	])(
		'resumes and settles a run whose caller-forced task %s in an unstarted phase was journaled while the earlier phase still blocked the run',
		async ([event, status]) => {
			const storage = createInMemoryWorkflowStorage()
			const gate = createAbort()
			const crashed = createWorkflowRunner({
				storage,
				owner: 'runner-a',
				functions: {
					hold: async () => {
						await waitForAbort(gate.signal)
						return 'held'
					},
					pass: () => 'passed',
					hang: async (controller) => {
						await waitForAbort(controller.signal)
						throw controller.signal.reason
					},
				},
			})
			onTestFinished(() => {
				gate.abort()
				return crashed.destroy()
			})
			const tree = createWorkflow(BLOCKED)
			const stale = crashed.execute(tree)
			await waitForCondition('the attempt start of task `z` stored', async () =>
				(await storage.journal.load('blocked')).some(
					(entry) => entry.event === 'start' && entry.path.join('/') === 'zero/z',
				),
			)
			requireValue(tree.phase('one')?.task('b'))[event]()
			await waitForCondition('the forced entry of task `b` stored', async () =>
				(await storage.journal.load('blocked')).some((entry) => entry.path.join('/') === 'one/b'),
			)
			const calls = createRecorder<readonly [string]>()
			const restorer = createWorkflowRunner({
				storage,
				owner: 'runner-b',
				functions: {
					hold: (controller) => {
						calls.handler(controller.task.id)
						return 'held'
					},
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
					hang: (controller) => {
						calls.handler(controller.task.id)
						return 'resumed'
					},
				},
			})
			onTestFinished(() => restorer.destroy())
			const [result, ...others] = await restorer.restore()
			expect([
				others,
				result?.durable,
				result?.workflow.phases
					.phases()
					.map((phase) => phase.tasks.tasks().map((task) => [task.id, task.status])),
				calls.calls,
			]).toStrictEqual([
				[],
				true,
				[
					[['z', 'failed']],
					[
						['a', 'completed'],
						['b', status],
					],
				],
				[['a']],
			])
			await crashed.destroy()
			await stale
			await restorer.destroy()
		},
	)

	it.for<
		[
			string,
			'stop' | 'skip',
			readonly string[],
			'stopped' | 'skipped',
			ReadonlyArray<readonly [string]>,
		]
	>([
		['phase skip', 'skip', ['one'], 'skipped', [['b']]],
		['phase stop', 'stop', ['one'], 'stopped', [['b']]],
		['workflow skip', 'skip', [], 'stopped', []],
		['workflow stop', 'stop', [], 'stopped', []],
	])(
		'stops a recovered running task under a %s the caller forced, never failing it with the `recovery` origin',
		async ([, event, path, status, handled]) => {
			const storage = createInMemoryWorkflowStorage()
			await storage.journal.save({ ...SWEPT_OPENING })
			await storage.journal.save({ ...SWEPT_START })
			await storage.journal.save({
				id: buildEntryId('swept', 2),
				run: 'swept',
				sequence: 2,
				event,
				owner: 'runner-a',
				timestamp: 3,
				path,
			})
			await storage.jobs.save({ id: 'swept', input: 'swept', attempts: 0 })
			const calls = createRecorder<readonly [string]>()
			const restorer = createWorkflowRunner({
				storage,
				owner: 'runner-b',
				functions: {
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
				},
			})
			onTestFinished(() => restorer.destroy())
			const [result] = await restorer.restore()
			const task = result?.workflow.phase('one')?.task('a')
			expect([
				result?.durable,
				result?.workflow.phase('one')?.status,
				task?.status,
				task?.result,
				calls.calls,
				(await storage.journal.load('swept'))
					.filter((entry) => entry.owner === 'runner-b' && entry.path.join('/') === 'one/a')
					.map((entry) => entry.event),
			]).toStrictEqual([true, status, 'stopped', undefined, handled, ['stop']])
			await restorer.destroy()
		},
	)

	it.for<['stop' | 'skip', 'stopped' | 'skipped']>([
		['skip', 'skipped'],
		['stop', 'stopped'],
	])(
		'journals one entry for a caller-forced phase %s before the phase starts, which a restoring runner folds as forced without calling a handler of that phase',
		async ([event, status]) => {
			const storage = createInMemoryWorkflowStorage()
			const gate = createAbort()
			const crashed = createWorkflowRunner({
				storage,
				owner: 'runner-a',
				functions: {
					hold: async () => {
						await waitForAbort(gate.signal)
						return 'held'
					},
					pass: () => 'passed',
					hang: async (controller) => {
						await waitForAbort(controller.signal)
						throw controller.signal.reason
					},
				},
			})
			onTestFinished(() => {
				gate.abort()
				return crashed.destroy()
			})
			const tree = createWorkflow(BLOCKED)
			const stale = crashed.execute(tree)
			await waitForCondition('the attempt start of task `z` stored', async () =>
				(await storage.journal.load('blocked')).some(
					(entry) => entry.event === 'start' && entry.path.join('/') === 'zero/z',
				),
			)
			requireValue(tree.phase('one'))[event]()
			await waitForCondition('the forced entry of phase `one` stored', async () =>
				(await storage.journal.load('blocked')).some((entry) => entry.path.join('/') === 'one'),
			)
			const calls = createRecorder<readonly [string]>()
			const restorer = createWorkflowRunner({
				storage,
				owner: 'runner-b',
				functions: {
					hold: (controller) => {
						calls.handler(controller.task.id)
						return 'held'
					},
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
					hang: (controller) => {
						calls.handler(controller.task.id)
						return 'resumed'
					},
				},
			})
			onTestFinished(() => restorer.destroy())
			const [result] = await restorer.restore()
			const phase = result?.workflow.phase('one')
			expect([
				result?.durable,
				phase?.snapshot().override,
				phase?.tasks.tasks().map((task) => task.status),
				calls.calls,
				(await storage.journal.load('blocked'))
					.filter((entry) => entry.path[0] === 'one')
					.map((entry) => [entry.event, entry.path.join('/'), entry.owner, inferCheckpoint(entry)]),
			]).toStrictEqual([
				true,
				status,
				[status, status],
				[],
				[
					[event, 'one', 'runner-a', 'change'],
					[event, 'one/a', 'runner-b', 'settlement'],
					[event, 'one/b', 'runner-b', 'settlement'],
				],
			])
			await crashed.destroy()
			await stale
			await restorer.destroy()
		},
	)

	it('journals one `skip` entry, carrying its rule, for a phase with no task that the runner skips', async () => {
		const storage = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({ storage, functions: { pass: () => 'passed' } })
		onTestFinished(() => runner.destroy())
		const result = await runner.execute({
			id: 'sparse',
			name: 'Sparse',
			phases: [
				{ id: 'empty', name: 'Empty', tasks: [] },
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'pass' }] },
			],
		})
		expect([
			result.status,
			(await storage.journal.load('sparse'))
				.filter((entry) => entry.path.join('/') === 'empty')
				.map((entry) => [entry.event, entry.rule]),
		]).toStrictEqual(['completed', [['skip', 'taskLifecycle-4']]])
		await runner.destroy()
	})

	it('refuses by rule `runAdmission-2` a caller-built tree whose task the caller stopped before any run, while the `Workflow` constructor accepts its snapshot', async () => {
		const runner = createWorkflowRunner({
			functions: { hold: () => 'held', hang: () => 'hung', pass: () => 'passed' },
		})
		onTestFinished(() => runner.destroy())
		const tree = createWorkflow(BLOCKED)
		requireValue(tree.phase('one')?.task('b')).stop()
		await expect(runner.execute(tree)).rejects.toMatchObject({
			code: 'TRANSITION',
			context: { workflow: 'blocked', rule: 'runAdmission-2', tree: 'running' },
		})
		const rebuilt = new Workflow(tree.snapshot(), { lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		expect(rebuilt.phases.phases().map((phase) => phase.status)).toStrictEqual([
			'pending',
			'running',
		])
		await runner.destroy()
	})

	it('journals the forced entries of a caller `destroy` call, which a restoring runner folds into a terminal tree and finalizes', async () => {
		const inner = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({
			// The job removal fails, so the job outlives the settled run as it does after a crash.
			storage: {
				...inner,
				jobs: {
					save: (job) => inner.jobs.save(job),
					load: () => inner.jobs.load(),
					remove: () => Promise.reject(FULL_DISK_ERROR),
					clear: () => inner.jobs.clear(),
				},
			},
			owner: 'runner-a',
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				pass: () => 'passed',
			},
		})
		const tree = createWorkflow(QUEUED)
		const run = runner.execute(tree)
		await waitForCondition('the attempt start of task `a` stored', async () =>
			(await inner.journal.load('queued')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		tree.destroy()
		const settled = await run
		expect([settled.status, settled.fault?.checkpoint]).toStrictEqual(['stopped', 'final'])
		expect(
			(await inner.journal.load('queued')).map((entry) => [
				entry.event,
				entry.path.join('/'),
				entry.rule,
			]),
		).toStrictEqual([
			['execute', '', undefined],
			['start', 'one/a', expect.any(String)],
			['stop', '', undefined],
			['stop', 'one', undefined],
			['stop', 'one/a', undefined],
			['stop', 'one/b', undefined],
		])
		await expect(runner.destroy()).rejects.toMatchObject({ code: 'STORAGE' })
		const calls = createRecorder<readonly [string]>()
		const restorer = createWorkflowRunner({
			storage: inner,
			owner: 'runner-b',
			functions: {
				hang: (controller) => {
					calls.handler(controller.task.id)
					return 'resumed'
				},
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		onTestFinished(() => restorer.destroy())
		const [result] = await restorer.restore()
		expect([
			result?.status,
			result?.durable,
			result?.workflow
				.phase('one')
				?.tasks.tasks()
				.map((task) => task.status),
			calls.count,
			(await inner.journal.load('queued')).at(-1)?.event,
			(await inner.snapshots.get('queued'))?.status,
			await inner.jobs.load(),
		]).toStrictEqual(['stopped', true, ['stopped', 'stopped'], 0, 'restore', 'stopped', []])
		await restorer.destroy()
	})

	it('settles a run whose caller-forced task `skip` entry fails to store with a `change` fault naming the task', async () => {
		const inner = createInMemoryWorkflowStorage()
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				journal: new ScriptedJournalStore(inner.journal, {
					refusal: FULL_DISK_ERROR,
					event: 'skip',
				}),
			},
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		onTestFinished(() => runner.destroy())
		const tree = createWorkflow(QUEUED)
		const run = runner.execute(tree)
		await waitForCondition('the attempt start of task `a` stored', async () =>
			(await inner.journal.load('queued')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		requireValue(tree.phase('one')?.task('b')).skip()
		const result = await run
		expect([result.status, result.durable, result.fault, calls.count]).toStrictEqual([
			'stopped',
			false,
			{ checkpoint: 'change', message: FULL_DISK_ERROR.message, task: 'b' },
			0,
		])
		await runner.destroy()
	})

	it('rejects a `restore` call with the `RESTORE` error of the first tree the `Workflow` constructor refuses, before the run of an earlier job starts', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		// The cache row passes the snapshot guard, which checks the shape only, but records a status its pending task does not derive.
		const incoherent: WorkflowSnapshot = {
			...definitionToSnapshot({ ...SINGLE, id: 'incoherent' }, 1),
			status: 'running',
			sequence: 0,
		}
		await storage.snapshots.set(incoherent)
		await storage.jobs.save({ id: 'incoherent', input: 'incoherent', attempts: 0 })
		const calls = createRecorder<readonly [string]>()
		const restorer = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		onTestFinished(() => restorer.destroy())
		await expect(restorer.restore()).rejects.toMatchObject({
			code: 'RESTORE',
			context: { workflow: 'incoherent' },
		})
		// The teardown barrier awaits every adopted run, so the rows read after it hold each write a started run made.
		await restorer.destroy()
		expect([
			calls.count,
			(await storage.journal.load('planted')).map((entry) => entry.event),
			await storage.journal.load('incoherent'),
			(await storage.jobs.load()).map((job) => job.input),
		]).toStrictEqual([0, ['execute'], [], ['planted', 'incoherent']])
		// A store copy carries no prototype, so the kept row compares by value.
		expect(await storage.snapshots.get('incoherent')).toEqual(incoherent)
	})

	it('settles a run whose job removal fails under the `destroy` method with a `final` fault and a `durable` field of the `false` value', async () => {
		const inner = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				jobs: {
					save: (job) => inner.jobs.save(job),
					load: () => inner.jobs.load(),
					remove: () => Promise.reject(FULL_DISK_ERROR),
					clear: () => inner.jobs.clear(),
				},
			},
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		const run = runner.execute({
			...SINGLE,
			id: 'destroyed',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		})
		await waitForCondition('the attempt start stored', async () =>
			(await inner.journal.load('destroyed')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		const teardown = settle(() => runner.destroy())
		const result = await run
		expect([
			result.status,
			result.durable,
			result.fault?.checkpoint,
			(await inner.snapshots.get('destroyed'))?.status,
			(await inner.jobs.load()).length,
		]).toStrictEqual(['stopped', false, 'final', 'stopped', 1])
		expect(await teardown).toMatchObject({ success: false, error: { code: 'STORAGE' } })
	})

	it('emits the `start` and `finish` events for a recovered tree that already reads terminal', async () => {
		const storage = createInMemoryWorkflowStorage()
		await Promise.all(
			[PLANTED_OPENING, PLANTED_START, PLANTED_FINAL].map((entry) =>
				storage.journal.save({ ...entry }),
			),
		)
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const started = createRecorder<readonly [WorkflowInterface]>()
		const finished = createRecorder<readonly [WorkflowResult]>()
		const runner = createWorkflowRunner({
			storage,
			on: { start: started.handler, finish: finished.handler },
			functions: { pass: () => 'passed' },
		})
		onTestFinished(() => runner.destroy())
		const [result] = await runner.restore()
		expect([started.calls, finished.calls]).toStrictEqual([[[result?.workflow]], [[result]]])
		expect(result?.status).toBe('completed')
		await runner.destroy()
	})

	it('rejects a `restore` call with a `RESTORE` error naming the first run in job order whose rows hold no snapshot to replay from, before any run starts', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'orphan', input: 'orphan', attempts: 0 })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		await storage.jobs.save({ id: 'stray', input: 'stray', attempts: 0 })
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage,
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		await expect(runner.restore()).rejects.toMatchObject({
			code: 'RESTORE',
			context: { workflow: 'orphan' },
		})
		expect([
			calls.count,
			(await storage.journal.load('planted')).map((entry) => entry.event),
			(await storage.jobs.load()).length,
		]).toStrictEqual([0, ['execute'], 3])
		await runner.destroy()
	})

	it('rejects a `restore` call with a `STORAGE` error when the job store cannot be read', async () => {
		const inner = createInMemoryWorkflowStorage()
		const failure = new Error('disk full')
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				jobs: {
					save: (job) => inner.jobs.save(job),
					load: () => Promise.reject(failure),
					remove: (id) => inner.jobs.remove(id),
					clear: () => inner.jobs.clear(),
				},
			},
			functions: { pass: () => 'passed' },
		})
		await expect(runner.restore()).rejects.toMatchObject({
			code: 'STORAGE',
			cause: failure,
			context: { operation: 'load' },
		})
		await runner.destroy()
	})

	it.for<[string, 'get' | 'load', (inner: WorkflowStorage, failure: Error) => WorkflowStorage]>([
		[
			'snapshot cache',
			'get',
			(inner, failure) => ({
				...inner,
				snapshots: {
					get: (id) => (id === 'planted' ? inner.snapshots.get(id) : Promise.reject(failure)),
					set: (snapshot) => inner.snapshots.set(snapshot),
					delete: (id) => inner.snapshots.delete(id),
				},
			}),
		],
		[
			'journal',
			'load',
			(inner, failure) => ({
				...inner,
				journal: {
					save: (entry) => inner.journal.save(entry),
					load: (run, after) =>
						run === 'planted' ? inner.journal.load(run, after) : Promise.reject(failure),
					remove: (run) => inner.journal.remove(run),
					clear: () => inner.journal.clear(),
				},
			}),
		],
	])(
		'rejects a `restore` call with a `STORAGE` error before any run starts when the %s of a later job cannot be read',
		async ([, operation, wrap]) => {
			const inner = createInMemoryWorkflowStorage()
			const failure = new Error('disk full')
			await inner.journal.save({ ...PLANTED_OPENING })
			await inner.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
			await inner.jobs.save({ id: 'unreadable', input: 'unreadable', attempts: 0 })
			await inner.jobs.save({ id: 'unopened', input: 'unopened', attempts: 0 })
			const calls = createRecorder<readonly [string]>()
			const runner = createWorkflowRunner({
				storage: wrap(inner, failure),
				functions: {
					pass: (controller) => {
						calls.handler(controller.task.id)
						return 'passed'
					},
				},
			})
			await expect(runner.restore()).rejects.toMatchObject({
				code: 'STORAGE',
				cause: failure,
				context: { operation, id: 'unreadable' },
			})
			expect([
				calls.count,
				(await inner.journal.load('planted')).map((entry) => entry.event),
				(await inner.jobs.load()).length,
			]).toStrictEqual([0, ['execute'], 3])
			await runner.destroy()
		},
	)

	it('replays only the journal entries after a stored snapshot cache', async () => {
		const inner = createInMemoryWorkflowStorage()
		// The `complete` entry at sequence 1 refuses to replay, so a replay that starts before the cache settles faulted.
		await inner.journal.save({ ...PLANTED_OPENING })
		await inner.journal.save({ ...PLANTED_COMPLETE })
		await inner.snapshots.set({ ...requireValue(PLANTED_OPENING.snapshot), sequence: 1 })
		await inner.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const journal = new ScriptedJournalStore(inner.journal, {})
		const runner = createWorkflowRunner({
			storage: { ...inner, journal },
			owner: 'runner-b',
			functions: { pass: () => 'passed' },
		})
		const [result] = await runner.restore()
		expect([result?.status, result?.durable, result?.fault]).toStrictEqual([
			'completed',
			true,
			undefined,
		])
		expect(journal.loads.calls).toStrictEqual([['planted', 1]])
		expect(
			(await inner.journal.load('planted')).map((entry) => [entry.sequence, entry.event]),
		).toStrictEqual([
			[0, 'execute'],
			[1, 'complete'],
			[2, 'restore'],
			[3, 'start'],
			[4, 'complete'],
		])
		await runner.destroy()
	})

	it('stores the final snapshot of an in-flight run before the `destroy` method removes its job', async () => {
		const inner = createInMemoryWorkflowStorage()
		const order = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				snapshots: {
					get: (id) => inner.snapshots.get(id),
					set: (snapshot) => {
						order.handler('set')
						return inner.snapshots.set(snapshot)
					},
					delete: (id) => inner.snapshots.delete(id),
				},
				jobs: {
					save: (job) => inner.jobs.save(job),
					load: () => inner.jobs.load(),
					remove: (id) => {
						order.handler('remove')
						return inner.jobs.remove(id)
					},
					clear: () => {
						order.handler('clear')
						return inner.jobs.clear()
					},
				},
			},
			functions: {
				hang: async (controller) => {
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
			},
		})
		onTestFinished(() => runner.destroy())
		const run = runner.execute({
			...SINGLE,
			id: 'destroyed',
			phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hang' }] }],
		})
		await waitForCondition('the attempt start stored', async () =>
			(await inner.journal.load('destroyed')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		await runner.destroy()
		const result = await run
		expect([result.status, result.durable, order.calls.flat()]).toStrictEqual([
			'stopped',
			true,
			['set', 'remove'],
		])
	})

	it('settles a run whose job removal fails with a `final` fault and a `durable` field of the `false` value', async () => {
		const inner = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				jobs: {
					save: (job) => inner.jobs.save(job),
					load: () => inner.jobs.load(),
					remove: () => Promise.reject(FULL_DISK_ERROR),
					clear: () => inner.jobs.clear(),
				},
			},
			functions: { pass: () => 'passed' },
		})
		const result = await runner.execute(DURABLE_DEFINITION)
		const jobs = await inner.jobs.load()
		expect([result.status, result.durable, result.fault?.checkpoint, jobs.length]).toStrictEqual([
			'completed',
			false,
			'final',
			1,
		])
		await expect(runner.destroy()).rejects.toMatchObject({ code: 'STORAGE' })
	})

	it('adopts a stored run once across two concurrent `restore` calls on one runner and settles the other call with an `initial` fault', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage,
			owner: 'runner-b',
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		onTestFinished(() => runner.destroy())
		const settled = await Promise.all([runner.restore(), runner.restore()])
		const results = settled.flat()
		expect(
			results.map((result) => [result.durable, result.status, result.fault?.checkpoint]).toSorted(),
		).toStrictEqual([
			[false, 'pending', 'initial'],
			[true, 'completed', undefined],
		])
		expect([settled.map((list) => list.length), calls.calls]).toStrictEqual([[1, 1], [['a']]])
		expect(
			(await storage.journal.load('planted'))
				.filter((entry) => entry.event === 'restore')
				.map((entry) => entry.owner),
		).toStrictEqual(['runner-b'])
		await runner.destroy()
	})

	it('settles each run a `restore` call reads with an `initial` fault, calls no handler, and keeps its rows when the `destroy` method is called before the reads settle', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save({ ...PLANTED_OPENING })
		await storage.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			storage,
			functions: {
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		const restoring = runner.restore()
		const teardown = runner.destroy()
		const results = await restoring
		await teardown
		expect(
			results.map((result) => [result.durable, result.fault?.checkpoint, result.fault?.message]),
		).toStrictEqual([
			[
				false,
				'initial',
				expect.stringContaining(
					'call the restore method on a runner whose destroy method was not called',
				),
			],
		])
		expect([
			calls.count,
			(await storage.journal.load('planted')).map((entry) => entry.event),
			(await storage.jobs.load()).length,
		]).toStrictEqual([0, ['execute'], 1])
	})

	it('fails a bailing phase of three tasks, stops its running sibling, and skips its queued sibling without calling its handler', async () => {
		const entered = createAbort()
		const calls = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			functions: {
				hang: async (controller) => {
					entered.abort()
					await waitForAbort(controller.signal)
					throw controller.signal.reason
				},
				fail: async () => {
					await waitForAbort(entered.signal)
					throw new Error('compile broke')
				},
				pass: (controller) => {
					calls.handler(controller.task.id)
					return 'passed'
				},
			},
		})
		const result = await runner.execute({
			id: 'bailing',
			name: 'Bailing',
			phases: [
				{
					id: 'one',
					name: 'One',
					bail: true,
					concurrency: 2,
					tasks: [
						{ id: 'a', name: 'A', behavior: 'hang' },
						{ id: 'b', name: 'B', behavior: 'fail' },
						{ id: 'c', name: 'C', behavior: 'pass' },
					],
				},
			],
		})
		const phase = requireValue(result.workflow.phase('one'))
		expect([
			result.status,
			phase.status,
			phase.tasks.tasks().map((task) => [task.id, task.status, task.attempts]),
			calls.count,
		]).toStrictEqual([
			'failed',
			'failed',
			[
				['a', 'stopped', 1],
				['b', 'failed', 1],
				['c', 'skipped', 0],
			],
			0,
		])
		await runner.destroy()
	})

	it('journals no forced status of a phase or its task after the phase is removed from the running tree', async () => {
		const storage = createInMemoryWorkflowStorage()
		const gate = createAbort()
		const runner = createWorkflowRunner({
			storage,
			functions: {
				hold: async () => {
					await waitForAbort(gate.signal)
					return 'held'
				},
				pass: () => 'passed',
			},
		})
		onTestFinished(() => {
			gate.abort()
			return runner.destroy()
		})
		const tree = createWorkflow({
			id: 'removed',
			name: 'Removed',
			phases: [
				{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'hold' }] },
				{
					id: 'two',
					name: 'Two',
					tasks: [
						{ id: 'b', name: 'B', behavior: 'pass' },
						{ id: 'c', name: 'C', behavior: 'pass' },
					],
				},
			],
		})
		const run = runner.execute(tree)
		await waitForCondition('the held attempt start stored', async () =>
			(await storage.journal.load('removed')).some(
				(entry) => entry.event === 'start' && entry.path.join('/') === 'one/a',
			),
		)
		const removed = tree.remove('two')
		const phase = removed.success ? removed.value : undefined
		phase?.task('b')?.stop()
		phase?.skip()
		gate.abort()
		const result = await run
		expect([
			result.status,
			result.durable,
			phase?.status,
			phase?.tasks.tasks().map((task) => task.status),
			(await storage.journal.load('removed')).map((entry) => [entry.event, entry.path.join('/')]),
		]).toStrictEqual([
			'completed',
			true,
			'skipped',
			['stopped', 'pending'],
			[
				['execute', ''],
				['start', 'one/a'],
				['remove', 'two'],
				['complete', 'one/a'],
			],
		])
		await runner.destroy()
	})

	it('commits one `start` entry per attempt and one settlement entry for the final attempt of a task that fails once and then succeeds', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {})
		const runner = createWorkflowRunner({
			storage: { ...inner, journal },
			functions: {
				flaky: (controller) => {
					if (controller.attempt === 1) throw new Error('flaked')
					return 'passed'
				},
			},
		})
		const result = await runner.execute({
			id: 'flaky',
			name: 'Flaky',
			phases: [
				{
					id: 'one',
					name: 'One',
					tasks: [{ id: 'a', name: 'A', behavior: 'flaky', retries: 1 }],
				},
			],
		})
		const commits = journal.saves.calls
			.filter(([entry]) => entry.path.join('/') === 'one/a')
			.map(([entry]) => entry.event)
		expect([
			result.status,
			result.durable,
			result.workflow.phase('one')?.task('a')?.attempts,
			commits,
		]).toStrictEqual(['completed', true, 2, ['start', 'start', 'complete']])
		expect(
			journal.saves.calls
				.filter(([entry]) => entry.event === 'start')
				.map(([entry]) => entry.attempt),
		).toStrictEqual([1, 2])
		await runner.destroy()
	})

	it('reads one snapshot cache and one journal for each run during a `restore` call', async () => {
		const inner = createInMemoryWorkflowStorage()
		const second: WorkflowEntry = {
			...PLANTED_OPENING,
			id: buildEntryId('second', 0),
			run: 'second',
			snapshot: { ...requireValue(PLANTED_OPENING.snapshot), id: 'second', name: 'Second' },
		}
		await inner.journal.save({ ...PLANTED_OPENING })
		await inner.journal.save(second)
		await inner.jobs.save({ id: 'planted', input: 'planted', attempts: 0 })
		await inner.jobs.save({ id: 'second', input: 'second', attempts: 0 })
		const gets = createRecorder<readonly [string]>()
		const journal = new ScriptedJournalStore(inner.journal, {})
		const runner = createWorkflowRunner({
			storage: {
				...inner,
				journal,
				snapshots: {
					get: (id) => {
						gets.handler(id)
						return inner.snapshots.get(id)
					},
					set: (snapshot) => inner.snapshots.set(snapshot),
					delete: (id) => inner.snapshots.delete(id),
				},
			},
			functions: { pass: () => 'passed' },
		})
		const results = await runner.restore()
		expect(
			results.map((result) => [result.workflow.id, result.status, result.durable]),
		).toStrictEqual([
			['planted', 'completed', true],
			['second', 'completed', true],
		])
		expect([gets.calls.toSorted(), journal.loads.calls.toSorted()]).toStrictEqual([
			[['planted'], ['second']],
			[
				['planted', undefined],
				['second', undefined],
			],
		])
		await runner.destroy()
	})

	it('releases the lease without invoking the handler when the signal aborts as pool acquire settles', async () => {
		const controller = new AbortController()
		const invoked = createRecorder<readonly [string]>()
		const released = createRecorder<readonly []>()
		const runner = createWorkflowRunner({
			pool: {
				create: () => 'res-1',
				on: {
					acquire: () => {
						controller.abort('abort-at-acquire')
					},
					release: released.handler,
				},
			},
			functions: {
				work: (taskController) => {
					invoked.handler(String(taskController.resource))
					return 'done'
				},
			},
		})
		try {
			const result = await runner.execute(
				{
					id: 'acquire-abort',
					name: 'Acquire Abort',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'work' }] }],
				},
				{ signal: controller.signal },
			)
			expect(result.status).toBe('stopped')
			expect(result.workflow.phase('one')?.task('a')?.status).toBe('stopped')
			expect(invoked.count).toBe(0)
			expect(released.count).toBe(1)
		} finally {
			await runner.destroy()
		}
	})
})
