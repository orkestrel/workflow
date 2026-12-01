import type {
	LifecycleStatus,
	TaskResult,
	TaskSnapshot,
	WorkflowEventMap,
	WorkflowSnapshot,
} from '@src/core'
import type { WorkflowEvent } from './setup.js'
import { describe, expect, it } from 'vitest'
import { createAbort } from '@orkestrel/abort'
import { createEmitter } from '@orkestrel/emitter'
import { captureError, createRecorder, createRecorders, requireValue } from '@orkestrel/test'
import { createWorkflow, isWorkflowError, taskUpdateContract } from '@src/core'
import {
	buildActivityStamp,
	buildAppendedWorkflow,
	buildBailDefinition,
	buildCollection,
	buildCompileRegistry,
	buildCompletedResult,
	buildController,
	buildCountedRegistry,
	buildDiagnosticWorkflow,
	buildEmptyWorkflow,
	buildFactoryDefinition,
	buildFieldDefinition,
	buildFunctionTask,
	buildHostileString,
	buildHostileWorkflow,
	buildMisspeltDefinition,
	buildMixedBailWorkflow,
	buildMultiPhaseWorkflow,
	buildOutcomeResult,
	buildParkedPhases,
	buildPhaseDerivations,
	buildPhaseRunner,
	buildPhaseTasks,
	buildPhaseWorkflow,
	buildRecordedFunctions,
	buildReleaseDefinition,
	buildReliableTask,
	buildRepairableDefinition,
	buildRunnerDefinition,
	buildShiftingDefinition,
	buildShiftingTask,
	buildSingleTaskWorkflow,
	buildTaskLifecycleSubjects,
	buildTasks,
	buildTwoPhaseWorkflow,
	buildWorkflowClaim,
	buildWorkflowContractCases,
	buildWorkflowDefinition,
	buildWorkflowPhases,
	buildWorkflowStore,
	completeTask,
	createAbortSibling,
	createDerivationWorkflow,
	createDurabilityRunner,
	createErrorRecorder,
	createOrderFunction,
	createPacedRunner,
	createParkedTask,
	createRecordedContract,
	createRecordingScheduler,
	createTaskControllerFixture,
	createTaskLifecycleProbe,
	createTaskLifecycleScenarios,
	enumerateStatusOrders,
	evaluateWorkflowDerivationCases,
	evaluateWorkflowRunnerCase,
	evaluateWorkflowRunnerCases,
	FaultBudget,
	FaultScheduler,
	instrumentSignal,
	INVALID_TASK_ACTIVITIES,
	isBrowserVuePath,
	omitTaskActivity,
	PHASE_EVENTS,
	readDurabilityTask,
	readWorkflowCode,
	readWorkflowTaskId,
	RecordingScheduler,
	recordWorkflowListener,
	rejectTaskAbort,
	rejectWorkflowSpawn,
	RELEASE_FUNCTIONS,
	requireDiagnosticTask,
	requireTask,
	requireWorkflowPhase,
	requireWorkflowTask,
	returnWorkflowNull,
	returnWorkflowSeed,
	returnWorkflowValue,
	returnWorkflowZero,
	runDiagnosticAppend,
	runDiagnosticAttempt,
	RUNNER_EVENTS,
	settleSnapshot,
	TASK_EVENTS,
	TaskLifecycleProbe,
	throwWorkflowFault,
	WORKFLOW_EVENTS,
	WorkflowActivityFixture,
	WorkflowObservation,
	WorkflowStoreBoundary,
} from './setup.js'

// The host-independent setup module's own contract — what the consuming suites in
// `tests/src/**` code against, asserted here rather than in any of them. Production
// behaviour stays out: each case reads a helper's own promise, and derives its
// expectation by a route the helper does not share (object rest over a real snapshot,
// the definition the fixture was built from, a real `AbortSignal`'s own delivery).

/** Every recorded-event table the consuming suites hand to `createRecorders`. */
const EVENT_TABLES: Readonly<Record<string, readonly string[]>> = Object.freeze({
	WORKFLOW_EVENTS,
	PHASE_EVENTS,
	TASK_EVENTS,
	RUNNER_EVENTS,
})

