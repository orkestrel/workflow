import type { WorkflowDefinition, WorkflowEntryInput } from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { requireValue, waitForCondition } from '@orkestrel/test'
import {
	buildClaimError,
	buildEntryId,
	createInMemoryWorkflowStorage,
	createWorkflow,
	isWorkflowError,
	JOURNAL_RETRIES,
	WorkflowPersistence,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	BUSY_ERROR,
	FULL_DISK_ERROR,
	RefusingSnapshotStore,
	ScriptedJournalStore,
} from '../../setup.js'

const RELEASE_DEFINITION: WorkflowDefinition = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
})
const START_ENTRY: WorkflowEntryInput = Object.freeze({
	event: 'start',
	path: ['build', 'compile'],
	attempt: 1,
})

describe('WorkflowPersistence', () => {
	it('appends each entry at the next sequence under its owner token and the injected clock', async () => {
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const storage = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow,
			storage,
			owner: 'runner-a',
			now: () => 7,
		})
		const before = persistence.sequence
		const stored = [
			await persistence.record({ event: 'execute', path: [], snapshot: workflow.snapshot() }),
			await persistence.record({ event: 'pause', path: [] }),
		]
		expect({ before, stored, after: persistence.sequence, fault: persistence.fault }).toStrictEqual(
			{
				before: undefined,
				stored: [true, true],
				after: 1,
				fault: undefined,
			},
		)
		expect(
			(await storage.journal.load('release')).map((entry) => [
				entry.id,
				entry.owner,
				entry.timestamp,
				entry.event,
			]),
		).toStrictEqual([
			['release:0000000000000000', 'runner-a', 7, 'execute'],
			['release:0000000000000001', 'runner-a', 7, 'pause'],
		])
	})

	it('resumes after the sequence a recovered run passes', async () => {
		const storage = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage,
			owner: 'runner-a',
			now: () => 1,
			sequence: 4,
		})
		expect([
			persistence.sequence,
			await persistence.record({ event: 'restore', path: [] }),
		]).toStrictEqual([4, true])
		expect((await storage.journal.load('release')).map((entry) => entry.sequence)).toStrictEqual([
			5,
		])
	})

	it('stores the entry of the writer that wins a race for one sequence, and rejects the loser with a `CLAIM` code and an `initial` fault', async () => {
		const storage = createInMemoryWorkflowStorage()
		const owners = ['runner-a', 'runner-b']
		const writers = owners.map(
			(owner) =>
				new WorkflowPersistence({
					workflow: createWorkflow(RELEASE_DEFINITION),
					storage,
					owner,
					now: () => 1,
				}),
		)
		const outcomes = await Promise.allSettled(
			writers.map((writer) =>
				writer.record({
					event: 'execute',
					path: [],
					snapshot: createWorkflow(RELEASE_DEFINITION).snapshot(),
				}),
			),
		)
		const rejected = outcomes.flatMap((outcome) =>
			outcome.status === 'rejected' ? [outcome.reason] : [],
		)
		const winners = owners.filter((_owner, index) => outcomes[index]?.status === 'fulfilled')
		expect(outcomes.map((outcome) => outcome.status).toSorted()).toStrictEqual([
			'fulfilled',
			'rejected',
		])
		expect(rejected.map((error) => isWorkflowError(error) && error.code)).toStrictEqual(['CLAIM'])
		expect((await storage.journal.load('release')).map((entry) => entry.owner)).toStrictEqual(
			winners,
		)
		expect(writers.map((writer) => writer.fault?.checkpoint).toSorted()).toStrictEqual([
			'initial',
			undefined,
		])
	})

	it("rejects with the store's own `CLAIM` error and reads nothing when the store refuses the claim", async () => {
		const claim = buildClaimError(buildEntryId('release', 0))
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, { refusal: claim })
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		await expect(
			persistence.record({
				event: 'execute',
				path: [],
				snapshot: createWorkflow(RELEASE_DEFINITION).snapshot(),
			}),
		).rejects.toBe(claim)
		expect([journal.loads.count, persistence.fault?.checkpoint]).toStrictEqual([0, 'initial'])
	})

	it('reads a write the journal stored before it rejected as stored through one read of the whole run', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: FULL_DISK_ERROR,
			stored: true,
		})
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		expect(await persistence.record(START_ENTRY)).toBe(true)
		expect([persistence.sequence, persistence.fault, journal.loads.calls]).toStrictEqual([
			0,
			undefined,
			[['release', undefined]],
		])
	})

	it('reads the run past the last stored sequence when a later write rejects after it stored', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: FULL_DISK_ERROR,
			event: 'start',
			stored: true,
		})
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const persistence = new WorkflowPersistence({
			workflow,
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		const stored = [
			await persistence.record({ event: 'execute', path: [], snapshot: workflow.snapshot() }),
			await persistence.record(START_ENTRY),
		]
		expect([stored, persistence.sequence, journal.loads.calls]).toStrictEqual([
			[true, true],
			1,
			[['release', 0]],
		])
	})

	it('rejects with a `CLAIM` code when the owner read finds another writer at the written sequence', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: FULL_DISK_ERROR,
			stored: true,
			owner: 'runner-b',
		})
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		await expect(persistence.record(START_ENTRY)).rejects.toMatchObject({
			code: 'CLAIM',
			cause: FULL_DISK_ERROR,
		})
		expect([persistence.fault?.checkpoint, journal.loads.count]).toStrictEqual(['attempt', 1])
	})

	it('rejects with a `CLAIM` code when the owner read finds an earlier run under its own owner token at another timestamp', async () => {
		const inner = createInMemoryWorkflowStorage()
		const earlier = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: inner,
			owner: 'runner-a',
			now: () => 1,
		})
		await earlier.record({
			event: 'execute',
			path: [],
			snapshot: createWorkflow(RELEASE_DEFINITION).snapshot(),
		})
		const journal = new ScriptedJournalStore(inner.journal, { refusal: BUSY_ERROR, limit: 1 })
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 2,
		})
		await expect(
			persistence.record({
				event: 'execute',
				path: [],
				snapshot: createWorkflow(RELEASE_DEFINITION).snapshot(),
			}),
		).rejects.toMatchObject({ code: 'CLAIM', cause: BUSY_ERROR })
		expect([
			persistence.sequence,
			persistence.fault?.checkpoint,
			journal.saves.count,
			(await inner.journal.load('release')).map((entry) => [entry.owner, entry.timestamp]),
		]).toStrictEqual([undefined, 'initial', 1, [['runner-a', 1]]])
	})

	it('reads its own landed write as stored under an advancing clock when the save rejects after it stored', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: BUSY_ERROR,
			stored: true,
		})
		const ticks = [5, 6, 7].values()
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => ticks.next().value ?? 0,
		})
		expect(await persistence.record(START_ENTRY)).toBe(true)
		expect([
			persistence.sequence,
			persistence.fault,
			journal.saves.count,
			(await inner.journal.load('release')).map((entry) => [entry.owner, entry.timestamp]),
		]).toStrictEqual([0, undefined, 1, [['runner-a', 5]]])
	})

	it('reads a first attempt that lands after its read as stored when the retry is refused, under an advancing clock', async () => {
		const inner = createInMemoryWorkflowStorage()
		const gate = new AbortController()
		const held = new ScriptedJournalStore(inner.journal, { refusal: BUSY_ERROR, gate: gate.signal })
		const journal = new ScriptedJournalStore(held, { refusal: BUSY_ERROR, limit: 1 })
		const ticks = [5, 6, 7].values()
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => ticks.next().value ?? 0,
		})
		const recorded = persistence.record(START_ENTRY)
		await waitForCondition('the retry reached the held store', () => held.saves.count === 1)
		const [first] = requireValue(journal.saves.calls[0], 'Missing first save')
		await inner.journal.save(first)
		gate.abort()
		expect(await recorded).toBe(true)
		expect([
			persistence.sequence,
			persistence.fault,
			journal.saves.calls.map(([entry]) => entry.timestamp),
			(await inner.journal.load('release')).map((entry) => [entry.owner, entry.timestamp]),
		]).toStrictEqual([0, undefined, [5, 5], [['runner-a', 5]]])
	})

	it.for([
		['an unstored non-retryable refusal', FULL_DISK_ERROR, undefined],
		['a failed owner read', BUSY_ERROR, FULL_DISK_ERROR],
	] as const)(
		'keeps the first failed write as an `attempt` fault and writes nothing after %s',
		async ([, refusal, loadRefusal]) => {
			const inner = createInMemoryWorkflowStorage()
			const journal = new ScriptedJournalStore(inner.journal, {
				refusal,
				...pickDefined({ loadRefusal }),
			})
			const persistence = new WorkflowPersistence({
				workflow: createWorkflow(RELEASE_DEFINITION),
				storage: { ...inner, journal },
				owner: 'runner-a',
				now: () => 1,
			})
			const outcomes = [
				await persistence.record(START_ENTRY),
				await persistence.record({ event: 'pause', path: [] }),
			]
			expect({
				outcomes,
				saves: journal.saves.count,
				fault: persistence.fault,
				final: await persistence.finalize(),
			}).toStrictEqual({
				outcomes: [false, false],
				saves: 1,
				fault: { checkpoint: 'attempt', message: refusal.message, task: 'compile', attempt: 1 },
				final: false,
			})
			expect(await inner.snapshots.get('release')).toBeUndefined()
		},
	)

	it.for([
		[JOURNAL_RETRIES, true, undefined, 4, 3],
		[JOURNAL_RETRIES + 1, false, 'attempt', 4, 4],
	] as const)(
		'writes again up to the retry bound after %s retryable refusals and answers %s',
		async ([limit, stored, checkpoint, saves, loads]) => {
			const inner = createInMemoryWorkflowStorage()
			const journal = new ScriptedJournalStore(inner.journal, { refusal: BUSY_ERROR, limit })
			const persistence = new WorkflowPersistence({
				workflow: createWorkflow(RELEASE_DEFINITION),
				storage: { ...inner, journal },
				owner: 'runner-a',
				now: () => 1,
			})
			expect(await persistence.record(START_ENTRY)).toBe(stored)
			expect([
				journal.saves.count,
				journal.loads.count,
				persistence.fault?.checkpoint,
			]).toStrictEqual([saves, loads, checkpoint])
		},
	)

	it('caches the snapshot at the last stored sequence after every earlier write settles', async () => {
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const storage = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow,
			storage,
			owner: 'runner-a',
			now: () => 1,
		})
		void persistence.record({ event: 'execute', path: [], snapshot: workflow.snapshot() })
		void persistence.record({ event: 'pause', path: [] })
		expect(await persistence.finalize()).toBe(true)
		const entries = await storage.journal.load('release')
		expect((await storage.snapshots.get('release'))?.sequence).toBe(entries.at(-1)?.sequence)
		expect(entries).toHaveLength(2)
	})

	it('caches no snapshot and keeps no fault when the `finalize` method runs before any entry is stored', async () => {
		const storage = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage,
			owner: 'runner-a',
			now: () => 1,
		})
		expect([
			await persistence.finalize(),
			persistence.fault,
			await storage.snapshots.get('release'),
		]).toStrictEqual([false, undefined, undefined])
	})

	it('keeps a `final` fault when the snapshot write fails', async () => {
		const inner = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE_DEFINITION),
			storage: {
				...inner,
				snapshots: new RefusingSnapshotStore(inner.snapshots, FULL_DISK_ERROR),
			},
			owner: 'runner-a',
			now: () => 1,
		})
		await persistence.record({ event: 'restore', path: [] })
		expect([await persistence.finalize(), persistence.fault]).toStrictEqual([
			false,
			{ checkpoint: 'final', message: FULL_DISK_ERROR.message },
		])
	})

	it('records the caller edits of the workflow and of each phase with a phase path or a task path until it detaches', async () => {
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const storage = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow,
			storage,
			owner: 'runner-a',
			now: () => 1,
		})
		workflow.add({
			id: 'ship',
			name: 'Ship',
			tasks: [{ id: 'upload', name: 'Upload', retries: 1 }],
		})
		const ship = workflow.phase('ship')
		ship?.add({ id: 'notify', name: 'Notify' })
		workflow.update('ship', { name: 'Deliver' })
		ship?.update('notify', { description: 'Mail' })
		ship?.move('notify', 0)
		ship?.remove('upload')
		workflow.move('ship', 0)
		workflow.remove('ship')
		persistence.detach()
		persistence.detach()
		workflow.add({ id: 'late', name: 'Late', tasks: [] })
		await persistence.finalize()
		expect(
			(await storage.journal.load('release')).map(({ event, path, definition, index, patch }) => ({
				event,
				path,
				definition,
				index,
				patch,
			})),
		).toEqual([
			{
				event: 'add',
				path: ['ship'],
				definition: {
					id: 'ship',
					name: 'Ship',
					tasks: [{ id: 'upload', name: 'Upload', retries: 1 }],
					bail: false,
				},
				index: 1,
				patch: undefined,
			},
			{
				event: 'add',
				path: ['ship', 'notify'],
				definition: { id: 'notify', name: 'Notify' },
				index: 1,
				patch: undefined,
			},
			{
				event: 'update',
				path: ['ship'],
				definition: undefined,
				index: undefined,
				patch: { name: 'Deliver', bail: false },
			},
			{
				event: 'update',
				path: ['ship', 'notify'],
				definition: undefined,
				index: undefined,
				patch: { name: 'Notify', description: 'Mail' },
			},
			{
				event: 'move',
				path: ['ship', 'notify'],
				definition: undefined,
				index: 0,
				patch: undefined,
			},
			{
				event: 'remove',
				path: ['ship', 'upload'],
				definition: undefined,
				index: undefined,
				patch: undefined,
			},
			{ event: 'move', path: ['ship'], definition: undefined, index: 0, patch: undefined },
			{
				event: 'remove',
				path: ['ship'],
				definition: undefined,
				index: undefined,
				patch: undefined,
			},
		])
	})

	it('records the caller edits of a phase the workflow held when the writer was built', async () => {
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const storage = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow,
			storage,
			owner: 'runner-a',
			now: () => 1,
		})
		workflow.phase('build')?.add({ id: 'lint', name: 'Lint' })
		await persistence.finalize()
		expect(
			(await storage.journal.load('release')).map((entry) => [entry.event, entry.path.join('/')]),
		).toStrictEqual([['add', 'build/lint']])
	})

	it('keeps a failed caller-edit write as a `change` fault and stores no later entry', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: FULL_DISK_ERROR,
			event: 'add',
		})
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const persistence = new WorkflowPersistence({
			workflow,
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		workflow.add({ id: 'ship', name: 'Ship', tasks: [] })
		expect([
			await persistence.record(START_ENTRY),
			persistence.fault,
			journal.saves.calls.map(([entry]) => entry.event),
			await inner.journal.load('release'),
		]).toStrictEqual([
			false,
			{ checkpoint: 'change', message: FULL_DISK_ERROR.message },
			['add'],
			[],
		])
	})

	it('throws a `SCHEDULE` error naming the class door for an empty `owner` token and for a negative `sequence` field', () => {
		const storage = createInMemoryWorkflowStorage()
		const workflow = createWorkflow(RELEASE_DEFINITION)
		const refusal = expect.objectContaining({
			code: 'SCHEDULE',
			context: { door: 'new WorkflowPersistence' },
		})
		expect(() => new WorkflowPersistence({ workflow, storage, owner: '', now: () => 1 })).toThrow(
			refusal,
		)
		expect(
			() =>
				new WorkflowPersistence({
					workflow,
					storage,
					owner: 'runner-a',
					now: () => 1,
					sequence: -1,
				}),
		).toThrow(refusal)
	})
})
