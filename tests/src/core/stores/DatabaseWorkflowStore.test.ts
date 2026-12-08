import type { TableInterface } from '@orkestrel/database'
import type { WorkflowSnapshotRow } from '@src/core'
import { rawShape, stringShape } from '@orkestrel/contract'
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import {
	createDatabaseWorkflowStore,
	createWorkflow,
	DatabaseWorkflowStore,
	createRestoredWorkflow,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildReleaseDefinition,
	buildWorkflowDefinition,
	settleSnapshot,
	STORE_RESTORE_FUNCTIONS,
	STORE_SNAPSHOT_CASES,
	ROUND_TRIP_TIMEOUT_MS,
} from '../../../setup.js'

// A higher per-test timeout for the `runner.execute`-driven round-trips below. The run is a
// GENUINELY real-async integration round-trip — a live W-b tree built + driven through the
// substrate `createRunner`/`Queue` (a cooperative wake-park loop awaiting real promises across many
// microtask turns), the per-task abort fold, the emitter cascade, a full snapshot serialize, AND a
// real `databases` driver round-trip on every `set` / `get`. Pacing is already made deterministic
// by an injected `createRecordingScheduler` (no wall-clock `setTimeout`), but the chain itself
// cannot be made instantaneous without MOCKING the unit under test (forbidden). Under
// full-`src:core`-project parallel load (~105 test files across the fork pool saturating every CPU),
// that real-async chain — which finishes in well under a millisecond in isolation — can be
// event-loop-starved past vitest's 5s default and flake. A generous ceiling (6× the default)
// absorbs worst-case starvation while still failing fast on a genuine hang (a real deadlock never
// settles, so 30s still catches it). Scoped to the real-async tests only (a measured
// setting with a current reason); the synchronous store tests keep the fast default.

// src/core/workflows/stores/DatabaseWorkflowStore.ts — the durable, driver-pluggable twin of the
// plain-Map InMemoryWorkflowStore behind the WorkflowStoreInterface seam (get / set / delete, async,
// keyed by a snapshot's own id). It persists the W-a WorkflowSnapshot as ONE OPAQUE JSON column
// over a `databases` table (driver default = createInMemoryDriver), narrowing the column back to a
// WorkflowSnapshot on `get` (the boundary narrow). Exercised over a REAL memory driver, with
// REAL WorkflowSnapshot values (NO mocks) — a real WorkflowDefinition, a real all-pending
// snapshot AND a real SETTLED snapshot driven through createWorkflowRunner().execute (so recorded
// statuses / results / bail are exercised); restore is the shipped createRestoredWorkflow, never re-rolled.

// The real two-phase `release` WorkflowDefinition (`buildReleaseDefinition`), its by-name handler
// map, and the deterministic `settleSnapshot` driver (paced by an injected recording scheduler so
// the run is wall-clock-free) all live in `tests/setup.ts` — the SAME shared store-test
// fixture the Memory twin drives, so the definition + run stay in one place.

describe('DatabaseWorkflowStore — set → get round-trip (one opaque JSON column)', () => {
	// Exercise BOTH the all-pending snapshot and the SETTLED one, proving the store persists each
	// faithfully through the JSON column and a restore from the retrieved snapshot rebuilds an
	// IDENTICAL live tree. A genuine driver round-trip (through `databases`), not a Map shortcut.

	it.for(STORE_SNAPSHOT_CASES)(
		'persists and restores identical snapshot for %s',
		{ timeout: ROUND_TRIP_TIMEOUT_MS },
		async ([, make]) => {
			const store = createDatabaseWorkflowStore(createInMemoryDriver())
			const snapshot = await make()

			await store.set(snapshot)
			const got = await store.get(snapshot.id)

			// The retrieved snapshot deep-equals what was stored — the opaque column round-trips it
			// losslessly (it is pure JSON DATA by construction).
			expect(got).toEqual(snapshot)
			// Narrow `got` through an early-return guard (no `!`); the `toEqual` above already proved it.
			expect(got).toBeDefined()
			if (got === undefined) throw new Error('expected stored snapshot')
			// Restoring from the RETRIEVED snapshot yields an IDENTICAL live tree — its own
			// re-serialization deep-equals the original (structure + every node's status + recorded
			// results + positional order + bail/override survived the column round-trip).
			expect(
				createRestoredWorkflow(got, { functions: STORE_RESTORE_FUNCTIONS }).snapshot(),
			).toEqual(snapshot)
		},
	)

	it(
		'carries real completed statuses and recorded results on the settled snapshot',
		async () => {
			// Guards the "settled" case is non-vacuous: the run genuinely settled with results, so the
			// round-trip above exercises recorded outcomes (not an all-pending tree in disguise).
			const snapshot = await settleSnapshot(buildReleaseDefinition())
			expect(snapshot.status).toBe('completed')
			const tasks = snapshot.phases.flatMap((phase) => phase.tasks)
			expect(tasks.map((task) => task.status)).toEqual(['completed', 'completed', 'completed'])
			expect(tasks.every((task) => task.result !== undefined)).toBe(true)
		},
		ROUND_TRIP_TIMEOUT_MS,
	)
})