describe('recorded-event tables', () => {
	it('freezes each table and names each event once', () => {
		const tables = Object.entries(EVENT_TABLES)

		// Each assertion reports the offending table by name. A shared table one suite could
		// mutate would silently change another suite's recorder set; an empty one would wire no
		// recorder at all; and a repeated name collapses two recorders into one, after which
		// every count double-reports.
		expect(tables.filter(([, events]) => !Object.isFrozen(events)).map(([table]) => table)).toEqual(
			[],
		)
		expect(tables.filter(([, events]) => events.length === 0).map(([table]) => table)).toEqual([])
		expect(
			tables.filter(([, events]) => new Set(events).size !== events.length).map(([table]) => table),
		).toEqual([])
	})

	it('wires one independent live recorder per named event', () => {
		const workflow = createWorkflow(buildWorkflowDefinition())
		const events = createRecorders<WorkflowEventMap, WorkflowEvent>(
			workflow.emitter,
			WORKFLOW_EVENTS,
		)

		workflow.pause()

		// The real emission reaches its own recorder and no other: the names are distinct channels.
		expect(WORKFLOW_EVENTS.filter((event) => events[event].count > 0)).toEqual(['pause'])
	})
})

describe('INVALID_TASK_ACTIVITIES', () => {
	it('is a frozen table of distinct single-argument cases', () => {
		// `validators.test.ts` and `cloners.test.ts` spread each row through `it.each`, so a row
		// of any other arity feeds the wrong argument to the case it registers.
		expect(Object.isFrozen(INVALID_TASK_ACTIVITIES)).toBe(true)
		expect(INVALID_TASK_ACTIVITIES.length).toBeGreaterThan(0)
		for (const row of INVALID_TASK_ACTIVITIES) expect(row.length).toBe(1)
		const frames = INVALID_TASK_ACTIVITIES.map((row) => JSON.stringify(row))
		expect(new Set(frames).size).toBe(frames.length)
	})
})

describe('omitTaskActivity', () => {
	it('drops activity and copies every other field, present and absent alike', () => {
		const workflow = createWorkflow(buildWorkflowDefinition())
		// `task-scan` carries a `description`; `task-compile` carries none, so one case covers a
		// present optional and an absent one.
		const described = requireTask(workflow, 'phase-build', 'task-scan')
		described.start()
		expect(described.report({ note: 'scanning' }).success).toBe(true)
		const bare = requireTask(workflow, 'phase-build', 'task-compile').snapshot()
		const rich = described.snapshot()
		expect(rich.activity).toBeDefined()

		for (const snapshot of [rich, bare]) {
			// The expectation is built by object rest over the real snapshot — a route the helper's
			// hand-written field list cannot share, so a field it forgets to copy surfaces here.
			const expected: Record<string, unknown> = { ...snapshot }
			delete expected.activity
			const copy: Record<string, unknown> = { ...omitTaskActivity(snapshot) }
			expect(copy).toStrictEqual(expected)
			// A copied-but-undefined optional would add a key `exactOptionalPropertyTypes` forbids.
			expect(Object.keys(copy).toSorted()).toEqual(Object.keys(expected).toSorted())
		}
	})
})

describe('requireTask', () => {
	it('resolves the live task the workflow holds at that address', () => {
		const workflow = createWorkflow(buildWorkflowDefinition())

		expect(requireTask(workflow, 'phase-build', 'task-compile')).toBe(
			workflow.phase('phase-build')?.task('task-compile'),
		)
	})

	it('refuses a missing address by naming it', () => {
		const workflow = createWorkflow(buildWorkflowDefinition())

		expect(() => requireTask(workflow, 'phase-build', 'task-absent')).toThrow(
			"expected task 'phase-build/task-absent'",
		)
	})
})

describe('createTaskControllerFixture', () => {
	it('builds a controller whose handle drives the live task it was given', () => {
		const abort = new AbortController()
		const results: TaskResult[] = []
		const task = requireTask(createWorkflow(buildWorkflowDefinition()), 'phase-build', 'task-scan')
		task.start()
		const handle = createTaskControllerFixture(task, abort.signal, () => results)

		expect(handle.signal).toBe(abort.signal)
		expect(handle.task).toBe(task.context)
		expect(handle.attempt).toBe(task.attempts)
		expect(handle.report({ note: 'through the handle' }).success).toBe(true)
		// The reported frame landed on the real task, so the handle is wired to it rather than to
		// a private copy of its state.
		expect(task.activity?.note).toBe('through the handle')
		expect(handle.pulse()).toBe(true)
		expect(handle.results()).toBe(results)
		expect(handle.aborted).toBe(false)
		abort.abort()
		expect(handle.aborted).toBe(true)
	})
})

