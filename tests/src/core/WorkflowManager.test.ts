import type {
	WorkflowDefinition,
	WorkflowInterface,
	WorkflowManagerInterface,
	WorkflowSnapshot,
} from '@src/core'
import {
	createLifecycle,
	isWorkflowError,
	Workflow,
	WorkflowError,
	WorkflowManager,
} from '@src/core'
import { captureError, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

const LIFECYCLE = createLifecycle()

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
}

const SOURCE = new WorkflowManager({ lifecycle: LIFECYCLE, now: () => 0 })

describe('WorkflowManager', () => {
	it('exposes exactly the members of the `WorkflowManagerInterface` interface', () => {
		expect(Object.getOwnPropertyNames(WorkflowManager.prototype).toSorted()).toStrictEqual(
			[
				'constructor',
				'count',
				'workflow',
				'workflows',
				'add',
				'open',
				'save',
				'remove',
				'clear',
			].toSorted(),
		)
	})

	it('mints a pending tree from a definition and stamps `created` from its clock', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE, now: () => 4_000 })
		expect(manager.count).toBe(0)
		const workflow = manager.add(RELEASE)
		expect(workflow).toBeInstanceOf(Workflow)
		expect(workflow.status).toBe('pending')
		expect(workflow.snapshot()).toMatchObject({ created: 4_000, updated: 4_000 })
		expect(manager.workflow('release')).toBe(workflow)
		expect(manager.workflow('draft')).toBeUndefined()
		expect(manager.workflows()).toStrictEqual([workflow])
	})

	it('lists workflows in insertion order and overwrites a repeated id', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE, now: () => 0 })
		const alpha = manager.add({ ...RELEASE, id: 'alpha' })
		const first = manager.add({ ...RELEASE, id: 'beta' })
		const second = manager.add({ ...RELEASE, id: 'beta', name: 'Beta again' })
		expect(manager.count).toBe(2)
		expect(manager.workflows()).toStrictEqual([alpha, second])
		expect(manager.workflow('beta')).not.toBe(first)
	})

	it('throws a `SCHEDULE` error for a malformed definition and keeps the registry', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE, now: () => 0 })
		const registered = manager.add(RELEASE)
		const malformed: unknown = { ...RELEASE, id: 'draft', stray: true }
		const error = captureError(() => Reflect.apply(manager.add, manager, [malformed]))
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
		expect(manager.workflows()).toStrictEqual([registered])
	})

	it('removes one id, a batch, or every id and reports whether each was present', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE, now: () => 0 })
		for (const id of ['alpha', 'beta', 'gamma', 'delta']) manager.add({ ...RELEASE, id })
		expect(manager.remove('alpha')).toBe(true)
		expect(manager.remove('alpha')).toBe(false)
		expect(manager.remove(['beta', 'missing'])).toBe(false)
		expect(manager.workflow('beta')).toBeUndefined()
		expect(manager.remove([])).toBe(true)
		expect(manager.count).toBe(2)
		manager.remove()
		expect(manager.count).toBe(0)
		manager.add(RELEASE)
		manager.clear()
		expect(manager.workflows()).toStrictEqual([])
	})

	it('resolves `open` and `save` without a store to registered ids and `false`', async () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE, now: () => 0 })
		const workflow = manager.add(RELEASE)
		expect(await manager.open('release')).toBe(workflow)
		expect(await manager.open('draft')).toBeUndefined()
		expect(await manager.save('release')).toBe(false)
	})

	it('saves a snapshot that a second manager opens into an equal tree', async () => {
		const stored = new Map<string, WorkflowSnapshot>()
		const managers = ['writer', 'reader'].map(
			() =>
				new WorkflowManager({
					store: {
						get: (id) => Promise.resolve(stored.get(id)),
						set: (snapshot) => Promise.resolve(void stored.set(snapshot.id, snapshot)),
						delete: (id) => Promise.resolve(void stored.delete(id)),
					},
					lifecycle: LIFECYCLE,
					now: () => 0,
				}),
		)
		const writer = requireValue(managers[0])
		const reader = requireValue(managers[1])
		const workflow = writer.add(RELEASE)
		workflow.phase('build')?.task('compile')?.start()
		expect(await writer.save('release')).toBe(true)
		expect(await writer.save('draft')).toBe(false)
		const opened = requireValue(await reader.open('release'))
		expect(opened.snapshot()).toEqual(workflow.snapshot())
		expect(opened.status).toBe('running')
		expect(reader.workflow('release')).toBe(opened)
		expect(await reader.open('release')).toBe(opened)
		expect(await reader.open('draft')).toBeUndefined()
	})

	it('shares one store read and one live tree across same-id misses', async () => {
		const read = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const gets: string[] = []
		const manager = new WorkflowManager({
			store: {
				get: (id) => {
					gets.push(id)
					return read.promise
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const first = manager.open('release')
		const second = manager.open('release')
		expect(second).toBe(first)
		read.resolve(SOURCE.add(RELEASE).snapshot())
		expect(await first).toBe(await second)
		expect(gets).toStrictEqual(['release'])
		expect(manager.workflow('release')).toBe(await first)
	})

	it('reserves a same-id `open` before a synchronous store read reenters', async () => {
		const managers: WorkflowManagerInterface[] = []
		const reentrant: Array<Promise<WorkflowInterface | undefined>> = []
		const manager = new WorkflowManager({
			store: {
				get: (id) => {
					reentrant.push(requireValue(managers[0]).open(id))
					return Promise.resolve(SOURCE.add(RELEASE).snapshot())
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		managers.push(manager)
		const opening = manager.open('release')
		expect(reentrant).toStrictEqual([opening])
		expect(await opening).toBe(manager.workflow('release'))
	})

	it('answers every pending `open` with a concurrent same-id `add`', async () => {
		const read = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const manager = new WorkflowManager({
			store: {
				get: () => read.promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const first = manager.open('release')
		const second = manager.open('release')
		const added = manager.add({ ...RELEASE, name: 'Added' })
		read.resolve(SOURCE.add(RELEASE).snapshot())
		expect(await first).toBe(added)
		expect(await second).toBe(added)
		expect(manager.workflow('release')).toBe(added)
	})

	it('keeps a concurrent `add` that snapshot traversal reenters during restore', async () => {
		const read = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const manager = new WorkflowManager({
			store: {
				get: () => read.promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const added: WorkflowInterface[] = []
		const traversed = new Proxy(SOURCE.add(RELEASE).snapshot(), {
			getOwnPropertyDescriptor: (target, property) => {
				if (property === 'id' && added.length === 0) {
					added.push(manager.add({ ...RELEASE, name: 'Added' }))
				}
				return Reflect.getOwnPropertyDescriptor(target, property)
			},
		})
		const opening = manager.open('release')
		read.resolve(traversed)
		expect(await opening).toBe(added[0])
		expect(manager.workflow('release')).toBe(added[0])
	})

	it('lets a reentrant `clear` outrank a failed snapshot traversal', async () => {
		const read = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const manager = new WorkflowManager({
			store: {
				get: () => read.promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const traversed = new Proxy(SOURCE.add(RELEASE).snapshot(), {
			ownKeys: () => {
				manager.clear()
				throw new Error('snapshot traversal failed')
			},
		})
		const opening = manager.open('release')
		read.resolve(traversed)
		await expect(opening).resolves.toBeUndefined()
		expect(manager.workflow('release')).toBeUndefined()
	})

	it('drops an earlier read on `remove` or `clear` and registers only the later read', async () => {
		const reads = [
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
		]
		const pending = [...reads]
		const manager = new WorkflowManager({
			store: {
				get: () => requireValue(pending.shift()).promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const snapshot = SOURCE.add(RELEASE).snapshot()
		const removed = manager.open('release')
		expect(manager.remove('release')).toBe(false)
		const cleared = manager.open('release')
		manager.clear()
		const fresh = manager.open('release')
		for (const read of reads) read.resolve(snapshot)
		expect(await removed).toBeUndefined()
		expect(await cleared).toBeUndefined()
		expect(await fresh).toBe(manager.workflow('release'))
		expect(manager.count).toBe(1)
	})

	it('retries a later `open` after a miss or a store rejection', async () => {
		const fault = new Error('read failed')
		const reads = [
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
		]
		const pending = [...reads]
		const manager = new WorkflowManager({
			store: {
				get: () => requireValue(pending.shift()).promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const missed = manager.open('release')
		requireValue(reads[0]).resolve(undefined)
		expect(await missed).toBeUndefined()
		const failed = manager.open('release')
		requireValue(reads[1]).reject(fault)
		await expect(failed).rejects.toMatchObject({ code: 'STORAGE', cause: fault })
		const retried = manager.open('release')
		requireValue(reads[2]).resolve(SOURCE.add(RELEASE).snapshot())
		expect(await retried).toBe(manager.workflow('release'))
		expect(pending).toStrictEqual([])
	})

	it('drops a pending read of an unregistered id on `remove` with no argument', async () => {
		const read = Promise.withResolvers<WorkflowSnapshot | undefined>()
		const manager = new WorkflowManager({
			store: {
				get: () => read.promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const opening = manager.open('release')
		manager.remove()
		read.resolve(SOURCE.add(RELEASE).snapshot())
		expect(await opening).toBeUndefined()
		expect(manager.workflow('release')).toBeUndefined()
	})

	it('resolves the winner of a later `add`, `remove`, or `clear` when the earlier store read rejects', async () => {
		const reads = [
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
			Promise.withResolvers<WorkflowSnapshot | undefined>(),
		]
		const pending = [...reads]
		const manager = new WorkflowManager({
			store: {
				get: () => requireValue(pending.shift()).promise,
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const added = manager.open('release')
		const winner = manager.add(RELEASE)
		requireValue(reads[0]).reject(new Error('read failed'))
		expect(await added).toBe(winner)
		const removed = manager.open('draft')
		manager.remove('draft')
		requireValue(reads[1]).reject(new Error('read failed'))
		expect(await removed).toBeUndefined()
		const cleared = manager.open('ship')
		manager.clear()
		requireValue(reads[2]).reject(new Error('read failed'))
		expect(await cleared).toBeUndefined()
		expect(pending).toStrictEqual([])
	})

	it('rejects `open` with a `STORAGE` error carrying the store rejection and passes a `WorkflowError` through', async () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const plain = new Error('read failed')
		const corrupt = new WorkflowError('row is corrupt', { code: 'RESTORE' })
		const faults: unknown[] = [plain, proxy, corrupt]
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.reject(faults.shift()),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		const first = await manager.open('release').catch((error: unknown) => error)
		const second = await manager.open('release').catch((error: unknown) => error)
		const third = await manager.open('release').catch((error: unknown) => error)
		expect(first).toMatchObject({
			code: 'STORAGE',
			cause: plain,
			context: { id: 'release', operation: 'get' },
		})
		expect(isWorkflowError(second) && [second.code, Object.is(second.cause, proxy)]).toStrictEqual([
			'STORAGE',
			true,
		])
		expect(third).toBe(corrupt)
		expect(manager.count).toBe(0)
	})

	it('rejects `save` with a `STORAGE` error carrying the store rejection and passes a `WorkflowError` through', async () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const plain = new Error('write failed')
		const corrupt = new WorkflowError('row is corrupt', { code: 'RESTORE' })
		const faults: unknown[] = [plain, proxy, corrupt]
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: () => Promise.reject(faults.shift()),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		manager.add(RELEASE)
		const first = await manager.save('release').catch((error: unknown) => error)
		const second = await manager.save('release').catch((error: unknown) => error)
		const third = await manager.save('release').catch((error: unknown) => error)
		expect(first).toMatchObject({
			code: 'STORAGE',
			cause: plain,
			context: { id: 'release', operation: 'set' },
		})
		expect(isWorkflowError(second) && [second.code, Object.is(second.cause, proxy)]).toStrictEqual([
			'STORAGE',
			true,
		])
		expect(third).toBe(corrupt)
	})

	it('rejects a stored snapshot that names another id with `RESTORE` and registers neither', async () => {
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(SOURCE.add({ ...RELEASE, id: 'payload' }).snapshot()),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		await expect(manager.open('requested')).rejects.toMatchObject({
			code: 'RESTORE',
			context: { id: 'requested', stored: 'payload' },
		})
		expect(manager.count).toBe(0)
	})

	it('captures same-id snapshots at invocation and writes them in order across a rejection', async () => {
		const writes = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
		const pending = [...writes]
		const names: string[] = []
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: (snapshot) => {
					names.push(snapshot.name)
					return requireValue(pending.shift()).promise
				},
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		manager.add({ ...RELEASE, name: 'First' })
		const first = manager.save('release')
		manager.add({ ...RELEASE, name: 'Second' })
		const second = manager.save('release')
		expect(names).toStrictEqual(['First'])
		const fault = new Error('write failed')
		requireValue(writes[0]).reject(fault)
		await expect(first).rejects.toMatchObject({ code: 'STORAGE', cause: fault })
		expect(names).toStrictEqual(['First', 'Second'])
		requireValue(writes[1]).resolve()
		await expect(second).resolves.toBe(true)
	})

	it('serializes a same-id `save` that a synchronous store write reenters', async () => {
		const managers: WorkflowManagerInterface[] = []
		const reentrant: Array<Promise<boolean>> = []
		const names: string[] = []
		const active = { value: 0, maximum: 0 }
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: (snapshot) => {
					active.value += 1
					active.maximum = Math.max(active.maximum, active.value)
					names.push(snapshot.name)
					if (names.length === 1) {
						const current = requireValue(managers[0])
						current.add({ ...RELEASE, name: 'Second' })
						reentrant.push(current.save('release'))
					}
					return Promise.resolve().then(() => {
						active.value -= 1
					})
				},
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		managers.push(manager)
		manager.add({ ...RELEASE, name: 'First' })
		await expect(manager.save('release')).resolves.toBe(true)
		await expect(requireValue(reentrant[0])).resolves.toBe(true)
		expect(names).toStrictEqual(['First', 'Second'])
		expect(active.maximum).toBe(1)
	})

	it('starts writes for different ids independently', async () => {
		const writes = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
		const pending = [...writes]
		const ids: string[] = []
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: (snapshot) => {
					ids.push(snapshot.id)
					return requireValue(pending.shift()).promise
				},
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE,
			now: () => 0,
		})
		manager.add({ ...RELEASE, id: 'alpha' })
		manager.add({ ...RELEASE, id: 'beta' })
		const alpha = manager.save('alpha')
		const beta = manager.save('beta')
		expect(ids).toStrictEqual(['alpha', 'beta'])
		requireValue(writes[1]).resolve()
		await expect(beta).resolves.toBe(true)
		requireValue(writes[0]).resolve()
		await expect(alpha).resolves.toBe(true)
	})

	// Each refused bag stops before any member runs, so built-in functions stand in for callbacks.
	it.for([
		['an unknown key', { lifecycle: LIFECYCLE, now: Date.now, stray: true }],
		['a missing lifecycle', { now: Date.now }],
		['a missing clock', { lifecycle: LIFECYCLE }],
		[
			'a store without `delete`',
			{ lifecycle: LIFECYCLE, now: Date.now, store: { get: Math.abs, set: Math.abs } },
		],
	] as const)('throws a `SCHEDULE` error for options with %s', ([, options]) => {
		const error = captureError(() => Reflect.construct(WorkflowManager, [options]))
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})
})
