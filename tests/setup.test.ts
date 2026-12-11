import type { WorkflowEntry } from '@src/core'
import {
	buildCollectionEntry,
	BUSY_ERROR,
	createSubstitutedReason,
	DEFINITION_FIXTURE,
	ENTRY_FIXTURE,
	FULL_DISK_ERROR,
	LIFECYCLE_FIXTURE,
	PACER_PRIORITIES,
	recordSignalListeners,
	RefusingSnapshotStore,
	ScriptedJournalStore,
	TestClock,
} from './setup.js'
import { HostGlobals } from './setupBrowser.js'
import { isFunction, pickDefined } from '@orkestrel/contract'
import {
	createAtom,
	createLogicalDefinition,
	createLogicalReasoner,
	createReason,
	createRule,
} from '@orkestrel/reason'
import {
	buildEntryId,
	createInMemoryWorkflowStorage,
	createWorkflow,
	isLifecycle,
	isWorkflowEntry,
	Lifecycle,
	matchesRetryableRefusal,
	phaseDefinitionContract,
	taskDefinitionContract,
	workflowDefinitionContract,
} from '@src/core'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { afterEach, describe, expect, it } from 'vitest'

describe('createSubstitutedReason', () => {
	const lamp = createLogicalDefinition('lamp', 'Lamp', [
		createRule(
			'lampAuthored',
			[createAtom('switch', 'equals', 'on')],
			createAtom('light', 'equals', 'bright'),
		),
	])
	const substitute = createLogicalDefinition('lamp', 'Lamp substitute', [
		createRule(
			'lampSubstitute',
			[createAtom('switch', 'equals', 'on')],
			createAtom('light', 'equals', 'dim'),
		),
	])
	const bell = createLogicalDefinition('bell', 'Bell', [
		createRule(
			'bellAuthored',
			[createAtom('switch', 'equals', 'on')],
			createAtom('sound', 'equals', 'ring'),
		),
	])

	it('answers the definition with the matching id from the substitute', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reason({ switch: 'on' }, lamp)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'lampSubstitute', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('answers the same definition from its authored rules on an engine without the substitute', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()], bail: false })
		expect(reason.reason({ switch: 'on' }, lamp)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'lampAuthored', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('answers a definition with another id from its authored rules', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reason({ switch: 'on' }, bell)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'bellAuthored', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('registers one logical reasoner under the `substituted` id', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reasoners().map((reasoner) => [reasoner.id, reasoner.reasoning])).toStrictEqual([
			['substituted', 'logical'],
		])
		reason.destroy()
	})
})

describe('DEFINITION_FIXTURE', () => {
	it('holds a frozen definition at each level that its contract admits, each level nesting the one before', () => {
		const { task, phase, workflow } = DEFINITION_FIXTURE
		expect([
			taskDefinitionContract.audit(task),
			phaseDefinitionContract.audit(phase),
			workflowDefinitionContract.audit(workflow),
		]).toStrictEqual([[], [], []])
		expect(phase.tasks).toStrictEqual([task])
		expect(phase.tasks[0]).toBe(task)
		expect(workflow.phases[0]).toBe(phase)
		expect(
			[DEFINITION_FIXTURE, task, phase, phase.tasks, workflow, workflow.phases].every((value) =>
				Object.isFrozen(value),
			),
		).toBe(true)
	})

	it('declares a `bail` field at no level', () => {
		const { task, phase, workflow } = DEFINITION_FIXTURE
		expect([task, phase, workflow].map((definition) => 'bail' in definition)).toStrictEqual([
			false,
			false,
			false,
		])
	})
})

describe('ENTRY_FIXTURE', () => {
	it('holds a frozen workflow `pause` entry that the entry guard admits, whose id the run and the sequence build', () => {
		expect([
			isWorkflowEntry(ENTRY_FIXTURE),
			ENTRY_FIXTURE.id === buildEntryId(ENTRY_FIXTURE.run, ENTRY_FIXTURE.sequence),
			Object.isFrozen(ENTRY_FIXTURE),
			Object.isFrozen(ENTRY_FIXTURE.path),
		]).toStrictEqual([true, true, true, true])
		expect([ENTRY_FIXTURE.event, ENTRY_FIXTURE.path]).toStrictEqual(['pause', []])
	})

	it('carries no optional member, so a case adds exactly the members it tests', () => {
		expect(Object.keys(ENTRY_FIXTURE).toSorted()).toStrictEqual([
			'event',
			'id',
			'owner',
			'path',
			'run',
			'sequence',
			'timestamp',
		])
	})
})