describe('WorkflowStoreBoundary', () => {
	it('records every durable call and answers an ungated read as a miss', async () => {
		const store = new WorkflowStoreBoundary()
		const snapshot = createWorkflow(buildReleaseDefinition('recorded')).snapshot()

		expect(await store.get('recorded')).toBeUndefined()
		await store.set(snapshot)
		await store.delete('recorded')

		expect(store.gets).toEqual(['recorded'])
		expect(store.sets).toEqual([snapshot])
		expect(store.deletes).toEqual(['recorded'])
	})

	it('hands each queued gate to calls in the order they were made', async () => {
		const first = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const second = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const write = Promise.withResolvers<void>()
		const store = new WorkflowStoreBoundary([first, second], [write])
		const stored = createWorkflow(buildReleaseDefinition('queued')).snapshot()

		const reads = [store.get('first'), store.get('second')]
		const writes = store.set(stored)
		// Settling out of call order proves the queue is positional rather than first-settled-wins.
		second.resolve(undefined)
		first.resolve(stored)
		write.resolve()

		expect(await Promise.all(reads)).toEqual([stored, undefined])
		await writes
		expect(store.gets).toEqual(['first', 'second'])
	})
})

describe('FaultBudget', () => {
	it('throws the supplied failure from signal while counting start and clear', () => {
		const failure = new Error('budget signal unavailable')
		const budget = new FaultBudget(failure)

		expect(budget.starts).toBe(0)
		expect(budget.clears).toBe(0)
		budget.start()
		budget.consume({ prompt: 1, completion: 2, total: 3 })
		budget.clear()

		expect(budget.starts).toBe(1)
		expect(budget.clears).toBe(1)
		// The identical error, not merely one with the same message: a runner that swallows and
		// rewraps the setup failure fails here.
		expect(captureError(() => budget.signal)).toBe(failure)
	})
})

describe('createErrorRecorder', () => {
	it('records a listener throw as the emitter channel orders it', () => {
		const errors = createErrorRecorder()
		const emitter = createEmitter<{ readonly ping: readonly [] }>({ error: errors.handler })
		const failure = new Error('listener failed')
		emitter.on('ping', () => {
			throw failure
		})

		emitter.emit('ping')

		// `(error, event)` is `EmitterErrorHandler`'s own order; a swapped tuple reads as a working
		// recorder everywhere until an assertion names the event.
		expect(errors.calls).toEqual([[failure, 'ping']])
	})
})

describe('instrumentSignal', () => {
	it('counts an abort subscription and leaves the real notification intact', () => {
		const controller = new AbortController()
		const counts = instrumentSignal(controller.signal)
		const heard = createRecorder<readonly [Event]>()

		controller.signal.addEventListener('abort', heard.handler)

		expect(counts.added.count).toBe(1)
		expect(counts.removed.count).toBe(0)
		controller.abort()
		expect(heard.count).toBe(1)
	})

	it('counts a removal that genuinely detached the listener', () => {
		const controller = new AbortController()
		const counts = instrumentSignal(controller.signal)
		const heard = createRecorder<readonly [Event]>()

		controller.signal.addEventListener('abort', heard.handler)
		controller.signal.removeEventListener('abort', heard.handler)

		expect(counts.removed.count).toBe(1)
		controller.abort()
		// A wrapper that counted without delegating would leave the listener attached, and the
		// leak proofs would read a detached signal as clean.
		expect(heard.count).toBe(0)
	})

	it('ignores another event type while still delegating it', () => {
		const controller = new AbortController()
		const counts = instrumentSignal(controller.signal)
		const heard = createRecorder<readonly [Event]>()

		controller.signal.addEventListener('pulse', heard.handler)
		controller.signal.dispatchEvent(new Event('pulse'))

		expect(counts.added.count).toBe(0)
		expect(heard.count).toBe(1)
	})
})

