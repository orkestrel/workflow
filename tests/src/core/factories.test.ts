import type { WorkflowEntry, WorkflowSnapshot } from '@src/core'
import { createLifecycle, Lifecycle, TASK_TRANSITIONS } from '@src/core'
import { createWorkflow, createWorkflowManager, Workflow, WorkflowManager } from '@src/core'
import {
	createFlowPacer,
	createFlowRunner,
	createHostDelay,
	createHostOperation,
	FlowPacer,
	FlowRunner,
	HostOperation,
} from '@src/core'
import {
	createDatabaseWorkflowJournalStore,
	createDatabaseWorkflowSnapshotStore,
	createInMemoryWorkflowJournalStore,
	createInMemoryWorkflowSnapshotStore,
	createInMemoryWorkflowStorage,
	createWorkflowStorage,
	DatabaseWorkflowJournalStore,
	DatabaseWorkflowSnapshotStore,
	definitionToSnapshot,
	InMemoryWorkflowJournalStore,
	InMemoryWorkflowSnapshotStore,
	WORKFLOW_TABLES,
} from '@src/core'
import {
	createWorkflowPersistence,
	createWorkflowRunner,
	WorkflowPersistence,
	WorkflowRunner,
} from '@src/core'
import { createDatabase, createInMemoryDriver, isDatabaseError } from '@orkestrel/database'
import { createLogicalReasoner, createReason, isReasonError } from '@orkestrel/reason'
import { createRecorder, requireValue } from '@orkestrel/test'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE } from '../../setup.js'

describe('createLifecycle', () => {
	it('returns a settled `Lifecycle` instance answering every decision', () => {
		const lifecycle = createLifecycle()
		expect(lifecycle).toBeInstanceOf(Lifecycle)
		expect([
			lifecycle.transition({ from: 'pending', event: 'start', retryable: true }),
			lifecycle.derive({
				level: 'phase',
				started: true,
				open: false,
				failed: false,
				stopped: false,
				completed: true,
			}),
			lifecycle.admit({ tree: 'ready', valid: true, claim: 'claimed', aborted: false }),
			lifecycle.settle({ aborted: false, expired: true, rejected: false, retryable: false }),
		]).toStrictEqual([
			{ accepted: true, to: 'running', rule: 'taskLifecycle-1' },
			{ status: 'completed', rule: 'statusDerivation-5' },
			{ admitted: true, stopped: false, rule: 'runAdmission-10' },
			{ event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' },
		])
	})

	it('settles through a borrowed engine and leaves it usable', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()] })
		const lifecycle = createLifecycle({ reason })
		expect(
			lifecycle.transition({ from: 'running', event: 'start', retryable: false }),
		).toStrictEqual({ accepted: false, to: 'running', rule: 'taskLifecycle-7' })
		expect(
			reason.reason({ from: 'pending', event: 'start', retryable: true }, TASK_TRANSITIONS).success,
		).toBe(true)
		reason.destroy()
	})

	it('throws an `INVARIANT` error with the engine error as cause when the borrowed engine is destroyed', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()] })
		reason.destroy()
		expect(() => createLifecycle({ reason })).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'INVARIANT',
				cause: expect.toSatisfy(
					(cause: unknown) => isReasonError(cause) && cause.code === 'DESTROYED',
				),
			}),
		)
	})

	it('throws an `INVARIANT` error for an option it does not know', () => {
		expect(() => Reflect.apply(createLifecycle, undefined, [{ tables: [] }])).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'INVARIANT' }),
		)
	})
})

// === Entities