describe('ScriptedJournalStore', () => {
	const RESUME_ENTRY: WorkflowEntry = Object.freeze({
		...ENTRY_FIXTURE,
		id: buildEntryId(ENTRY_FIXTURE.run, 10),
		sequence: 10,
		event: 'resume',
	})
	const REFUSAL = new Error('Journal store save failed for a busy database')
	const LOAD_REFUSAL = new Error('Journal store load failed on a closed database')

	it('passes every call through without a script and records each save and load', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {})
		await journal.save(ENTRY_FIXTURE)
		// The store returns admitted copies, so the read compares values, not prototypes.
		expect(await journal.load(ENTRY_FIXTURE.run)).toEqual([ENTRY_FIXTURE])
		await journal.remove(ENTRY_FIXTURE.run)
		await journal.save(RESUME_ENTRY)
		await journal.clear()
		expect([
			journal.saves.calls,
			journal.loads.calls,
			await inner.journal.load(ENTRY_FIXTURE.run),
		]).toStrictEqual([[[ENTRY_FIXTURE], [RESUME_ENTRY]], [[ENTRY_FIXTURE.run, undefined]], []])
	})

	it('rejects only the saves of the scripted event, up to the scripted limit, and stores every other save', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: REFUSAL,
			event: 'pause',
			limit: 1,
		})
		await expect(journal.save(ENTRY_FIXTURE)).rejects.toBe(REFUSAL)
		expect(await inner.journal.load(ENTRY_FIXTURE.run)).toStrictEqual([])
		await journal.save(RESUME_ENTRY)
		await journal.save(ENTRY_FIXTURE)
		expect((await inner.journal.load(ENTRY_FIXTURE.run)).map((entry) => entry.event)).toStrictEqual(
			['pause', 'resume'],
		)
	})

	it('counts only the saves of the scripted event toward the limit, so a save of another event before it leaves the refusal in place', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: REFUSAL,
			event: 'pause',
			limit: 1,
		})
		await journal.save(RESUME_ENTRY)
		await expect(journal.save(ENTRY_FIXTURE)).rejects.toBe(REFUSAL)
		expect((await inner.journal.load(ENTRY_FIXTURE.run)).map((entry) => entry.event)).toStrictEqual(
			['resume'],
		)
	})

	it('stores a refused entry under its own owner when the script names no owner', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, { refusal: REFUSAL, stored: true })
		await expect(journal.save(ENTRY_FIXTURE)).rejects.toBe(REFUSAL)
		expect((await inner.journal.load(ENTRY_FIXTURE.run)).map((entry) => entry.owner)).toStrictEqual(
			[ENTRY_FIXTURE.owner],
		)
	})

	it('forwards the `after` argument of a load to the inner store and records it', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {})
		await journal.save(ENTRY_FIXTURE)
		await journal.save(RESUME_ENTRY)
		expect(
			(await journal.load(ENTRY_FIXTURE.run, ENTRY_FIXTURE.sequence)).map((entry) => entry.event),
		).toStrictEqual(['resume'])
		expect(journal.loads.calls).toStrictEqual([[ENTRY_FIXTURE.run, ENTRY_FIXTURE.sequence]])
	})

	it('ends the wait of a refusal scripted with both a delay and a gate when the gate aborts first', async () => {
		const gate = new AbortController()
		gate.abort()
		const journal = new ScriptedJournalStore(createInMemoryWorkflowStorage().journal, {
			refusal: REFUSAL,
			delay: 1_000,
			gate: gate.signal,
		})
		const settled = createRecorder<[unknown]>()
		void journal.save(ENTRY_FIXTURE).catch(settled.handler)
		// delay-control: one host turn flushes the gated refusal while the scripted delay still holds a refusal that waits out the delay.
		await waitForDelay()
		expect(settled.calls).toStrictEqual([[REFUSAL]])
	})

	it.for([
		['without a delay', undefined, 1],
		['after a host timer delay', 0, 0],
	] as const)(
		'rejects a scripted save %s, so one microtask turn reads %s rejections',
		async ([, delay, early]) => {
			const journal = new ScriptedJournalStore(createInMemoryWorkflowStorage().journal, {
				refusal: REFUSAL,
				...pickDefined({ delay }),
			})
			const settled = createRecorder<[unknown]>()
			const outcome = journal.save(ENTRY_FIXTURE).catch(settled.handler)
			await Promise.resolve()
			const before = settled.count
			await outcome
			expect([before, settled.calls]).toStrictEqual([early, [[REFUSAL]]])
		},
	)

	it('holds a gated refusal until its gate aborts', async () => {
		const gate = new AbortController()
		const journal = new ScriptedJournalStore(createInMemoryWorkflowStorage().journal, {
			refusal: REFUSAL,
			gate: gate.signal,
		})
		const settled = createRecorder<[unknown]>()
		const outcome = journal.save(ENTRY_FIXTURE).catch(settled.handler)
		await Promise.resolve()
		const before = settled.count
		gate.abort()
		await outcome
		expect([before, settled.calls]).toStrictEqual([0, [[REFUSAL]]])
	})

	it('stores a refused entry under the scripted owner before it rejects, and rejects each load with the load refusal', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: REFUSAL,
			stored: true,
			owner: 'writer-b',
			loadRefusal: LOAD_REFUSAL,
		})
		await expect(journal.save(ENTRY_FIXTURE)).rejects.toBe(REFUSAL)
		await expect(journal.load(ENTRY_FIXTURE.run)).rejects.toBe(LOAD_REFUSAL)
		expect((await inner.journal.load(ENTRY_FIXTURE.run)).map((entry) => entry.owner)).toStrictEqual(
			['writer-b'],
		)
	})
})