describe('createRecordingScheduler', () => {
	it('counts each yield and still crosses a real turn boundary', async () => {
		const scheduler = createRecordingScheduler()
		const order: string[] = []
		const queued = Promise.resolve().then(() => order.push('queued'))

		expect(scheduler.yields).toBe(0)
		await scheduler.yield()
		order.push('resumed')

		await queued
		expect(scheduler.yields).toBe(1)
		// Work already queued ran before the yield returned, so the delegate really paced a turn.
		expect(order).toEqual(['queued', 'resumed'])
	})

	it('delegates delay to the shipped scheduler without counting a yield', async () => {
		const scheduler = createRecordingScheduler()

		const started = performance.now()
		await scheduler.delay(20)
		const elapsed = performance.now() - started

		expect(elapsed).toBeGreaterThan(5)
		expect(scheduler.yields).toBe(0)
	})
})

describe('buildWorkflowDefinition', () => {
	it('builds a definition the shipped factory accepts as a live tree', () => {
		const definition = buildWorkflowDefinition()
		const phase = requireValue(definition.phases[0], 'expected a declared first phase')

		const workflow = createWorkflow(definition)

		expect(workflow.id).toBe(definition.id)
		// The live tree is compared against the definition it came from, not against a copy of the
		// fixture's own literal.
		expect(workflow.snapshot().phases.map((entry) => entry.id)).toEqual(
			definition.phases.map((entry) => entry.id),
		)
		expect(
			workflow
				.phase(phase.id)
				?.snapshot()
				.tasks.map((task) => task.id),
		).toEqual(phase.tasks.map((task) => task.id))
	})

	it('replaces a declared field with its override and leaves the rest', () => {
		const overridden = buildWorkflowDefinition({ id: 'wf-override', bail: true })

		expect(overridden.id).toBe('wf-override')
		expect(overridden.bail).toBe(true)
		expect(overridden.phases).toEqual(buildWorkflowDefinition().phases)
	})
})

describe('buildTasks', () => {
	it('returns every live task the definition declares, in declaration order', () => {
		const definition = buildWorkflowDefinition()

		const tasks = buildTasks()

		// The expectation is derived from the definition the fixture builds from, not from a copy of
		// the addresses `buildTasks` names.
		expect(tasks.map((task) => task.id)).toEqual(
			definition.phases.flatMap((phase) => phase.tasks.map((task) => task.id)),
		)
		expect(tasks.map((task) => task.status)).toEqual(tasks.map(() => 'pending'))
	})

	it('mints a fresh tree per call, so a transition on one call cannot reach a later one', () => {
		const [started] = buildTasks()
		started.start()

		const [later] = buildTasks()

		expect(started.status).toBe('running')
		expect(later.status).toBe('pending')
		expect(later).not.toBe(started)
	})
})

describe('buildCollection', () => {
	it('returns an empty store naming the entity noun it was given', () => {
		const [first] = buildTasks()
		const store = buildCollection('phase')
		expect(store.count).toBe(0)
		expect(store.entries()).toEqual([])
		store.append(first)

		const error = captureError(() => {
			store.append(first)
		})

		// The noun reached the real constructor, so a caller reads its own vocabulary back.
		expect(error instanceof Error && error.message).toBe(`duplicate phase id "${first.id}"`)
	})

	it('defaults the noun to the task vocabulary and wires the real compiled guard', () => {
		const [first] = buildTasks()
		const store = buildCollection()
		store.append(first)

		const duplicate = captureError(() => {
			store.append(first)
		})

		expect(duplicate instanceof Error && duplicate.message).toBe(`duplicate task id "${first.id}"`)
		// A permissive stand-in guard would accept the empty `name` the real `taskUpdateShape`
		// refuses, so this reads the wiring rather than the store's gate.
		expect(store.update(first.id, { name: '' }).success).toBe(false)
	})
})

describe('buildReleaseDefinition and RELEASE_FUNCTIONS', () => {
	it('names a registered handler on every release task', () => {
		const definition = buildReleaseDefinition()

		const behaviors = definition.phases.flatMap((phase) => phase.tasks.map((task) => task.behavior))

		// An unregistered name leaves its task with no behaviour, and every store twin driving this
		// definition would settle a task that never ran.
		expect(
			behaviors.filter((name) => name === undefined || RELEASE_FUNCTIONS[name] === undefined),
		).toEqual([])
	})

	it('takes its id from the argument and defaults it otherwise', () => {
		expect(buildReleaseDefinition().id).toBe('release')
		expect(buildReleaseDefinition('audit').id).toBe('audit')
	})
})