describe('createWorkflow', () => {
	it('returns a pending `Workflow` tree stamped by the injected clock', () => {
		const workflow = createWorkflow(
			{
				id: 'release',
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			},
			{ now: () => 7_000 },
		)
		expect(workflow).toBeInstanceOf(Workflow)
		expect(workflow.status).toBe('pending')
		expect(workflow.snapshot()).toMatchObject({ created: 7_000, updated: 7_000, bail: false })
		workflow.phase('build')?.task('compile')?.start()
		expect(workflow.status).toBe('running')
	})

	it('decides every transition through the `lifecycle` option it is passed', () => {
		const transitions = createRecorder<readonly [event: string]>()
		const workflow = createWorkflow(
			{
				id: 'release',
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			},
			{
				lifecycle: {
					definitions: LIFECYCLE_FIXTURE.definitions,
					transition: (subject) => {
						transitions.handler(subject.event)
						return LIFECYCLE_FIXTURE.transition(subject)
					},
					derive: (presence) => LIFECYCLE_FIXTURE.derive(presence),
					admit: (subject) => LIFECYCLE_FIXTURE.admit(subject),
					settle: (subject) => LIFECYCLE_FIXTURE.settle(subject),
				},
			},
		)
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		compile.start()
		compile.complete(null)
		expect(transitions.calls.flat()).toStrictEqual(['start', 'complete'])
		expect(workflow.status).toBe('completed')
	})

	it('stamps the `created` field from the `Date.now` function when no clock is passed', () => {
		const before = Date.now()
		const workflow = createWorkflow({ id: 'release', name: 'Release', phases: [] })
		const created = workflow.snapshot().created
		expect(created).toBeGreaterThanOrEqual(before)
		expect(created).toBeLessThanOrEqual(Date.now())
	})

	it('sets the `bail` option on the workflow and on every phase that declares none', () => {
		const workflow = createWorkflow(
			{
				id: 'release',
				name: 'Release',
				phases: [
					{ id: 'build', name: 'Build', tasks: [] },
					{ id: 'ship', name: 'Ship', bail: false, tasks: [] },
				],
			},
			{ bail: true },
		)
		expect(workflow.bail).toBe(true)
		expect(workflow.phases.phases().map((phase) => phase.bail)).toStrictEqual([true, false])
	})

	it('throws a `SCHEDULE` error listing the faults and repeated ids of a refused definition', () => {
		const malformed: unknown = {
			id: 'release',
			name: '',
			phases: [
				{ id: 'build', name: 'Build', tasks: [] },
				{ id: 'build', name: 'Build again', tasks: [] },
			],
		}
		expect(() => Reflect.apply(createWorkflow, undefined, [malformed])).toThrow(
			expect.objectContaining({
				code: 'SCHEDULE',
				context: {
					faults: [expect.objectContaining({ reason: 'constraint', path: ['name'] })],
					duplicates: [['phases', '1', 'id']],
				},
			}),
		)
	})

	it.for([
		['an unknown key', { stray: true }],
		['a malformed lifecycle', { lifecycle: { transition: Math.abs } }],
		['a silence above the timeout bound', { silence: MAX_TIMEOUT_MS + 1 }],
		['a clock that is not callable', { now: 7_000 }],
		['a `bail` option that is no boolean', { bail: 'yes' }],
		['an `on` option that is no object', { on: 'start' }],
		['an `error` option that is no function', { error: 'log' }],
		['a `phases` option that is no record', { phases: [] }],
	] as const)('throws a `SCHEDULE` error for options with %s', ([, options]) => {
		expect(() =>
			Reflect.apply(createWorkflow, undefined, [
				{ id: 'release', name: 'Release', phases: [] },
				options,
			]),
		).toThrow(expect.objectContaining({ name: 'WorkflowError', code: 'SCHEDULE' }))
	})
})