describe('BUSY_ERROR', () => {
	it('holds a `STORAGE` error that the retryable-refusal predicate admits', () => {
		expect([BUSY_ERROR.code, matchesRetryableRefusal(BUSY_ERROR)]).toStrictEqual(['STORAGE', true])
	})
})

describe('FULL_DISK_ERROR', () => {
	it('holds a `STORAGE` error that the retryable-refusal predicate refuses', () => {
		expect([FULL_DISK_ERROR.code, matchesRetryableRefusal(FULL_DISK_ERROR)]).toStrictEqual([
			'STORAGE',
			false,
		])
	})
})

describe('RefusingSnapshotStore', () => {
	it('rejects every `set` call with its refusal and passes reads and deletes through', async () => {
		const refusal = new Error('Snapshot store write failed on a full disk')
		const inner = createInMemoryWorkflowStorage()
		const snapshot = { ...createWorkflow(DEFINITION_FIXTURE.workflow).snapshot(), sequence: 0 }
		await inner.snapshots.set(snapshot)
		const snapshots = new RefusingSnapshotStore(inner.snapshots, refusal)
		await expect(snapshots.set()).rejects.toBe(refusal)
		expect((await snapshots.get(snapshot.id))?.id).toBe(snapshot.id)
		await snapshots.delete(snapshot.id)
		expect(await inner.snapshots.get(snapshot.id)).toBeUndefined()
	})
})

describe('LIFECYCLE_FIXTURE', () => {
	it('holds one built `Lifecycle` evaluator that answers a task transition and that every tree reads', () => {
		expect(LIFECYCLE_FIXTURE).toBeInstanceOf(Lifecycle)
		expect(isLifecycle(LIFECYCLE_FIXTURE)).toBe(true)
		expect(
			LIFECYCLE_FIXTURE.transition({ from: 'pending', event: 'start', retryable: true }),
		).toStrictEqual({ accepted: true, to: 'running', rule: 'taskLifecycle-1' })
		const workflow = createWorkflow(DEFINITION_FIXTURE.workflow, { lifecycle: LIFECYCLE_FIXTURE })
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.status).toBe('running')
	})
})