describe('settleSnapshot', () => {
	it('drives the definition to a settled snapshot carrying a distinct result per task', async () => {
		const definition = buildReleaseDefinition('settled')

		const snapshot = await settleSnapshot(definition)

		expect(snapshot.id).toBe('settled')
		const tasks: readonly TaskSnapshot[] = snapshot.phases.flatMap((phase) => phase.tasks)
		expect(tasks.map((task) => task.id)).toEqual(
			definition.phases.flatMap((phase) => phase.tasks.map((task) => task.id)),
		)
		expect(tasks.map((task) => task.status)).toEqual(tasks.map(() => 'completed'))
		const values = tasks.map((task) => {
			const boxed = task.result?.result
			return boxed !== undefined && boxed.success ? JSON.stringify(boxed.value) : undefined
		})
		// Every handler recorded a real boxed value, and no two tasks are indistinguishable — the
		// store twins tell their tasks apart by exactly this.
		expect(values.filter((value) => value === undefined)).toEqual([])
		expect(new Set(values).size).toBe(values.length)
	})
})

describe('isBrowserVuePath', () => {
	it('accepts a browser application path under either separator family', () => {
		expect(isBrowserVuePath('app/browser/views/Home.vue')).toBe(true)
		expect(isBrowserVuePath('app\\browser\\views\\Home.vue')).toBe(true)
	})

	it('refuses a sibling environment, a prefix lookalike, and a nested match', () => {
		expect(isBrowserVuePath('app/server/views/Home.vue')).toBe(false)
		expect(isBrowserVuePath('app/browserish/views/Home.vue')).toBe(false)
		expect(isBrowserVuePath('src/app/browser/views/Home.vue')).toBe(false)
	})
})

describe('setup definition, scalar, and hostile builders', () => {
	it('provides contract standing cases for all workflow surfaces', () => {
		const cases = buildWorkflowContractCases()
		expect(cases.map((entry) => entry.name)).toEqual([
			'workflow',
			'phase',
			'task',
			'task patch',
			'phase patch',
		])
	})

	it('constructs structural workflow and task definitions accurately', () => {
		expect(buildMisspeltDefinition().phases[0]?.tasks[0]?.behaviour).toBe('compile')
		expect(buildRepairableDefinition(2).phases).toBeDefined()
		expect(buildBailDefinition(true).bail).toBe(true)
		expect(buildParkedPhases().phases.map((phase) => phase.id)).toEqual(['a', 'b', 'c'])
		expect(buildSingleTaskWorkflow().phases[0]?.tasks[0]?.id).toBe('t')
		expect(buildTwoPhaseWorkflow(false).phases).toHaveLength(2)
		expect(buildEmptyWorkflow(true).phases).toEqual([])
		expect(buildMultiPhaseWorkflow(3).phases).toHaveLength(3)
		expect(buildPhaseWorkflow(2).phases[0]?.tasks).toHaveLength(2)
		expect(buildMixedBailWorkflow().phases[0]?.bail).toBe(true)
		expect(buildFactoryDefinition({ bail: true }).bail).toBe(true)
		expect(buildFieldDefinition({ bail: false, retries: 1, timeout: 25 }).phases[0]?.bail).toBe(
			false,
		)
		expect(buildFunctionTask('id1', 'fn1')).toEqual({ id: 'id1', name: 'id1', behavior: 'fn1' })
		expect(buildRunnerDefinition([{ id: 'p', tasks: [] }], true).bail).toBe(true)
		expect(buildReliableTask('r1', 'fn', { retries: 2, timeout: 100 })).toEqual({
			id: 'r1',
			name: 'r1',
			behavior: 'fn',
			retries: 2,
			timeout: 100,
		})
	})

	it.for([
		{ name: 'returnWorkflowNull', call: returnWorkflowNull, expected: null },
		{ name: 'returnWorkflowZero', call: returnWorkflowZero, expected: 0 },
		{ name: 'returnWorkflowValue', call: returnWorkflowValue, expected: 'value' },
		{ name: 'returnWorkflowSeed', call: returnWorkflowSeed, expected: 0.42 },
	])('returns fixed scalar from $name', (row) => {
		expect(row.call()).toBe(row.expected)
	})

	it('throws fixed error from throwWorkflowFault', () => {
		expect(() => throwWorkflowFault()).toThrow('boom')
	})

	it('throws on shifting definition reads, hostile accessors, and hostile string conversions', () => {
		const task = buildShiftingTask()
		expect(task.timeout).toBe(5)
		expect(() => task.timeout).toThrow('the read changed')

		const defTask = buildShiftingDefinition().phases[0]?.tasks[0]
		expect(defTask?.timeout).toBe(5)
		expect(() => defTask?.timeout).toThrow('the read changed')

		expect(() => String(buildHostileString())).toThrow('hostile string')
		expect(() => buildHostileWorkflow().id).toThrow('accessor must not run')

		const reads = new WorkflowObservation(0)
		const claim = buildWorkflowClaim(reads)
		expect(claim.id).toBe('stable')
		expect(claim.id).toBe('')
		expect(new WorkflowActivityFixture().operations).toEqual([])
	})

	it('delegates getters and records invocations for stamp and registry helpers', () => {
		const stamp = buildActivityStamp(() => 99)
		expect(stamp.updated).toBe(99)

		const registry = buildCompileRegistry(() => returnWorkflowNull)
		expect(registry.compile).toBe(returnWorkflowNull)

		const calls = new WorkflowObservation(0)
		const counted = buildCountedRegistry(calls)
		const workflow = createWorkflow(buildSingleTaskWorkflow())
		const abort = createAbort()
		const controller = createTaskControllerFixture(
			requireWorkflowTask(workflow),
			abort.signal,
			() => [],
		)
		expect(counted.work?.(controller)).toBeNull()
		expect(calls.value).toBe(1)
		workflow.destroy()
	})
})

