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
import { createLogicalReasoner, createReason, isReasonError } from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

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

	it('stamps `created` from `Date.now` when no clock is passed', () => {
		const before = Date.now()
		const workflow = createWorkflow({ id: 'release', name: 'Release', phases: [] })
		const created = workflow.snapshot().created
		expect(created).toBeGreaterThanOrEqual(before)
		expect(created).toBeLessThanOrEqual(Date.now())
	})

	it('sets `bail` on the workflow and on every phase that declares none', () => {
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
				context: { faults: [expect.anything()], duplicates: [['phases', '1', 'id']] },
			}),
		)
	})

	it.for([
		['an unknown key', { stray: true }],
		['a malformed lifecycle', { lifecycle: { transition: Math.abs } }],
		['a silence above the timeout bound', { silence: 2 ** 31 }],
		['a clock that is not callable', { now: 7_000 }],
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
		expect(manager.workflows()).toStrictEqual([workflow])
	})

	it('builds defaults when called with no options', async () => {
		const manager = createWorkflowManager()
		const workflow = manager.add({ id: 'release', name: 'Release', phases: [] })
		expect(workflow.status).toBe('pending')
		expect(await manager.save('release')).toBe(false)
	})

	it('throws a `SCHEDULE` error for an unknown option', () => {
		expect(() => Reflect.apply(createWorkflowManager, undefined, [{ stray: true }])).toThrow(
			expect.objectContaining({ name: 'WorkflowError', code: 'SCHEDULE' }),
		)
	})

	it('throws a `SCHEDULE` error naming `createWorkflowManager` for a store without callable members', () => {
		expect(() => Reflect.apply(createWorkflowManager, undefined, [{ store: {} }])).toThrow(
			expect.objectContaining({ code: 'SCHEDULE', context: { door: 'createWorkflowManager' } }),
		)
	})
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

	it('rejects a malformed `signal` option with a `SCHEDULE` error', async () => {
		const pending: unknown = Reflect.apply(createHostDelay, undefined, [0, { signal: {} }])
		if (!(pending instanceof Promise)) throw new Error('expected a pending promise')
		await expect(pending).rejects.toMatchObject({ name: 'WorkflowError', code: 'SCHEDULE' })
	})
})