describe('TestClock', () => {
	it('reads the held time, replaces it through the `set` method, and moves it forward through the `advance` method', () => {
		const clock = new TestClock(1_000)
		expect(clock.now()).toBe(1_000)
		clock.advance(250)
		expect(clock.now()).toBe(1_250)
		clock.set(500)
		expect(clock.now()).toBe(500)
		clock.advance(0)
		expect(clock.now()).toBe(500)
	})

	it('keeps the time of each clock apart', () => {
		const first = new TestClock(10)
		const second = new TestClock(10)
		first.advance(5)
		expect([first.now(), second.now()]).toStrictEqual([15, 10])
	})

	it('stamps a tree with each time the test sets through the `now` option', () => {
		const clock = new TestClock(2_000)
		const workflow = createWorkflow(DEFINITION_FIXTURE.workflow, {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => clock.now(),
		})
		clock.advance(1_000)
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.snapshot()).toMatchObject({ created: 2_000, updated: 3_000 })
	})
})

describe('buildCollectionEntry', () => {
	it('builds a pending entry by default and hands each patch to the handler', () => {
		const patches = createRecorder<readonly [{ readonly name?: string }]>()
		const entry = buildCollectionEntry('build', undefined, patches.handler)
		const patch = { name: 'Build again' }
		entry.patch(patch)
		expect([entry.id, entry.status]).toStrictEqual(['build', 'pending'])
		expect(patches.calls).toStrictEqual([[patch]])
		expect(patches.calls[0]?.[0]).toBe(patch)
	})

	it('carries the given status and drops a patch when no handler is given', () => {
		const entry = buildCollectionEntry('test', 'running')
		expect([entry.id, entry.status]).toStrictEqual(['test', 'running'])
		expect(entry.patch({ name: 'Test again' })).toBeUndefined()
	})
})

describe('PACER_PRIORITIES', () => {
	it('lists the three portable priorities in declared order', () => {
		expect(PACER_PRIORITIES).toStrictEqual(['user', 'normal', 'background'])
	})
})

describe('recordSignalListeners', () => {
	it('records each listener-method call on a given signal and leaves an unlisted signal real', () => {
		const first = new AbortController()
		const second = new AbortController()
		const unlisted = new AbortController()
		const registrations = recordSignalListeners([first.signal, second.signal])
		const listener = createRecorder<readonly []>().handler
		first.signal.addEventListener('abort', listener)
		second.signal.removeEventListener('abort', listener)
		expect(registrations.calls).toStrictEqual([
			['abort', listener],
			['abort', listener],
		])
		const fired = createRecorder<readonly [string]>()
		unlisted.signal.addEventListener('abort', () => fired.handler('abort'))
		unlisted.abort()
		expect(fired.calls).toStrictEqual([['abort']])
		expect(registrations.count).toBe(2)
	})

	it('records no call for an empty list and keeps a recorded signal abortable', () => {
		const controller = new AbortController()
		expect(recordSignalListeners([]).count).toBe(0)
		const registrations = recordSignalListeners([controller.signal])
		controller.abort('stop')
		expect([controller.signal.aborted, controller.signal.reason]).toStrictEqual([true, 'stop'])
		expect(registrations.count).toBe(0)
	})
})

