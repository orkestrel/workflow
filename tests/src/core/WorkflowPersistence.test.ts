import type { WorkflowDefinition, WorkflowEntryInput } from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import {
	buildClaimError,
	buildEntryId,
	createInMemoryWorkflowStorage,
	createWorkflow,
	isWorkflowError,
	JOURNAL_RETRIES,
	WorkflowError,
	WorkflowPersistence,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { RefusingSnapshotStore, ScriptedJournalStore } from '../../setup.js'

const RELEASE: WorkflowDefinition = Object.freeze({
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
})
// A retryable refusal carries the `DRIVER` context the database store wraps in its cause.
const BUSY = new WorkflowError('Journal store save failed for a busy database', {
	code: 'STORAGE',
	cause: { code: 'DRIVER', context: { retryable: true } },
})
const BROKEN = new WorkflowError('Journal store save failed on a full disk', {
	code: 'STORAGE',
	cause: new Error('disk full'),
})
const START: WorkflowEntryInput = Object.freeze({
	event: 'start',
	path: ['build', 'compile'],
	attempt: 1,
})

describe('WorkflowPersistence', () => {
	it('appends each entry at the next sequence under its owner token and the injected clock', async () => {
		const workflow = createWorkflow(RELEASE)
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
			workflow: createWorkflow(RELEASE),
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

	it('stores one entry for one sequence when two writers of one run race, and rejects the loser with a `CLAIM` code', async () => {
		const storage = createInMemoryWorkflowStorage()
		const writers = ['runner-a', 'runner-b'].map(
			(owner) =>
				new WorkflowPersistence({
					workflow: createWorkflow(RELEASE),
					storage,
					owner,
					now: () => 1,
				}),
		)
		const outcomes = await Promise.allSettled(
			writers.map((writer) =>
				writer.record({ event: 'execute', path: [], snapshot: createWorkflow(RELEASE).snapshot() }),
			),
		)
		const rejected = outcomes.flatMap((outcome) =>
			outcome.status === 'rejected' ? [outcome.reason] : [],
		)
		expect(outcomes.map((outcome) => outcome.status).toSorted()).toStrictEqual([
			'fulfilled',
			'rejected',
		])
		expect(rejected.map((error) => isWorkflowError(error) && error.code)).toStrictEqual(['CLAIM'])
		expect((await storage.journal.load('release')).map((entry) => entry.owner)).toHaveLength(1)
		expect(writers.map((writer) => writer.fault?.checkpoint)).toContain('initial')
	})

	it("rejects with the store's own `CLAIM` error and reads nothing when the store refuses the claim", async () => {
		const claim = buildClaimError(buildEntryId('release', 0))
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, { refusal: claim })
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		await expect(
			persistence.record({
				event: 'execute',
				path: [],
				snapshot: createWorkflow(RELEASE).snapshot(),
			}),
		).rejects.toBe(claim)
		expect([journal.loads.count, persistence.fault?.checkpoint]).toStrictEqual([0, 'initial'])
	})

	it('reads a write the journal stored before it rejected as stored through the owner read', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, { refusal: BROKEN, stored: true })
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		expect(await persistence.record(START)).toBe(true)
		expect([persistence.sequence, persistence.fault]).toStrictEqual([0, undefined])
	})

	it('rejects with a `CLAIM` code when the owner read finds another writer at the written sequence', async () => {
		const inner = createInMemoryWorkflowStorage()
		const journal = new ScriptedJournalStore(inner.journal, {
			refusal: BROKEN,
			stored: true,
			owner: 'runner-b',
		})
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE),
			storage: { ...inner, journal },
			owner: 'runner-a',
			now: () => 1,
		})
		await expect(persistence.record(START)).rejects.toMatchObject({ code: 'CLAIM', cause: BROKEN })
		expect(persistence.fault?.checkpoint).toBe('attempt')
	})

	it.for([
		['an unstored non-retryable refusal', BROKEN, undefined],
		['a failed owner read', BUSY, BROKEN],
	] as const)(
		'keeps the first failed write as an `attempt` fault and writes nothing after %s',
		async ([, refusal, unreadable]) => {
			const inner = createInMemoryWorkflowStorage()
			const journal = new ScriptedJournalStore(inner.journal, {
				refusal,
				...pickDefined({ unreadable }),
			})
			const persistence = new WorkflowPersistence({
				workflow: createWorkflow(RELEASE),
				storage: { ...inner, journal },
				owner: 'runner-a',
				now: () => 1,
			})
			const outcomes = [
				await persistence.record(START),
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
		[JOURNAL_RETRIES, true, undefined],
		[JOURNAL_RETRIES + 1, false, 'attempt'],
	] as const)(
		'writes again up to the retry bound after %i retryable refusals and answers %s',
		async ([refusals, stored, checkpoint]) => {
			const inner = createInMemoryWorkflowStorage()
			const journal = new ScriptedJournalStore(inner.journal, { refusal: BUSY, refusals })
			const persistence = new WorkflowPersistence({
				workflow: createWorkflow(RELEASE),
				storage: { ...inner, journal },
				owner: 'runner-a',
				now: () => 1,
			})
			expect(await persistence.record(START)).toBe(stored)
			expect([
				journal.saves.count,
				journal.loads.count,
				persistence.fault?.checkpoint,
			]).toStrictEqual([JOURNAL_RETRIES + 1, Math.min(refusals, JOURNAL_RETRIES + 1), checkpoint])
		},
	)

	it('caches the snapshot at the last stored sequence after every earlier write settles', async () => {
		const workflow = createWorkflow(RELEASE)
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

	it('keeps a `final` fault when the snapshot write fails', async () => {
		const inner = createInMemoryWorkflowStorage()
		const persistence = new WorkflowPersistence({
			workflow: createWorkflow(RELEASE),
			storage: { ...inner, snapshots: new RefusingSnapshotStore(inner.snapshots, BROKEN) },
			owner: 'runner-a',
			now: () => 1,
		})
		await persistence.record({ event: 'restore', path: [] })
		expect([await persistence.finalize(), persistence.fault]).toStrictEqual([
			false,
			{ checkpoint: 'final', message: BROKEN.message },
		])
	})

	it('records the caller edits of the workflow and of each phase with a phase path or a task path until it detaches', async () => {
		const workflow = createWorkflow(RELEASE)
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

	it('throws a `SCHEDULE` error for a malformed option', () => {
		const storage = createInMemoryWorkflowStorage()
		const workflow = createWorkflow(RELEASE)
		expect(() => new WorkflowPersistence({ workflow, storage, owner: '', now: () => 1 })).toThrow(
			expect.objectContaining({ code: 'SCHEDULE' }),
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
		).toThrow(expect.objectContaining({ code: 'SCHEDULE' }))
	})
})
