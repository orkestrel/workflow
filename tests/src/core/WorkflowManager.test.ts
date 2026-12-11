import type {
	WorkflowDefinition,
	WorkflowInterface,
	WorkflowManagerInterface,
	WorkflowSnapshot,
} from '@src/core'
import {
	definitionToSnapshot,
	isWorkflowError,
	Workflow,
	WorkflowError,
	WorkflowManager,
} from '@src/core'
import { captureError, createRecorder, requireValue, waitForAbort } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE } from '../../setup.js'

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
}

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

	// Each refused bag stops before any member runs, so built-in functions stand in for callbacks.
	it.for([
		['an undefined mount', undefined],
		['a mount that is an array', []],
		['a mount that is a string', 'mount'],
		['an unknown key', { lifecycle: LIFECYCLE_FIXTURE, now: Date.now, stray: true }],
		['a missing lifecycle', { now: Date.now }],
		['a malformed lifecycle', { lifecycle: { transition: Math.abs }, now: Date.now }],
		['a missing clock', { lifecycle: LIFECYCLE_FIXTURE }],
		['a clock that is not callable', { lifecycle: LIFECYCLE_FIXTURE, now: 0 }],
		['a store that is no object', { lifecycle: LIFECYCLE_FIXTURE, now: Date.now, store: 'store' }],
		[
			'a store without `delete`',
			{ lifecycle: LIFECYCLE_FIXTURE, now: Date.now, store: { get: Math.abs, set: Math.abs } },
		],
	] as const)('throws a `SCHEDULE` error for options with %s', ([, options]) => {
		const error = captureError(() => Reflect.construct(WorkflowManager, [options]))
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it('mints a pending tree from a definition and stamps `created` from its clock', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE_FIXTURE, now: () => 4_000 })
		expect(manager.count).toBe(0)
		const workflow = manager.add(RELEASE)
		expect(workflow).toBeInstanceOf(Workflow)
		expect(workflow.status).toBe('pending')
		expect(workflow.snapshot()).toMatchObject({ created: 4_000, updated: 4_000 })
		expect(manager.count).toBe(1)
		expect(manager.workflow('release')).toBe(workflow)
		expect(manager.workflow('draft')).toBeUndefined()
		expect(manager.workflows().map((each) => each === workflow)).toStrictEqual([true])
	})

	it('lists workflows in insertion order and overwrites a repeated id in place', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		manager.add({ ...RELEASE, id: 'alpha' })
		const first = manager.add({ ...RELEASE, id: 'beta' })
		manager.add({ ...RELEASE, id: 'gamma' })
		const second = manager.add({ ...RELEASE, id: 'beta', name: 'Beta again' })
		expect(manager.count).toBe(3)
		expect(manager.workflows().map((workflow) => [workflow.id, workflow.name])).toStrictEqual([
			['alpha', 'Release'],
			['beta', 'Beta again'],
			['gamma', 'Release'],
		])
		expect(manager.workflow('beta')).toBe(second)
		expect(manager.workflow('beta')).not.toBe(first)
	})

	it('throws a `SCHEDULE` error for a malformed definition and keeps the registry', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		const registered = manager.add(RELEASE)
		const malformed: unknown = { ...RELEASE, id: 'draft', stray: true }
		const error = captureError(() => Reflect.apply(manager.add, manager, [malformed]))
		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
		expect(manager.workflows().map((workflow) => workflow.id)).toStrictEqual(['release'])
		expect(manager.workflow('release')).toBe(registered)
	})

	it('resolves `open` and `save` calls without a store to registered ids and `false`', async () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		const workflow = manager.add(RELEASE)
		expect(await manager.open('release')).toBe(workflow)
		expect(await manager.open('draft')).toBeUndefined()
		expect(await manager.save('release')).toBe(false)
	})

	it('saves a snapshot that a second manager opens into an equal tree', async () => {
		const stored = new Map<string, WorkflowSnapshot>()
		const writer = new WorkflowManager({
			store: {
				get: (id) => Promise.resolve(stored.get(id)),
				set: (snapshot) => Promise.resolve(void stored.set(snapshot.id, snapshot)),
				delete: (id) => Promise.resolve(void stored.delete(id)),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const reader = new WorkflowManager({
			store: {
				get: (id) => Promise.resolve(stored.get(id)),
				set: (snapshot) => Promise.resolve(void stored.set(snapshot.id, snapshot)),
				delete: (id) => Promise.resolve(void stored.delete(id)),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const workflow = writer.add(RELEASE)
		workflow.phase('build')?.task('compile')?.start()
		expect(await writer.save('release')).toBe(true)
		expect(await writer.save('draft')).toBe(false)
		const opened = requireValue(await reader.open('release'))
		expect(opened).not.toBe(workflow)
		expect(opened.snapshot()).toEqual(workflow.snapshot())
		expect(opened.status).toBe('running')
		expect(reader.workflow('release')).toBe(opened)
		expect(await reader.open('release')).toBe(opened)
		expect(await reader.open('draft')).toBeUndefined()
	})

	it('shares one store read and one live tree across same-id misses', async () => {
		const gate = new AbortController()
		const gets = createRecorder<readonly [id: string]>()
		const manager = new WorkflowManager({
			store: {
				get: async (id) => {
					gets.handler(id)
					await waitForAbort(gate.signal)
					return definitionToSnapshot(RELEASE, 0)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const first = manager.open('release')
		const second = manager.open('release')
		expect(second).toBe(first)
		expect(manager.count).toBe(0)
		gate.abort()
		const opened = requireValue(await first)
		expect(await second).toBe(opened)
		expect(gets.calls).toStrictEqual([['release']])
		expect(manager.workflow('release')).toBe(opened)
	})

	it('reserves a same-id `open` call before a synchronous store read reenters', async () => {
		const reentered = createRecorder<readonly [opening: Promise<WorkflowInterface | undefined>]>()
		const manager: WorkflowManagerInterface = new WorkflowManager({
			store: {
				get: (id) => {
					reentered.handler(manager.open(id))
					return Promise.resolve(definitionToSnapshot(RELEASE, 0))
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const opening = manager.open('release')
		expect(reentered.calls).toHaveLength(1)
		expect(reentered.calls[0]?.[0]).toBe(opening)
		const opened = requireValue(await opening)
		expect(manager.workflow('release')).toBe(opened)
	})

	it('answers every pending `open` call with a concurrent same-id `add` call', async () => {
		const gate = new AbortController()
		const manager = new WorkflowManager({
			store: {
				get: async () => {
					await waitForAbort(gate.signal)
					return definitionToSnapshot(RELEASE, 0)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const first = manager.open('release')
		const second = manager.open('release')
		const added = manager.add({ ...RELEASE, name: 'Added' })
		gate.abort()
		expect(await first).toBe(added)
		expect(await second).toBe(added)
		expect(manager.workflow('release')).toBe(added)
	})

	it('keeps a concurrent `add` call that snapshot traversal reenters during restore', async () => {
		const manager: WorkflowManagerInterface = new WorkflowManager({
			store: {
				get: () => Promise.resolve(traversed),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const traversed = new Proxy(definitionToSnapshot(RELEASE, 0), {
			getOwnPropertyDescriptor: (target, property) => {
				if (property === 'id' && manager.count === 0) manager.add({ ...RELEASE, name: 'Added' })
				return Reflect.getOwnPropertyDescriptor(target, property)
			},
		})
		const opened = requireValue(await manager.open('release'))
		expect(opened.name).toBe('Added')
		expect(manager.workflow('release')).toBe(opened)
		expect(manager.count).toBe(1)
	})

	it('lets a reentrant `clear` call outrank a failed snapshot traversal', async () => {
		const manager: WorkflowManagerInterface = new WorkflowManager({
			store: {
				get: () => Promise.resolve(traversed),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const traversed = new Proxy(definitionToSnapshot(RELEASE, 0), {
			ownKeys: () => {
				manager.clear()
				throw new Error('snapshot traversal failed')
			},
		})
		await expect(manager.open('release')).resolves.toBeUndefined()
		expect(manager.workflow('release')).toBeUndefined()
	})

	it('skips registering a restore that a reentrant `remove` call overtakes during snapshot traversal', async () => {
		const manager: WorkflowManagerInterface = new WorkflowManager({
			store: {
				get: () => Promise.resolve(traversed),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const traversed = new Proxy(definitionToSnapshot(RELEASE, 0), {
			ownKeys: (target) => {
				manager.remove('release')
				return Reflect.ownKeys(target)
			},
		})
		await expect(manager.open('release')).resolves.toBeUndefined()
		expect(manager.workflow('release')).toBeUndefined()
		expect(manager.count).toBe(0)
	})

	it('rejects with the unwrapped `RESTORE` error of a failed restore while the hydration still owns the id', async () => {
		const fault = new Error('snapshot traversal failed')
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(traversed),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const traversed = new Proxy(definitionToSnapshot(RELEASE, 0), {
			ownKeys: () => {
				throw fault
			},
		})
		const error = await manager.open('release').catch((caught: unknown) => caught)
		expect(isWorkflowError(error) && [error.code, error.message]).toStrictEqual([
			'RESTORE',
			'Workflow snapshot is not plain JSON data',
		])
		expect(isWorkflowError(error) && error.cause).toMatchObject({
			name: 'ContractError',
			code: 'clone',
			message: 'cloneJSONValue: own keys could not be inspected',
		})
		expect(manager.workflow('release')).toBeUndefined()
		expect(manager.count).toBe(0)
	})

	it('drops an earlier read on a `remove` or `clear` call and registers only the later read', async () => {
		const gate = new AbortController()
		const manager = new WorkflowManager({
			store: {
				get: async () => {
					await waitForAbort(gate.signal)
					return definitionToSnapshot(RELEASE, 0)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const removed = manager.open('release')
		expect(manager.remove('release')).toBe(false)
		const cleared = manager.open('release')
		manager.clear()
		const fresh = manager.open('release')
		gate.abort()
		expect(await removed).toBeUndefined()
		expect(await cleared).toBeUndefined()
		const opened = requireValue(await fresh)
		expect(manager.workflow('release')).toBe(opened)
		expect(manager.count).toBe(1)
	})

	it('retries a later `open` call after a miss or a store rejection', async () => {
		const fault = new Error('read failed')
		const outcomes = ['miss', 'reject', 'hit'].values()
		const manager = new WorkflowManager({
			store: {
				get: () => {
					const outcome = outcomes.next().value
					if (outcome === 'reject') return Promise.reject(fault)
					return Promise.resolve(outcome === 'hit' ? definitionToSnapshot(RELEASE, 0) : undefined)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		expect(await manager.open('release')).toBeUndefined()
		await expect(manager.open('release')).rejects.toMatchObject({ code: 'STORAGE', cause: fault })
		const opened = requireValue(await manager.open('release'))
		expect(manager.workflow('release')).toBe(opened)
		expect(outcomes.next().done).toBe(true)
	})

	it('drops a pending read of an unregistered id on a `remove` call with no argument', async () => {
		const gate = new AbortController()
		const manager = new WorkflowManager({
			store: {
				get: async () => {
					await waitForAbort(gate.signal)
					return definitionToSnapshot(RELEASE, 0)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const opening = manager.open('release')
		manager.remove()
		gate.abort()
		expect(await opening).toBeUndefined()
		expect(manager.workflow('release')).toBeUndefined()
	})

	it('resolves the winner of a later `add`, `remove`, or `clear` call when the earlier store read rejects', async () => {
		const [first, second, third] = [
			new AbortController(),
			new AbortController(),
			new AbortController(),
		]
		const gates = [first, second, third].values()
		const manager = new WorkflowManager({
			store: {
				get: async () => {
					await waitForAbort(requireValue(gates.next().value).signal)
					throw new Error('read failed')
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const added = manager.open('release')
		const winner = manager.add(RELEASE)
		first.abort()
		expect(await added).toBe(winner)
		const removed = manager.open('draft')
		manager.remove('draft')
		second.abort()
		expect(await removed).toBeUndefined()
		const cleared = manager.open('ship')
		manager.clear()
		third.abort()
		expect(await cleared).toBeUndefined()
		expect(gates.next().done).toBe(true)
	})

	it('keeps a newer same-id hydration lease after an older detached `open` call settles', async () => {
		const [stale, fresh] = [new AbortController(), new AbortController()]
		const gates = [stale, fresh].values()
		const manager = new WorkflowManager({
			store: {
				get: async () => {
					await waitForAbort(requireValue(gates.next().value).signal)
					return definitionToSnapshot(RELEASE, 0)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const detached = manager.open('release')
		manager.clear()
		const leased = manager.open('release')
		stale.abort()
		expect(await detached).toBeUndefined()
		expect(manager.remove('release')).toBe(false)
		fresh.abort()
		expect(await leased).toBeUndefined()
		expect(manager.workflow('release')).toBeUndefined()
	})

	it('never resurrects a stale hydration across repeated `add` and `remove` cycles', async () => {
		const [first, second, third, fresh] = [
			new AbortController(),
			new AbortController(),
			new AbortController(),
			new AbortController(),
		]
		const gates = [first, second, third, fresh].values()
		const manager = new WorkflowManager({
			store: {
				get: async () => {
					await waitForAbort(requireValue(gates.next().value).signal)
					return definitionToSnapshot(RELEASE, 0)
				},
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const cycles = [first, second, third].map((gate) => {
			const opening = manager.open('release')
			manager.add(RELEASE)
			const removed = manager.remove('release')
			gate.abort()
			return { opening, removed }
		})
		const reopened = manager.open('release')
		expect(cycles.map(({ removed }) => removed)).toStrictEqual([true, true, true])
		expect(await Promise.all(cycles.map(({ opening }) => opening))).toStrictEqual([
			undefined,
			undefined,
			undefined,
		])
		expect(manager.workflow('release')).toBeUndefined()
		fresh.abort()
		const opened = requireValue(await reopened)
		expect(manager.workflow('release')).toBe(opened)
	})

	it('rejects an `open` call with a `STORAGE` error carrying the store rejection and passes a `WorkflowError` instance through', async () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const plain = new Error('read failed')
		const corrupt = new WorkflowError('row is corrupt', { code: 'RESTORE' })
		const faults = [plain, proxy, corrupt].values()
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.reject(faults.next().value),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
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

	it('rejects a stored snapshot that names another id with a `RESTORE` error and registers neither id', async () => {
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(definitionToSnapshot({ ...RELEASE, id: 'stored' }, 0)),
				set: () => Promise.resolve(),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		await expect(manager.open('requested')).rejects.toMatchObject({
			code: 'RESTORE',
			context: { id: 'requested', stored: 'stored' },
		})
		expect(manager.count).toBe(0)
	})

	it('rejects a `save` call with a `STORAGE` error carrying the store rejection and passes a `WorkflowError` instance through', async () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()
		const plain = new Error('write failed')
		const corrupt = new WorkflowError('row is corrupt', { code: 'RESTORE' })
		const faults = [plain, proxy, corrupt].values()
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: () => Promise.reject(faults.next().value),
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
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

	it('captures same-id snapshots at invocation and writes them in order across a rejection', async () => {
		const [first, second] = [new AbortController(), new AbortController()]
		const fault = new Error('write failed')
		const names = createRecorder<readonly [name: string]>()
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: async (snapshot) => {
					names.handler(snapshot.name)
					if (snapshot.name === 'First') {
						await waitForAbort(first.signal)
						throw fault
					}
					await waitForAbort(second.signal)
				},
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		manager.add({ ...RELEASE, name: 'First' })
		const earlier = manager.save('release')
		manager.add({ ...RELEASE, name: 'Second' })
		const later = manager.save('release')
		expect(names.calls.flat()).toStrictEqual(['First'])
		first.abort()
		await expect(earlier).rejects.toMatchObject({ code: 'STORAGE', cause: fault })
		expect(names.calls.flat()).toStrictEqual(['First', 'Second'])
		second.abort()
		await expect(later).resolves.toBe(true)
	})

	it('serializes a same-id `save` call that a synchronous store write reenters', async () => {
		const log = createRecorder<readonly [entry: string]>()
		const reentered = createRecorder<readonly [saving: Promise<boolean>]>()
		const manager: WorkflowManagerInterface = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: async (snapshot) => {
					log.handler(`start ${snapshot.name}`)
					if (snapshot.name === 'First') {
						manager.add({ ...RELEASE, name: 'Second' })
						reentered.handler(manager.save('release'))
					}
					await Promise.resolve()
					log.handler(`end ${snapshot.name}`)
				},
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		manager.add({ ...RELEASE, name: 'First' })
		await expect(manager.save('release')).resolves.toBe(true)
		await expect(Promise.all(reentered.calls.map(([saving]) => saving))).resolves.toStrictEqual([
			true,
		])
		expect(log.calls.flat()).toStrictEqual([
			'start First',
			'end First',
			'start Second',
			'end Second',
		])
	})

	it('starts writes for different ids independently', async () => {
		const [alphaGate, betaGate] = [new AbortController(), new AbortController()]
		const ids = createRecorder<readonly [id: string]>()
		const manager = new WorkflowManager({
			store: {
				get: () => Promise.resolve(undefined),
				set: async (snapshot) => {
					ids.handler(snapshot.id)
					await waitForAbort(snapshot.id === 'alpha' ? alphaGate.signal : betaGate.signal)
				},
				delete: () => Promise.resolve(),
			},
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		manager.add({ ...RELEASE, id: 'alpha' })
		manager.add({ ...RELEASE, id: 'beta' })
		const alpha = manager.save('alpha')
		const beta = manager.save('beta')
		expect(ids.calls.flat()).toStrictEqual(['alpha', 'beta'])
		betaGate.abort()
		await expect(beta).resolves.toBe(true)
		alphaGate.abort()
		await expect(alpha).resolves.toBe(true)
	})

	it('removes one id, a batch, or every id and reports whether each was present', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		for (const id of ['alpha', 'beta', 'gamma', 'delta']) manager.add({ ...RELEASE, id })
		expect(manager.remove('alpha')).toBe(true)
		expect(manager.remove('alpha')).toBe(false)
		expect(manager.remove(['beta', 'missing'])).toBe(false)
		expect(manager.workflow('beta')).toBeUndefined()
		expect(manager.remove([])).toBe(true)
		expect(manager.workflows().map((workflow) => workflow.id)).toStrictEqual(['gamma', 'delta'])
		expect(manager.remove(['gamma', 'delta'])).toBe(true)
		expect(manager.count).toBe(0)
		manager.add({ ...RELEASE, id: 'alpha' })
		manager.add({ ...RELEASE, id: 'beta' })
		expect(manager.count).toBe(2)
		manager.remove()
		expect(manager.count).toBe(0)
	})

	it('empties the registry on a `clear` call', () => {
		const manager = new WorkflowManager({ lifecycle: LIFECYCLE_FIXTURE, now: () => 0 })
		manager.add({ ...RELEASE, id: 'alpha' })
		manager.add({ ...RELEASE, id: 'beta' })
		manager.clear()
		expect(manager.workflows().map((workflow) => workflow.id)).toStrictEqual([])
		expect(manager.workflow('alpha')).toBeUndefined()
	})
})