describe('HostGlobals', () => {
	const globals = new HostGlobals()
	const fixtures = ['FIXTURE_HOST', 'FIXTURE_ABSENT', 'FIXTURE_ACCESSOR', 'FIXTURE_VALUE']

	afterEach(() => {
		globals.restore()
		for (const name of fixtures) Reflect.deleteProperty(globalThis, name)
	})

	it('wraps a host function in an observer that sees the arguments and the real result', () => {
		const original = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone')
		const seen = createRecorder<readonly [unknown]>()
		globals.wrap('structuredClone', (proceed, args) => {
			seen.handler(args)
			return proceed(args)
		})
		const input = { a: 1 }
		const copy: unknown = structuredClone(input)
		expect(copy).toStrictEqual(input)
		expect(copy).not.toBe(input)
		expect(seen.calls).toStrictEqual([[[input]]])
		globals.restore()
		expect(Object.getOwnPropertyDescriptor(globalThis, 'structuredClone')).toStrictEqual(original)
	})

	it('lets the observer change the arguments that reach the real function', () => {
		globals.wrap('structuredClone', (proceed) => proceed([8]))
		const result: unknown = structuredClone(7)
		expect(result).toBe(8)
	})

	it('wraps one function member of a host object and calls it on that host object', () => {
		const host = new Map([['key', 3]])
		Object.defineProperty(globalThis, 'FIXTURE_HOST', {
			value: host,
			configurable: true,
			writable: true,
		})
		const seen = createRecorder<readonly [unknown]>()
		globals.wrap(
			'FIXTURE_HOST',
			(proceed, args) => {
				seen.handler(args)
				return proceed(args)
			},
			'get',
		)
		const wrapped: unknown = Reflect.get(globalThis, 'FIXTURE_HOST')
		expect(wrapped === host).toBe(false)
		expect(Object.getPrototypeOf(Object(wrapped)) === host).toBe(true)
		expect(Object.keys(Object(wrapped))).toStrictEqual(['get'])
		const get: unknown = Reflect.get(Object(wrapped), 'get')
		expect(isFunction(get) && Reflect.apply(get, wrapped, ['key'])).toBe(3)
		expect(seen.calls).toStrictEqual([[['key']]])
		globals.restore()
		expect(Reflect.get(globalThis, 'FIXTURE_HOST')).toBe(host)
	})

	it.each([
		['a missing global', 'FIXTURE_ABSENT', undefined],
		['a non-function global', 'FIXTURE_VALUE', undefined],
		['a global with no such member', 'FIXTURE_HOST', 'read'],
		['a non-object global with a member', 'FIXTURE_VALUE', 'read'],
	] satisfies ReadonlyArray<readonly [string, string, string | undefined]>)(
		'throws a `TypeError` error when wrapping %s',
		(_title, name, member) => {
			Object.defineProperty(globalThis, 'FIXTURE_VALUE', {
				value: 5,
				configurable: true,
				writable: true,
			})
			Object.defineProperty(globalThis, 'FIXTURE_HOST', {
				value: {},
				configurable: true,
				writable: true,
			})
			expect(() => globals.wrap(name, (proceed, args) => proceed(args), member)).toThrow(TypeError)
		},
	)

	it('replaces a member with one stub and removes a member through `undefined`', () => {
		const stub = { scripted: true }
		globals.stub('structuredClone', stub)
		expect(Reflect.get(globalThis, 'structuredClone')).toBe(stub)
		globals.remove('structuredClone')
		expect(Reflect.get(globalThis, 'structuredClone')).toBeUndefined()
		expect('structuredClone' in globalThis).toBe(true)
	})

	it('restores the descriptor held before the first change when a name changes twice', () => {
		const original = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone')
		globals.stub('structuredClone', 1)
		globals.stub('structuredClone', 2)
		globals.restore()
		expect(Object.getOwnPropertyDescriptor(globalThis, 'structuredClone')).toStrictEqual(original)
	})

	it('deletes the own property when none existed before the change', () => {
		expect(Object.hasOwn(globalThis, 'FIXTURE_ABSENT')).toBe(false)
		globals.stub('FIXTURE_ABSENT', 1)
		expect(Object.hasOwn(globalThis, 'FIXTURE_ABSENT')).toBe(true)
		globals.restore()
		expect(Object.hasOwn(globalThis, 'FIXTURE_ABSENT')).toBe(false)
	})

	it('restores an accessor as an accessor rather than as its value', () => {
		Object.defineProperty(globalThis, 'FIXTURE_ACCESSOR', { get: () => 4, configurable: true })
		const original = Object.getOwnPropertyDescriptor(globalThis, 'FIXTURE_ACCESSOR')
		globals.stub('FIXTURE_ACCESSOR', 99)
		expect(Reflect.get(globalThis, 'FIXTURE_ACCESSOR')).toBe(99)
		globals.restore()
		const restored = Object.getOwnPropertyDescriptor(globalThis, 'FIXTURE_ACCESSOR')
		expect(restored?.get).toBe(original?.get)
		expect(Reflect.get(globalThis, 'FIXTURE_ACCESSOR')).toBe(4)
	})
})