describe('createWorkflowManager', () => {
	it('returns an empty `WorkflowManager` whose trees read the injected clock', () => {
		const manager = createWorkflowManager({ now: () => 9_000 })
		expect(manager).toBeInstanceOf(WorkflowManager)
		expect(manager.count).toBe(0)
		const workflow = manager.add({ id: 'release', name: 'Release', phases: [] })
		expect(workflow.snapshot().created).toBe(9_000)
		expect(manager.workflows().map((each) => each.id)).toStrictEqual(['release'])
		expect(manager.workflow('release')).toBe(workflow)
	})

	it('builds defaults when called with no options', async () => {
		const manager = createWorkflowManager()
		const workflow = manager.add({ id: 'release', name: 'Release', phases: [] })
		expect(workflow.status).toBe('pending')
		expect(await manager.save('release')).toBe(false)
	})

	it('saves through the `store` option and decides every tree through the one `lifecycle` option', async () => {
		const saved = createRecorder<readonly [snapshot: WorkflowSnapshot]>()
		const transitions = createRecorder<readonly [event: string]>()
		const manager = createWorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: (snapshot) => Promise.resolve(saved.handler(snapshot)),
				delete: () => Promise.resolve(),
			},
			lifecycle: {
				definitions: LIFECYCLE_FIXTURE.definitions,
				transition: (subject) => {
					transitions.handler(subject.event)
					return LIFECYCLE_FIXTURE.transition(subject)
				},
				derive: (presence) => LIFECYCLE_FIXTURE.derive(presence),
				admit: (subject) => LIFECYCLE_FIXTURE.admit(subject),
				settle: (subject) => LIFECYCLE_FIXTURE.settle(subject),
			},
			now: () => 9_000,
		})
		const [release, draft] = ['release', 'draft'].map((id) =>
			manager.add({
				id,
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			}),
		)
		requireValue(release).phase('build')?.task('compile')?.start()
		requireValue(draft).phase('build')?.task('compile')?.start()
		expect(transitions.calls.flat()).toStrictEqual(['start', 'start'])
		await expect(manager.save('release')).resolves.toBe(true)
		expect(saved.calls.map(([snapshot]) => [snapshot.id, snapshot.status])).toStrictEqual([
			['release', 'running'],
		])
		expect(saved.calls).toStrictEqual([[requireValue(release).snapshot()]])
	})

	it.for([
		['an unknown key', { stray: true }],
		['a store without callable members', { store: {} }],
		['a store that is no object', { store: 'store' }],
		['a malformed lifecycle', { lifecycle: { transition: Math.abs } }],
		['a clock that is not callable', { now: 9_000 }],
	] as const)(
		'throws a `SCHEDULE` error naming the `createWorkflowManager` factory for options with %s',
		([, options]) => {
			expect(() => Reflect.apply(createWorkflowManager, undefined, [options])).toThrow(
				expect.objectContaining({
					name: 'WorkflowError',
					code: 'SCHEDULE',
					context: expect.objectContaining({ door: 'createWorkflowManager' }),
				}),
			)
		},
	)
})

// === Generic substrate

describe('createFlowRunner', () => {
	it('returns a `FlowRunner` instance that runs its inputs', async () => {
		const runner = createFlowRunner<number, number>({
			handler: (controller) => controller.input * 2,
		})
		expect(runner).toBeInstanceOf(FlowRunner)
		await expect(runner.execute([1, 2])).resolves.toEqual([2, 4])
	})

	it('throws a `SCHEDULE` error for an option bag the runner refuses', () => {
		expect(() => Reflect.apply(createFlowRunner, undefined, [{}])).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'SCHEDULE' }),
		)
	})
})

describe('createFlowPacer', () => {
	it('returns a `FlowPacer` instance whose `yield` method resolves', async () => {
		const pacer = createFlowPacer()
		expect(pacer).toBeInstanceOf(FlowPacer)
		await expect(pacer.yield()).resolves.toBeUndefined()
	})

	it('returns a distinct pacer on each call', () => {
		expect(createFlowPacer()).not.toBe(createFlowPacer())
	})
})

describe('createHostOperation', () => {
	it('returns a `HostOperation` instance settled by its start function', async () => {
		const operation = createHostOperation((complete) => {
			complete()
			return () => undefined
		})
		expect(operation).toBeInstanceOf(HostOperation)
		await expect(operation.promise).resolves.toBeUndefined()
	})

	it('rejects with the exact caller reason through the `signal` option', async () => {
		const controller = new AbortController()
		const operation = createHostOperation(() => () => undefined, { signal: controller.signal })
		controller.abort('caller reason')
		await expect(operation.promise).rejects.toBe('caller reason')
	})
})

describe('createHostDelay', () => {
	it('resolves after at least the requested interval', async () => {
		const start = performance.now()
		await createHostDelay(15)
		expect(performance.now() - start).toBeGreaterThanOrEqual(14)
	})

	it('rejects with the exact caller reason', async () => {
		const controller = new AbortController()
		const pending = createHostDelay(5_000, { signal: controller.signal })
		controller.abort('caller reason')
		await expect(pending).rejects.toBe('caller reason')
	})

	it('clears its timer when the signal aborts a pending call', async () => {
		const controller = new AbortController()
		const initialTimeouts = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
		const pending = createHostDelay(5_000, { signal: controller.signal })
		const armedTimeouts = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
		controller.abort('caller reason')
		const clearedTimeouts = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
		await expect(pending).rejects.toBe('caller reason')
		expect(armedTimeouts).toHaveLength(initialTimeouts.length + 1)
		expect(clearedTimeouts).toHaveLength(initialTimeouts.length)
	})

	it('rejects a malformed `signal` option with a `SCHEDULE` error', async () => {
		const pending: unknown = Reflect.apply(createHostDelay, undefined, [0, { signal: {} }])
		if (!(pending instanceof Promise)) throw new Error('expected a pending promise')
		await expect(pending).rejects.toMatchObject({ name: 'WorkflowError', code: 'SCHEDULE' })
	})
})