describe('DatabaseWorkflowStore — mid-manual-drive + paused round-trips (paused/destroyed never persist)', () => {
	it(
		'round-trips node statuses and phase concurrency for a snapshot taken mid-run',
		async () => {
			const store = createDatabaseWorkflowStore(createInMemoryDriver())
			const workflow = createWorkflow(buildReleaseDefinition())
			workflow.phase('build')?.task('compile')?.start()
			workflow.phase('build')?.task('compile')?.complete('built')
			const snapshot = workflow.snapshot()
			expect(snapshot.phases[0]?.tasks[0]?.status).toBe('completed')
			expect(snapshot.phases[0]?.tasks[1]?.status).toBe('pending')
			expect(snapshot.status).toBe('running')

			await store.set(snapshot)
			const got = await store.get(snapshot.id)
			expect(got).toEqual(snapshot)
			expect(got).toBeDefined()
			if (got === undefined) throw new Error('expected stored snapshot')
			const restored = createRestoredWorkflow(got, { functions: STORE_RESTORE_FUNCTIONS })
			expect(restored.phase('build')?.task('compile')?.status).toBe('completed')
			expect(restored.phase('build')?.task('lint')?.status).toBe('pending')
			expect(restored.status).toBe('running')
		},
		ROUND_TRIP_TIMEOUT_MS,
	)

	it(
		'round-trips a paused workflow snapshot while excluding paused and destroyed flags',
		async () => {
			const store = createDatabaseWorkflowStore(createInMemoryDriver())
			const definition = buildWorkflowDefinition({
				phases: [
					{
						id: 'p',
						name: 'P',
						concurrency: 3,
						tasks: [{ id: 't', name: 'T', behavior: 'f' }],
					},
				],
			})
			const workflow = createWorkflow(definition)
			workflow.pause()
			expect(workflow.paused).toBe(true)
			const snapshot = workflow.snapshot()

			expect('paused' in snapshot).toBe(false)
			expect('destroyed' in snapshot).toBe(false)
			expect(JSON.stringify(snapshot)).not.toContain('"paused"')
			expect(JSON.stringify(snapshot)).not.toContain('"destroyed"')
			expect(snapshot.phases[0]?.concurrency).toBe(3)

			await store.set(snapshot)
			const got = await store.get(snapshot.id)
			expect(got).toEqual(snapshot)
			expect(got).toBeDefined()
			if (got === undefined) throw new Error('expected stored snapshot')
			const restored = createRestoredWorkflow(got, { functions: STORE_RESTORE_FUNCTIONS })
			expect(restored.paused).toBe(false)
			expect(restored.destroyed).toBe(false)
			expect(restored.phase('p')?.snapshot().concurrency).toBe(3)
		},
		ROUND_TRIP_TIMEOUT_MS,
	)
})

describe('DatabaseWorkflowStore — the declarative task trio (behavior/retries/timeout) round-trips', () => {
	it(
		'persists + restores behavior/retries/timeout through the opaque JSON column',
		async () => {
			const store = createDatabaseWorkflowStore(createInMemoryDriver())
			const definition = buildWorkflowDefinition({
				phases: [
					{
						id: 'p',
						name: 'P',
						tasks: [{ id: 't', name: 'T', behavior: 'compile', retries: 2, timeout: 500 }],
					},
				],
			})
			const workflow = createWorkflow(definition)
			const snapshot = workflow.snapshot()
			await store.set(snapshot)
			const got = await store.get(snapshot.id)
			expect(got).toBeDefined()
			if (got === undefined) throw new Error('expected stored snapshot')
			const restored = createRestoredWorkflow(got, { functions: STORE_RESTORE_FUNCTIONS })
			const task = restored.phase('p')?.task('t')
			expect(task?.behavior).toBe('compile')
			expect(task?.retries).toBe(2)
			expect(task?.timeout).toBe(500)
		},
		ROUND_TRIP_TIMEOUT_MS,
	)
})