describe('setup diagnostics, runtime boundaries, and tree helpers', () => {
	it('builds and resolves diagnostic workflows and appended trees', async () => {
		const diagnostic = buildDiagnosticWorkflow()
		expect(requireDiagnosticTask(diagnostic).id.length).toBe(100_000)
		const timeoutError = await runDiagnosticAttempt(diagnostic, true)
		expect(timeoutError.code).toBe('TRANSITION')
		const staleError = await runDiagnosticAttempt(diagnostic, false)
		expect(staleError.code).toBe('TRANSITION')
		const appendError = await runDiagnosticAppend(diagnostic)
		expect(appendError.code).toBe('TRANSITION')
		diagnostic.destroy()

		const appended = buildAppendedWorkflow([
			{ id: 'p', name: 'P', concurrency: 0, tasks: [{ id: 't', name: 'T' }] },
		])
		expect(requireWorkflowPhase(appended).id).toBe('p')
		expect(requireWorkflowTask(appended).id).toBe('t')
		completeTask(appended, 'p', 't')
		expect(requireWorkflowTask(appended).status).toBe('completed')
		appended.destroy()

		const durableSnapshot = createWorkflow(buildReleaseDefinition('d1')).snapshot()
		expect(readDurabilityTask(durableSnapshot).id).toBe('compile')
		expect(readWorkflowCode(timeoutError)).toBe('TRANSITION')
		expect(readWorkflowCode(new Error('plain'))).toBeUndefined()
	})

	it('resolves manager and phase builders accurately', () => {
		const phase = buildPhaseTasks()
		expect(phase.tasks.count).toBe(3)
		phase.workflow.destroy()

		const workflow = buildWorkflowPhases()
		expect(workflow.phases.count).toBe(3)
		workflow.destroy()
	})

	it('wires recorded contracts, controllers, schedulers, runners, stores, and listeners', async () => {
		const reports = createRecorder<readonly [string]>()
		const contract = createRecordedContract(taskUpdateContract, reports)
		expect(contract.is({ name: 'Ok' })).toBe(true)
		contract.explain({ name: '' })
		contract.audit({ name: '' })
		expect(reports.calls.map((call) => call[0])).toEqual(['explain', 'audit'])

		await expect(rejectWorkflowSpawn()).rejects.toThrow('no spawn')
		const { controller, id } = buildController('input')
		expect(controller.id).toBe(id)
		await expect(controller.spawn('sub')).rejects.toThrow('no spawn')

		const faulty = new FaultScheduler(new Error('yield-fault'))
		await expect(faulty.yield()).rejects.toThrow('yield-fault')
		await expect(faulty.delay()).resolves.toBeUndefined()

		const recording = new RecordingScheduler(createRecordingScheduler())
		await recording.yield()
		await recording.delay(1)
		expect(recording.yields).toBe(1)

		const store = buildWorkflowStore({})
		await expect(store.get('missing')).resolves.toBeUndefined()
		await expect(
			store.set(createWorkflow(buildSingleTaskWorkflow()).snapshot()),
		).resolves.toBeUndefined()
		await expect(store.delete('missing')).resolves.toBeUndefined()

		const workflow = createWorkflow(buildSingleTaskWorkflow())
		const runner = buildPhaseRunner()
		await expect(runner.execute([requireWorkflowTask(workflow)])).resolves.toEqual([undefined])
		expect(createPacedRunner().constructor).toBe(createDurabilityRunner().constructor)
		workflow.destroy()

		const abort = createAbort()
		const events = createRecorder<readonly [string]>()
		recordWorkflowListener(
			events,
			abort.signal.addEventListener.bind(abort.signal),
			'abort',
			() => undefined,
		)
		expect(events.count).toBe(1)
	})

	it('drives task controller handlers and result builders', async () => {
		const workflow = createWorkflow(buildSingleTaskWorkflow())
		const task = requireWorkflowTask(workflow)
		const abort = createAbort()
		const controller = createTaskControllerFixture(task, abort.signal, () => [])

		expect(readWorkflowTaskId(controller)).toBe('t')
		const rec = createRecorder<readonly [string]>()
		expect(buildRecordedFunctions(rec).work?.(controller)).toBe('t')
		expect(rec.calls).toEqual([['t']])

		const order: string[] = []
		expect(createOrderFunction(order)(controller)).toBe('t')
		expect(order).toEqual(['t'])

		const started = createRecorder<readonly [string]>()
		const aborted = createRecorder<readonly [string]>()
		const parkedPromise = createParkedTask(aborted, started)(controller)
		const siblingPromise = createAbortSibling(aborted)(controller)
		const rejectPromise = rejectTaskAbort(controller)
		abort.abort('stop')
		await expect(parkedPromise).resolves.toBe('aborted')
		await expect(siblingPromise).resolves.toBe('aborted')
		await expect(rejectPromise).rejects.toThrow('handler observed abort')
		expect(started.count).toBe(1)
		expect(aborted.count).toBe(2)

		expect(buildPhaseDerivations(['pending', 'completed'], true)).toEqual([
			{ status: 'pending', bail: true },
			{ status: 'completed', bail: true },
		])
		expect(
			enumerateStatusOrders<LifecycleStatus>(['pending', 'running', 'completed']),
		).toHaveLength(6)
		expect(buildCompletedResult('t1').status).toBe('completed')
		expect(buildOutcomeResult('t1', true).status).toBe('completed')
		expect(buildOutcomeResult('t1', false).status).toBe('failed')
		workflow.destroy()
	})

	it('drives matrix probes, derivation builders, and runner evaluators cleanly', async () => {
		const probe = new TaskLifecycleProbe(1)
		probe.arrange('pending')
		probe.apply('start')
		expect(probe.task.status).toBe('running')
		probe.apply('complete')
		expect(probe.task.status).toBe('completed')
		probe.apply('start')
		expect(isWorkflowError(probe.lastError) && probe.lastError.code).toBe('TRANSITION')
		probe.destroy()

		const scenarios = createTaskLifecycleScenarios()
		expect(scenarios.length).toBe(31)
		const firstScenario = scenarios[0]
		if (firstScenario === undefined) throw new Error('expected first scenario')
		const builtProbe = createTaskLifecycleProbe(firstScenario)
		expect(builtProbe.task.status).toBe('pending')
		builtProbe.destroy()
		expect(buildTaskLifecycleSubjects().length).toBe(60)

		const strict = createDerivationWorkflow('has-strict-failed', 'unset')
		expect(strict.status).toBe('failed')
		strict.destroy()
		expect(evaluateWorkflowDerivationCases().length).toBe(11)

		const single = await evaluateWorkflowRunnerCase({
			tree: 'ready',
			bound: 'valid',
			checkpoint: 'ok',
			cancel: 'clear',
			bail: 'succeeding',
		})
		expect(single.observed).toEqual({ admitted: 'yes', outcome: 'completed', error: 'clear' })
		const batch = await evaluateWorkflowRunnerCases()
		expect(batch.length).toBe(12)
	})
})