// === Stores

const STORED_SNAPSHOT = definitionToSnapshot({ id: 'release', name: 'Release', phases: [] }, 1_000)
const OPENING_ENTRY = {
	id: 'release:0000000000000000',
	run: 'release',
	sequence: 0,
	event: 'execute',
	owner: 'writer-a',
	timestamp: 1_000,
	path: [],
	snapshot: STORED_SNAPSHOT,
} satisfies WorkflowEntry
const PENDING_JOB = { id: 'job-release', input: 'release', attempts: 0 }

describe('createInMemoryWorkflowJournalStore', () => {
	it('returns an empty `InMemoryWorkflowJournalStore` instance, distinct on each call', async () => {
		const journal = createInMemoryWorkflowJournalStore()
		await journal.save(OPENING_ENTRY)
		expect(journal).toBeInstanceOf(InMemoryWorkflowJournalStore)
		expect([
			await journal.load('release'),
			await createInMemoryWorkflowJournalStore().load('release'),
		]).toEqual([[OPENING_ENTRY], []])
	})
})

describe('createDatabaseWorkflowJournalStore', () => {
	it('returns a `DatabaseWorkflowJournalStore` instance over the `entries` table', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		const journal = createDatabaseWorkflowJournalStore(database.table('entries'))
		await journal.save(OPENING_ENTRY)
		expect(journal).toBeInstanceOf(DatabaseWorkflowJournalStore)
		expect(await database.table('entries').keys()).toEqual([OPENING_ENTRY.id])
		await database.close()
	})
})

describe('createInMemoryWorkflowSnapshotStore', () => {
	it('returns an empty `InMemoryWorkflowSnapshotStore` instance, distinct on each call', async () => {
		const snapshots = createInMemoryWorkflowSnapshotStore()
		await snapshots.set(STORED_SNAPSHOT)
		expect(snapshots).toBeInstanceOf(InMemoryWorkflowSnapshotStore)
		expect([
			await snapshots.get('release'),
			await createInMemoryWorkflowSnapshotStore().get('release'),
		]).toEqual([STORED_SNAPSHOT, undefined])
	})
})

describe('createDatabaseWorkflowSnapshotStore', () => {
	it('returns a `DatabaseWorkflowSnapshotStore` instance over the `snapshots` table', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		const snapshots = createDatabaseWorkflowSnapshotStore(database.table('snapshots'))
		await snapshots.set(STORED_SNAPSHOT)
		expect(snapshots).toBeInstanceOf(DatabaseWorkflowSnapshotStore)
		expect(await database.table('snapshots').keys()).toEqual(['release'])
		await database.close()
	})
})

describe('createWorkflowStorage', () => {
	it('binds the journal, the snapshot cache, and the jobs index to the `entries`, `snapshots`, and `jobs` tables of one database', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		const storage = createWorkflowStorage({ database })
		await storage.journal.save(OPENING_ENTRY)
		await storage.snapshots.set(STORED_SNAPSHOT)
		await storage.jobs.save(PENDING_JOB)
		expect([
			Object.isFrozen(storage),
			storage.journal instanceof DatabaseWorkflowJournalStore,
			storage.snapshots instanceof DatabaseWorkflowSnapshotStore,
		]).toEqual([true, true, true])
		expect([
			await database.table('entries').keys(),
			await database.table('snapshots').keys(),
			await database.table('jobs').records(),
			await storage.jobs.load(),
		]).toEqual([[OPENING_ENTRY.id], ['release'], [PENDING_JOB], [PENDING_JOB]])
		await database.close()
	})

	it.for<[string, unknown]>([
		['no options', undefined],
		['a missing database', {}],
		['a database without a `table` member', { database: {} }],
		['an unknown key', { database: { table: Math.abs }, clock: Date.now }],
	])(
		'throws a `SCHEDULE` error naming the `createWorkflowStorage` factory for %s',
		([, options]) => {
			expect(() => Reflect.apply(createWorkflowStorage, undefined, [options])).toThrow(
				expect.objectContaining({
					name: 'WorkflowError',
					code: 'SCHEDULE',
					context: { door: 'createWorkflowStorage' },
				}),
			)
		},
	)

	it('throws a `STORAGE` error keeping the refusal as cause when the database refuses a table handle', async () => {
		const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
		await database.close()
		expect(() => createWorkflowStorage({ database })).toThrow(
			expect.objectContaining({
				name: 'WorkflowError',
				code: 'STORAGE',
				cause: expect.toSatisfy(
					(cause: unknown) => isDatabaseError(cause) && cause.code === 'CLOSED',
				),
			}),
		)
	})
})