describe('DatabaseWorkflowStore — upsert (set replaces under the same id)', () => {
	it(
		'replaces an existing snapshot when set is called with the same id',
		async () => {
			// `set` keys off the snapshot's OWN id (no separate id param), so re-setting the same id
			// REPLACES the row — proving insert-or-replace semantics, not an append (one row, most recent wins).
			const store = createDatabaseWorkflowStore(createInMemoryDriver())
			const pending = createWorkflow(buildReleaseDefinition()).snapshot()
			const settled = await settleSnapshot(buildReleaseDefinition())
			expect(settled.id).toBe(pending.id) // same workflow id

			await store.set(pending)
			await store.set(settled)
			expect(await store.get(pending.id)).toEqual(settled)
		},
		ROUND_TRIP_TIMEOUT_MS,
	)
})

describe('DatabaseWorkflowStore — delete & absent', () => {
	it('rejects a valid snapshot stored under a different row key with exact RESTORE evidence', async () => {
		const database = createDatabase({
			driver: createInMemoryDriver(),
			tables: { snapshots: { id: stringShape(), snapshot: rawShape({}) } },
		})
		const table: TableInterface<WorkflowSnapshotRow> = database.table('snapshots')
		const store = new DatabaseWorkflowStore(table)
		const snapshot = createWorkflow(buildReleaseDefinition('payload')).snapshot()
		await table.set({ id: 'requested', snapshot })

		const reading = store.get('requested')
		await expect(reading).rejects.toMatchObject({
			code: 'RESTORE',
			context: { requested: 'requested', payload: 'payload' },
		})
		await expect(reading).rejects.toThrow(
			'workflow snapshot "payload" does not match storage key "requested"',
		)
	})

	it('rejects a present corrupt row with the normalized RESTORE error', async () => {
		const database = createDatabase({
			driver: createInMemoryDriver(),
			tables: { snapshots: { id: stringShape(), snapshot: rawShape({}) } },
		})
		const table: TableInterface<WorkflowSnapshotRow> = database.table('snapshots')
		const store = new DatabaseWorkflowStore(table)
		await table.set({ id: 'corrupt', snapshot: { id: 'corrupt' } })

		await expect(store.get('corrupt')).rejects.toMatchObject({ code: 'RESTORE' })
	})

	it('deletes a stored snapshot so subsequent get returns undefined', async () => {
		const store = createDatabaseWorkflowStore(createInMemoryDriver())
		const snapshot = createWorkflow(buildReleaseDefinition()).snapshot()

		await store.set(snapshot)
		expect(await store.get(snapshot.id)).toBeDefined()

		await store.delete(snapshot.id)
		expect(await store.get(snapshot.id)).toBeUndefined()
	})

	it('ignores delete for an absent id without throwing', async () => {
		const store = createDatabaseWorkflowStore(createInMemoryDriver())
		await expect(store.delete('never-stored')).resolves.toBeUndefined()
	})

	it('returns undefined when getting an absent id', async () => {
		const store = createDatabaseWorkflowStore(createInMemoryDriver())
		expect(await store.get('never-stored')).toBeUndefined()
	})
})

describe('DatabaseWorkflowStore — driver-swap smoke (the memory driver default)', () => {
	// The store works the same over the default in-memory driver — the WorkflowStoreInterface seam
	// is driver-agnostic, so a JSON / SQLite / IndexedDB driver swaps in through the SAME interface (the
	// SessionStore / QueueStore driver-swap pattern). The default-driver factory overload (no arg)
	// builds an equivalent memory-backed store, so the same set → get round-trip holds.
	it(
		'persists and restores settled snapshots over the default memory driver',
		async () => {
			const store = createDatabaseWorkflowStore() // driver defaults to createInMemoryDriver()
			const snapshot = await settleSnapshot(buildReleaseDefinition())

			await store.set(snapshot)
			const got = await store.get(snapshot.id)
			expect(got).toEqual(snapshot)
			expect(got).toBeDefined()
			if (got === undefined) throw new Error('expected stored snapshot')
			// And it restores identically — the opaque-column persistence is faithful end-to-end.
			expect(
				createRestoredWorkflow(got, { functions: STORE_RESTORE_FUNCTIONS }).snapshot(),
			).toEqual(snapshot)
		},
		ROUND_TRIP_TIMEOUT_MS,
	)

	it(
		'isolates distinct workflow ids without cross-contamination',
		async () => {
			// A real durable store holds many run-states; distinct ids must not clobber each other.
			const store = createDatabaseWorkflowStore(createInMemoryDriver())
			const alpha = createWorkflow(buildReleaseDefinition('alpha')).snapshot()
			const beta = await settleSnapshot(buildReleaseDefinition('beta'))

			await store.set(alpha)
			await store.set(beta)

			expect(await store.get('alpha')).toEqual(alpha)
			expect(await store.get('beta')).toEqual(beta)
			// Dropping one leaves the other intact.
			await store.delete('alpha')
			expect(await store.get('alpha')).toBeUndefined()
			expect(await store.get('beta')).toEqual(beta)
		},
		ROUND_TRIP_TIMEOUT_MS,
	)
})