describe('createInMemoryWorkflowStorage', () => {
	it('returns frozen in-memory stores, each empty and distinct on each call', async () => {
		const storage = createInMemoryWorkflowStorage()
		await storage.journal.save(OPENING_ENTRY)
		await storage.snapshots.set(STORED_SNAPSHOT)
		await storage.jobs.save(PENDING_JOB)
		const fresh = createInMemoryWorkflowStorage()
		expect([
			Object.isFrozen(storage),
			storage.journal instanceof InMemoryWorkflowJournalStore,
			storage.snapshots instanceof InMemoryWorkflowSnapshotStore,
		]).toEqual([true, true, true])
		expect([
			await storage.journal.load('release'),
			await storage.snapshots.get('release'),
			await storage.jobs.load(),
			await fresh.journal.load('release'),
			await fresh.snapshots.get('release'),
			await fresh.jobs.load(),
		]).toEqual([[OPENING_ENTRY], STORED_SNAPSHOT, [PENDING_JOB], [], undefined, []])
	})
})

// === Runner

describe('createWorkflowRunner', () => {
	it('builds a runner whose handlers read an undefined resource without a pool', async () => {
		const resources = createRecorder<readonly [unknown]>()
		const runner = createWorkflowRunner({
			functions: {
				compile: (controller) => {
					resources.handler(controller.resource)
					return 'built'
				},
			},
		})
		const result = await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		expect([runner instanceof WorkflowRunner, result.status, resources.calls]).toStrictEqual([
			true,
			'completed',
			[[undefined]],
		])
		await runner.destroy()
	})

	it('builds a pooled runner whose handlers read the leased resource', async () => {
		const resources = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner<string>({
			pool: { create: () => 'connection' },
			functions: {
				compile: (controller) => {
					resources.handler(controller.resource)
					return null
				},
			},
		})
		await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		expect(resources.calls).toStrictEqual([['connection']])
		await runner.destroy()
	})

	it('mounts a durable runner over a storage option and refuses a storage bag that lacks a store', async () => {
		const storage = createInMemoryWorkflowStorage()
		const runner = createWorkflowRunner({
			storage,
			owner: 'runner-a',
			functions: { compile: () => null },
		})
		const result = await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		expect([result.durable, (await storage.journal.load('release'))[0]?.owner]).toStrictEqual([
			true,
			'runner-a',
		])
		expect(() =>
			Reflect.apply(createWorkflowRunner, undefined, [
				{ storage: { ...storage, jobs: storage.snapshots } },
			]),
		).toThrow(expect.objectContaining({ name: 'WorkflowError', code: 'SCHEDULE' }))
		await runner.destroy()
	})

	it('draws a distinct non-empty `owner` token for each durable runner it mounts without one, and journals every entry of a run under that token', async () => {
		const storages = [createInMemoryWorkflowStorage(), createInMemoryWorkflowStorage()]
		const runners = storages.map((storage) =>
			createWorkflowRunner({ storage, functions: { compile: () => null } }),
		)
		const definition = {
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		}
		const results = await Promise.all(runners.map((runner) => runner.execute(definition)))
		const owners = await Promise.all(
			storages.map(async (storage) => [
				...new Set((await storage.journal.load('release')).map((entry) => entry.owner)),
			]),
		)
		expect(results.map((result) => result.durable)).toStrictEqual([true, true])
		expect(owners.map((tokens) => tokens.length)).toStrictEqual([1, 1])
		expect(owners.flat().every((token) => token.length > 0)).toBe(true)
		expect(new Set(owners.flat()).size).toBe(2)
		await Promise.all(runners.map((runner) => runner.destroy()))
	})

	it('passes the supplied clock to the runner it mounts', async () => {
		const runner = createWorkflowRunner({ now: () => 7, functions: { compile: () => null } })
		const result = await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		expect(result.results.map((entry) => entry.timestamp)).toStrictEqual([7])
		await runner.destroy()
	})

	it('stamps each result from the `Date.now` function when no clock is passed', async () => {
		const runner = createWorkflowRunner({ functions: { compile: () => null } })
		const before = Date.now()
		const result = await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		const stamp = requireValue(result.results[0]).timestamp
		expect(stamp).toBeGreaterThanOrEqual(before)
		expect(stamp).toBeLessThanOrEqual(Date.now())
		await runner.destroy()
	})

	it('decides every run through the `lifecycle` option it is passed', async () => {
		const decisions = createRecorder<readonly [string]>()
		const runner = createWorkflowRunner({
			lifecycle: {
				definitions: LIFECYCLE_FIXTURE.definitions,
				transition: (subject) => {
					decisions.handler('transition')
					return LIFECYCLE_FIXTURE.transition(subject)
				},
				derive: (presence) => {
					decisions.handler('derive')
					return LIFECYCLE_FIXTURE.derive(presence)
				},
				admit: (subject) => {
					decisions.handler('admit')
					return LIFECYCLE_FIXTURE.admit(subject)
				},
				settle: (subject) => {
					decisions.handler('settle')
					return LIFECYCLE_FIXTURE.settle(subject)
				},
			},
			functions: { compile: () => null },
		})
		const result = await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		expect(result.status).toBe('completed')
		expect(
			Array.from(new Set(decisions.calls.map(([decision]) => decision))).toSorted(),
		).toStrictEqual(['admit', 'derive', 'settle', 'transition'])
		await runner.destroy()
	})

	it('passes the `error` hook to the runner emitter', async () => {
		const errors = createRecorder<readonly [unknown, string]>()
		const runner = createWorkflowRunner({
			on: {
				finish: () => {
					throw new Error('listener broke')
				},
			},
			error: errors.handler,
			functions: { compile: () => null },
		})
		const result = await runner.execute({
			id: 'release',
			name: 'Release',
			phases: [
				{
					id: 'build',
					name: 'Build',
					tasks: [{ id: 'compile', name: 'Compile', behavior: 'compile' }],
				},
			],
		})
		expect(result.status).toBe('completed')
		expect(errors.calls).toMatchObject([[{ message: 'listener broke' }, 'finish']])
		await runner.destroy()
	})

	it('mounts the runner on resolved fields, so the constructor refuses a bag without a pacer', () => {
		expect(() => Reflect.construct(WorkflowRunner, [{}])).toThrow(
			expect.objectContaining({ code: 'SCHEDULE', context: { door: 'new WorkflowRunner' } }),
		)
	})

	it('throws a `SCHEDULE` error naming the factory for a malformed pacer', () => {
		expect(() => createWorkflowRunner({ pacer: Object({ yield: 'now' }) })).toThrow(
			expect.objectContaining({ code: 'SCHEDULE', context: { door: 'createWorkflowRunner' } }),
		)
	})
})

describe('createWorkflowPersistence', () => {
	it('returns a `WorkflowPersistence` writer that resumes after the sequence it receives', async () => {
		const storage = createInMemoryWorkflowStorage()
		const workflow = createWorkflow({ id: 'release', name: 'Release', phases: [] })
		const persistence = createWorkflowPersistence({
			workflow,
			storage,
			owner: 'runner-a',
			now: () => 3,
			sequence: 2,
		})
		expect(persistence).toBeInstanceOf(WorkflowPersistence)
		expect([
			await persistence.record({ event: 'restore', path: [] }),
			persistence.sequence,
		]).toStrictEqual([true, 3])
	})

	it('throws a `SCHEDULE` error naming the class door for a fractional `sequence` option', () => {
		const storage = createInMemoryWorkflowStorage()
		const workflow = createWorkflow({ id: 'release', name: 'Release', phases: [] })
		expect(() =>
			createWorkflowPersistence({
				workflow,
				storage,
				owner: 'runner-a',
				now: () => 3,
				sequence: 1.5,
			}),
		).toThrow(
			expect.objectContaining({
				code: 'SCHEDULE',
				context: expect.objectContaining({ door: 'new WorkflowPersistence' }),
			}),
		)
	})
})
