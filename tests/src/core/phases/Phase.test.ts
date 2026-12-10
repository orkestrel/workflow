import type { PhaseEventMap, PhaseMountOptions, PhaseOptions } from '@src/core'
import type { PhaseEvent } from '../../../setup.js'
import { createWorkflow, createRestoredWorkflow, isWorkflowError } from '@src/core'
import { describe, expect, it } from 'vitest'
import { captureError, createRecorder, createRecorders } from '@orkestrel/test'
import { Phase } from '../../../../src/core/phases/Phase.js'
import {
	buildPhaseWorkflow,
	buildShiftingTask,
	INVALID_CONCURRENCIES,
	INVALID_TIMER_BOUNDS,
	requireWorkflowPhase,
	buildMixedBailWorkflow,
	WorkflowObservation,
	createErrorRecorder,
	returnWorkflowValue,
	PHASE_EVENTS,
} from '../../../setup.js'

// The DERIVED phase state machine (W-b): status derived from its tasks through the W-a
// helper, recomputed reactively as a task transitions (the cascade's middle tier), the
// override, and the phase tier of the result tree. Real definition stubs — no mocks.

/** A definition stub of one phase holding `count` function-tasks (`t0..t{count-1}`). */

/** Resolve the lone phase of a {@link buildPhaseWorkflow} tree. */

describe('Phase — direct construction option ownership', () => {
	it('captures inherited hooks and every non-enumerable keyed task option once', () => {
		const onReads = new WorkflowObservation(0)
		const errorReads = new WorkflowObservation(0)
		const tasksReads = new WorkflowObservation(0)
		const task0Reads = new WorkflowObservation(0)
		const task1Reads = new WorkflowObservation(0)
		const starts = createRecorder<readonly []>()
		const errors = createErrorRecorder()
		const failure = new Error('phase listener failed')
		const taskOptions = { metadata: { source: 'nested' } }
		const tasks = {}
		Object.defineProperties(tasks, {
			t0: {
				enumerable: false,
				get: () => {
					task0Reads.value += 1
					return taskOptions
				},
			},
			t1: {
				enumerable: false,
				get: () => {
					task1Reads.value += 1
					return taskOptions
				},
			},
		})
		const options: PhaseOptions = {}
		const prototype = {}
		Object.defineProperties(prototype, {
			on: {
				get: () => {
					onReads.value += 1
					return { start: starts.handler }
				},
			},
			error: {
				get: () => {
					errorReads.value += 1
					return errors.handler
				},
			},
		})
		Object.setPrototypeOf(options, prototype)
		Object.defineProperty(options, 'tasks', {
			enumerable: false,
			get: () => {
				tasksReads.value += 1
				return tasks
			},
		})
		const source = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const phase = new Phase(source.snapshot(), {
			workflow: source.workflow,
			escalate: () => {},
			options,
			functions: { f: () => null },
		})
		phase.emitter.on('start', () => {
			throw failure
		})

		phase.task('t0')?.start()

		expect(phase.task('t0')?.snapshot().metadata).toEqual({ source: 'nested' })
		expect(phase.task('t1')?.snapshot().metadata).toEqual({ source: 'nested' })
		expect(starts.count).toBe(1)
		expect(errors.calls).toEqual([[failure, 'start']])
		expect([
			onReads.value,
			errorReads.value,
			tasksReads.value,
			task0Reads.value,
			task1Reads.value,
		]).toEqual([1, 1, 1, 1, 1])
	})
})

describe('Phase — mount bag single reads', () => {
	it('reads each checked mount field once, so a getter cannot swap a value after its check', () => {
		const source = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const steps = createRecorder<readonly []>()
		const reads: string[] = []
		const mount: PhaseMountOptions = {
			workflow: source.workflow,
			escalate: steps.handler,
			options: { tasks: { t0: { metadata: { source: 'mount' } } } },
			bail: true,
			functions: { f: returnWorkflowValue },
			silence: 25,
		}
		// The first read of each field returns the checked value; every later read returns an invalid one.
		Object.defineProperties(
			mount,
			Object.fromEntries(
				Object.entries(mount).map(([key, value]) => [
					key,
					{
						enumerable: true,
						get: () => {
							reads.push(key)
							return reads.filter((read) => read === key).length === 1 ? value : 'swapped'
						},
					},
				]),
			),
		)

		const phase = new Phase(source.snapshot(), mount)
		phase.task('t0')?.start()

		expect([...reads].sort()).toEqual([
			'bail',
			'escalate',
			'functions',
			'options',
			'silence',
			'workflow',
		])
		expect(phase.workflow).toBe(source.workflow)
		expect(phase.bail).toBe(true)
		expect(phase.task('t0')?.snapshot().metadata).toEqual({ source: 'mount' })
		expect(phase.task('t0')?.silence).toBe(25)
		expect(steps.count).toBe(1)
	})
})

describe('Phase — constructor refusals', () => {
	it.for<readonly [string, (mount: PhaseMountOptions) => unknown]>([
		['no bag', () => undefined],
		['an empty bag', () => ({})],
		['a missing escalate', ({ workflow }) => ({ workflow })],
		['a non-function escalate', ({ workflow }) => ({ workflow, escalate: 'no' })],
		['a non-workflow workflow', ({ escalate }) => ({ workflow: {}, escalate })],
		['an undeclared key', (mount) => ({ ...mount, extra: true })],
		['a non-object options', (mount) => ({ ...mount, options: 'no' })],
		['a non-boolean bail', (mount) => ({ ...mount, bail: 'no' })],
	])('refuses %s with SCHEDULE', ([, build]) => {
		const source = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const bag = build({ workflow: source.workflow, escalate: () => {} })

		const error = captureError(() => Reflect.construct(Phase, [source.snapshot(), bag]))

		expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
	})

	it.for(INVALID_TIMER_BOUNDS)(
		'refuses a mount silence of %s with SCHEDULE even when the phase holds no task',
		(silence) => {
			const source = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(0)))

			const error = captureError(
				() =>
					new Phase(source.snapshot(), { workflow: source.workflow, escalate: () => {}, silence }),
			)

			expect(isWorkflowError(error) && error.code).toBe('SCHEDULE')
			expect(isWorkflowError(error) && error.message).toContain('silence')
		},
	)

	it.for<readonly [string, Readonly<Record<string, unknown>> | undefined]>([
		['no snapshot', undefined],
		['an empty id', { id: '' }],
		['an unknown status', { status: 'weird' }],
		['a non-array tasks', { tasks: 'no' }],
		['a non-record task entry', { tasks: [null] }],
		['a non-boolean bail', { bail: 'no' }],
	])('refuses %s with RESTORE before any task is mounted', ([, override]) => {
		const source = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const snapshot = override === undefined ? undefined : { ...source.snapshot(), ...override }

		const error = captureError(() =>
			Reflect.construct(Phase, [snapshot, { workflow: source.workflow, escalate: () => {} }]),
		)

		expect(isWorkflowError(error) && error.code).toBe('RESTORE')
	})

	it('restores a valid snapshot unchanged through the mount bag', () => {
		const source = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const snapshot = source.snapshot()

		const phase = new Phase(snapshot, { workflow: source.workflow, escalate: () => {} })

		expect(phase.snapshot()).toEqual(snapshot)
		expect(phase.workflow).toBe(source.workflow)
	})
})

describe('Phase — derived status (the cascade)', () => {
	it('is pending while every task is pending', () => {
		expect(requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2))).status).toBe('pending')
	})

	it('becomes running when a task starts', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		phase.task('t0')?.start()
		expect(phase.status).toBe('running')
	})

	it('becomes completed when all tasks complete', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		for (const task of phase.tasks.tasks()) {
			task.start()
			task.complete('ok')
		}
		expect(phase.status).toBe('completed')
	})

	it('becomes failed when any task fails (bail-agnostic at the phase tier)', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		phase.task('t0')?.start()
		phase.task('t0')?.complete('ok')
		phase.task('t1')?.start()
		phase.task('t1')?.fail({ origin: 'handler', message: 'boom' })
		expect(phase.status).toBe('failed')
	})

	it('is skipped when every task is skipped, completed when some complete + some skip', () => {
		const allSkipped = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		for (const task of allSkipped.tasks.tasks()) task.skip()
		expect(allSkipped.status).toBe('skipped')

		const mixed = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		mixed.task('t0')?.start()
		mixed.task('t0')?.complete('ok')
		mixed.task('t1')?.skip()
		expect(mixed.status).toBe('completed')
	})

	it('becomes stopped when every task is stopped (the entity path, not only the helper)', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		for (const task of phase.tasks.tasks()) task.stop()
		expect(phase.status).toBe('stopped')
	})

	it('stays running while one terminal task sits beside a still-pending sibling', () => {
		// The "started but not all settled" class at the entity tier: one task completed, one never
		// ran — the phase is NOT done, so the derived status is running (not completed).
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		phase.task('t0')?.start()
		phase.task('t0')?.complete('ok')
		expect(phase.status).toBe('running')
	})
})

describe('Phase — degenerate sizes (zero-task + single-task)', () => {
	it('derives pending for a zero-task phase', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(0)))
		expect(phase.tasks.count).toBe(0)
		expect(phase.status).toBe('pending')
	})

	it('tracks a single task through its lifecycle', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		expect(phase.status).toBe('pending')
		phase.task('t0')?.start()
		expect(phase.status).toBe('running')
		phase.task('t0')?.complete('ok')
		expect(phase.status).toBe('completed')
	})

	it('forces skipped or stopped on a zero-task phase through the override', () => {
		const skipped = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(0)))
		skipped.skip()
		expect(skipped.status).toBe('skipped')
		const stopped = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(0)))
		stopped.stop()
		expect(stopped.status).toBe('stopped')
	})
})

describe('Phase — emits on a derived-status change', () => {
	it('fires start, then complete, exactly once each across the cascade', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		// First task starting flips pending → running (one start)…
		phase.task('t0')?.start()
		phase.task('t1')?.start()
		expect(events.start.count).toBe(1)
		expect(events.start.calls[0]?.[0]).toBe('p')
		// …and only the LAST settle flips running → completed (one complete).
		phase.task('t0')?.complete('ok')
		expect(events.complete.count).toBe(0)
		phase.task('t1')?.complete('ok')
		expect(events.complete.count).toBe(1)
	})

	it('fires fail carrying the failing task’s result', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.task('t0')?.start()
		phase.task('t0')?.fail({ origin: 'handler', message: 'kaboom' })
		expect(events.fail.count).toBe(1)
		expect(events.fail.calls[0]?.[0]?.status).toBe('failed')
		expect(events.fail.calls[0]?.[0]?.task.id).toBe('t0')
	})
})

describe('Phase — the #override (skip / stop a whole phase)', () => {
	it('forces skipped status, overriding the derived value', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		// A task is mid-flight, so the DERIVED status would be running…
		phase.task('t0')?.start()
		expect(phase.status).toBe('running')
		// …but skip FORCES skipped regardless.
		phase.skip()
		phase.skip()
		expect(phase.status).toBe('skipped')
		expect(events.skip.calls).toEqual([[]])
	})

	it('forces stopped status and emits stop', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.stop()
		expect(phase.status).toBe('stopped')
		expect(events.stop.count).toBe(1)
	})

	it('pins override status against further child churn', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		phase.stop()
		// A child still transitions, but the forced status is unmoved.
		phase.task('t0')?.start()
		phase.task('t0')?.complete('ok')
		expect(phase.status).toBe('stopped')
	})
})

describe('Phase — terminal no-op guards on skip / stop (F1)', () => {
	it('ignores stop on an already-completed phase without emitting stop', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.task('t0')?.start()
		phase.task('t0')?.complete('ok')
		expect(phase.status).toBe('completed')
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.stop()
		expect(phase.status).toBe('completed')
		expect(events.stop.count).toBe(0)
	})

	it('leaves an already-stopped phase unchanged on skip', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		phase.stop()
		expect(phase.status).toBe('stopped')
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.skip()
		expect(phase.status).toBe('stopped')
		expect(events.skip.count).toBe(0)
	})

	it('treats a second stop call as an idempotent guarded no-op', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.stop()
		phase.stop()
		expect(phase.status).toBe('stopped')
		expect(events.stop.count).toBe(1)
	})

	it('releases its pause gate silently before observers see a derived terminal phase', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		const paused: boolean[] = []
		phase.emitter.on('complete', () => paused.push(phase.paused))
		phase.pause()
		expect(phase.paused).toBe(true)
		const waiting = phase.wait()
		phase.task('t0')?.start()
		phase.task('t0')?.complete('ok')
		expect(phase.status).toBe('completed')
		await waiting
		expect(phase.paused).toBe(false)
		expect(paused).toEqual([false])
		expect(events.complete.count).toBe(1)
		expect(events.resume.count).toBe(0)
		phase.resume()
		expect(events.resume.count).toBe(0)
	})
})

describe('Phase — the result tree (top-down)', () => {
	it('collects only settled tasks’ results, in positional order', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(3)))
		phase.task('t0')?.start()
		phase.task('t0')?.complete('a')
		phase.task('t2')?.start()
		phase.task('t2')?.fail({ origin: 'handler', message: 'c' })
		// t1 never ran — it contributes no result; order follows task position (t0 then t2).
		const results = phase.results()
		expect(results.map((result) => result.task.id)).toEqual(['t0', 't2'])
		expect(results[0]?.status).toBe('completed')
		expect(results[1]?.status).toBe('failed')
	})

	it('collects across a mix of all four terminal kinds — only completed / failed box a result', () => {
		// One task per terminal kind (t0 completed, t1 failed, t2 skipped, t3 stopped). Only the
		// completed + failed leaves carry a boxed outcome; skip / stop are terminal WITHOUT one, so
		// they contribute no TaskResult — the phase result list is exactly [t0, t1], in order.
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(4)))
		phase.task('t0')?.start()
		phase.task('t0')?.complete('done')
		phase.task('t1')?.start()
		phase.task('t1')?.fail({ origin: 'handler', message: 'boom' })
		phase.task('t2')?.skip()
		phase.task('t3')?.stop()
		const results = phase.results()
		expect(results.map((result) => result.task.id)).toEqual(['t0', 't1'])
		expect(results.map((result) => result.status)).toEqual(['completed', 'failed'])
		expect(results[1]?.result?.success).toBe(false)
		// The phase itself, with a real failure among the four, derives failed (failed is most-severe).
		expect(phase.status).toBe('failed')
	})
})

describe('Phase — the effective bail (per-phase override) round-trips', () => {
	// A graceful (bail:false) workflow with ONE strict-bail phase + one inheriting phase. Each live
	// phase exposes its EFFECTIVE bail, and a snapshot → restore reproduces both the per-phase bail
	// AND the phase status.

	it('exposes the effective bail — a phase override wins, else it inherits the workflow', () => {
		const workflow = createWorkflow(buildMixedBailWorkflow())
		expect(workflow.phase('strict')?.bail).toBe(true) // the override
		expect(workflow.phase('inherit')?.bail).toBe(false) // inherited from the graceful workflow
	})

	it('round-trips the per-phase bail AND the phase status through snapshot → restore', () => {
		const workflow = createWorkflow(buildMixedBailWorkflow())
		// Drive a leaf so the phase has a non-pending status worth round-tripping.
		const leaf = workflow.phase('strict')?.task('t')
		leaf?.start()
		leaf?.complete('ok')
		const original = workflow.phase('strict')
		const restored = createRestoredWorkflow(workflow.snapshot(), {
			functions: { f: () => null },
		}).phase('strict')
		// The restored phase's status matches the original's…
		expect(restored?.status).toBe(original?.status)
		// …and its effective bail survives (the snapshot persisted it).
		expect(restored?.bail).toBe(true)
		expect(
			createRestoredWorkflow(workflow.snapshot(), { functions: { f: () => null } }).phase('inherit')
				?.bail,
		).toBe(false)
	})
})

describe('Phase — pause/resume/paused', () => {
	it('sets paused true on pause and clears it on resume idempotently', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const states: boolean[] = []
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.emitter.on('pause', () => states.push(phase.paused))
		phase.emitter.on('resume', () => states.push(phase.paused))
		expect(phase.paused).toBe(false)
		phase.pause()
		expect(phase.paused).toBe(true)
		phase.pause() // idempotent no-op
		expect(phase.paused).toBe(true)
		phase.resume()
		expect(phase.paused).toBe(false)
		phase.resume() // idempotent no-op
		expect(phase.paused).toBe(false)
		expect(events.pause.calls).toEqual([[]])
		expect(events.resume.calls).toEqual([[]])
		expect(states).toEqual([true, false])
		expect(phase.snapshot()).not.toHaveProperty('paused')
	})

	it('ignores pause after the phase is terminal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		phase.pause()
		phase.stop()
		expect(phase.status).toBe('stopped')
		phase.pause()
		phase.resume()
		expect(phase.paused).toBe(false)
		expect(events.pause.calls).toEqual([[]])
		expect(events.resume.count).toBe(0)
	})
})

describe('Phase — wait()', () => {
	it('resolves immediately when not paused', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		await expect(phase.wait()).resolves.toBeUndefined()
	})

	it('parks while paused, releasing on resume', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.pause()
		const settled = new WorkflowObservation(false)
		const waiting = phase.wait().then(() => {
			settled.value = true
		})
		await Promise.resolve()
		expect(settled.value).toBe(false)
		phase.resume()
		await waiting
		expect(settled.value).toBe(true)
	})

	it('parks while paused, releasing on skip', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.pause()
		const settled = new WorkflowObservation(false)
		const waiting = phase.wait().then(() => {
			settled.value = true
		})
		await Promise.resolve()
		expect(settled.value).toBe(false)
		phase.skip()
		await waiting
		expect(settled.value).toBe(true)
	})

	it('parks while paused, releasing on stop', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.pause()
		const settled = new WorkflowObservation(false)
		const waiting = phase.wait().then(() => {
			settled.value = true
		})
		await Promise.resolve()
		expect(settled.value).toBe(false)
		phase.stop()
		await waiting
		expect(settled.value).toBe(true)
	})
})

describe('Phase — structural API: add() mints a live task', () => {
	it('returns the created task on add in the Result and links it in the tree', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const result = phase.add({ id: 't1', name: 'T1', behavior: 'f' })
		expect(result.success).toBe(true)
		if (!result.success) throw new Error('expected add to succeed')
		expect(result.value.id).toBe('t1')
		expect(phase.task('t1')).toBe(result.value)
		expect(result.value.phase).toBe(phase)
		expect(phase.tasks.count).toBe(2)
	})

	it('cascades status recomputes when a minted task starts and completes', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(0)))
		expect(phase.status).toBe('pending')
		const result = phase.add({ id: 't0', name: 'T0', behavior: 'f' })
		if (!result.success) throw new Error('expected add to succeed')
		result.value.start()
		expect(phase.status).toBe('running')
		result.value.complete('ok')
		expect(phase.status).toBe('completed')
	})

	it('fails with MUTATION on a duplicate task id', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const result = phase.add({ id: 't0', name: 'Dup', behavior: 'f' })
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('fails with MUTATION on an out-of-bounds index', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const result = phase.add({ id: 't9', name: 'T9', behavior: 'f' }, 99)
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('refuses add on a terminal phase', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.stop()
		const result = phase.add({ id: 't9', name: 'T9', behavior: 'f' })
		expect(result.success).toBe(false)
		if (result.success) throw new Error('expected add to fail')
		expect(result.error.code).toBe('MUTATION')
	})

	it('accepts only a plain append on a running phase and refuses positioned adds', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		phase.task('t0')?.start() // phase is running
		expect(phase.status).toBe('running')
		const positioned = phase.add({ id: 't2', name: 'T2', behavior: 'f' }, 0)
		if (positioned.success) throw new Error('expected positioned add to fail')
		expect(positioned.error.code).toBe('MUTATION')
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		const appended = phase.add({ id: 't2', name: 'T2', behavior: 'f' })
		expect(appended.success).toBe(true)
		expect(events.add.count).toBe(1)
		// The phase stays non-terminal until the newly-added, still-pending task settles too — the
		// derived-status invariant: a pending task keeps a running phase from re-deriving terminal.
		expect(phase.status).toBe('running')
		phase.task('t1')?.start()
		phase.task('t1')?.complete('ok')
		expect(phase.status).toBe('running') // t2 still pending
		phase.task('t0')?.complete('ok')
		if (!appended.success) throw new Error('expected append to succeed')
		appended.value.start()
		appended.value.complete('ok')
		expect(phase.status).toBe('completed')
	})
})

describe('Phase — add() resolves a minted task’s handler against the workflow functions registry', () => {
	it('resolves known behavior names to handlers on mint and leaves unknown names unset', () => {
		const workflow = createWorkflow(buildPhaseWorkflow(0), {
			functions: { known: returnWorkflowValue },
		})
		const phase = requireWorkflowPhase(workflow)
		const known = phase.add({ id: 'k', name: 'K', behavior: 'known' })
		if (!known.success) throw new Error('expected add to succeed')
		expect(known.value.handler).toBe(returnWorkflowValue)
		const unknown = phase.add({ id: 'u', name: 'U', behavior: 'missing' })
		if (!unknown.success) throw new Error('expected add to succeed')
		expect(unknown.value.handler).toBeUndefined()
		const absent = phase.add({ id: 'a', name: 'A' })
		if (!absent.success) throw new Error('expected add to succeed')
		expect(absent.value.handler).toBeUndefined()
	})
})

describe('Phase — remove/move/update only while pending', () => {
	it('permits remove, move, and update while pending and refuses them once running', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		expect(phase.remove('t1').success).toBe(true)
		const rebuilt = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		expect(rebuilt.move('t1', 0).success).toBe(true)
		expect(rebuilt.update('t0', { name: 'Renamed' }).success).toBe(true)

		const running = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		running.task('t0')?.start()
		expect(running.status).toBe('running')
		expect(running.remove('t1').success).toBe(false)
		expect(running.move('t1', 0).success).toBe(false)
		expect(running.update('t1', { name: 'x' }).success).toBe(false)
	})

	it('refuses remove, move, and update after the phase becomes terminal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.stop()
		expect(phase.remove('t0').success).toBe(false)
		expect(phase.move('t0', 0).success).toBe(false)
		expect(phase.update('t0', { name: 'x' }).success).toBe(false)
	})
})

describe('Phase — add/remove/move/update events fire on success only', () => {
	it('emits add with the created task + index on success, nothing on refusal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		const result = phase.add({ id: 't1', name: 'T1', behavior: 'f' })
		if (!result.success) throw new Error('expected add to succeed')
		expect(events.add.count).toBe(1)
		expect(events.add.calls[0]).toEqual([result.value, 1])
		phase.add({ id: 't0', name: 'Dup', behavior: 'f' })
		expect(events.add.count).toBe(1)
	})

	it('emits remove with the removed task on success, nothing on refusal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		const result = phase.remove('t0')
		if (!result.success) throw new Error('expected remove to succeed')
		expect(events.remove.count).toBe(1)
		expect(events.remove.calls[0]).toEqual([result.value])
		phase.remove('missing')
		expect(events.remove.count).toBe(1)
	})

	it('emits move with the moved task + destination index on success, nothing on refusal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(2)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		const result = phase.move('t1', 0)
		if (!result.success) throw new Error('expected move to succeed')
		expect(events.move.count).toBe(1)
		expect(events.move.calls[0]).toEqual([result.value, 0])
		phase.move('missing', 0)
		expect(events.move.count).toBe(1)
	})

	it('emits update with the patched task on success, nothing on refusal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const events = createRecorders<PhaseEventMap, PhaseEvent>(phase.emitter, PHASE_EVENTS)
		const result = phase.update('t0', { name: 'Renamed' })
		if (!result.success) throw new Error('expected update to succeed')
		expect(events.update.count).toBe(1)
		expect(events.update.calls[0]).toEqual([result.value])
		phase.update('missing', { name: 'x' })
		expect(events.update.count).toBe(1)
	})
})

describe('Phase — description membership', () => {
	it('reports the member present whether or not the definition declared prose', () => {
		const described = requireWorkflowPhase(
			createWorkflow({
				id: 'wf',
				name: 'WF',
				phases: [
					{
						id: 'p',
						name: 'P',
						description: 'tier prose',
						tasks: [{ id: 't0', name: 'T0', behavior: 'f' }],
					},
				],
			}),
		)
		const bare = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))

		// The getter lives on the prototype, so a reader probing membership gets the same answer
		// either way and reads absence off the value alone.
		expect('description' in described).toBe(true)
		expect('description' in bare).toBe(true)
		expect(described.description).toBe('tier prose')
		expect(bare.description).toBeUndefined()
		// An omitted description stays omitted in the pure-JSON payload rather than serializing null.
		expect('description' in bare.snapshot()).toBe(false)
	})
})

describe('Phase — add() runs the task definition door', () => {
	it('fails MUTATION with the extra fault on a misspelt key, minting and emitting nothing', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const added = createRecorder<readonly unknown[]>()
		phase.emitter.on('add', added.handler)
		const misspelt = { id: 'late', name: 'Late', behaviour: 'compile' }

		const result = phase.add(misspelt)

		expect(result.success).toBe(false)
		expect(!result.success && result.error.code).toBe('MUTATION')
		expect(!result.success && result.error.context?.faults).toEqual([
			{ reason: 'extra', path: ['behaviour'] },
		])
		expect(phase.task('late')).toBeUndefined()
		expect(added.count).toBe(0)
	})

	it.for(INVALID_TIMER_BOUNDS)('fails MUTATION on a task timeout of %s', (timeout) => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))

		const result = phase.add({ id: 'late', name: 'Late', timeout })

		expect(result.success).toBe(false)
		expect(!result.success && result.error.code).toBe('MUTATION')
		expect(phase.task('late')).toBeUndefined()
	})

	it('fails MUTATION on a definition whose read changes, a Result and never a throw', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))

		const result = phase.add(buildShiftingTask())

		expect(result.success).toBe(false)
		expect(!result.success && result.error.code).toBe('MUTATION')
		expect(!result.success && result.error.message).toContain('could not be read')
		expect(phase.task('t')).toBeUndefined()
	})

	it('mints a valid definition with its bound', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))

		const result = phase.add({ id: 'late', name: 'Late', timeout: 1 })

		expect(result.success).toBe(true)
		expect(phase.task('late')?.timeout).toBe(1)
	})
})

describe('Phase — patch() gating (pending only)', () => {
	it('applies name/description/bail/concurrency while pending', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.patch({ name: 'Renamed', description: 'desc', bail: true, concurrency: 3 })
		expect(phase.name).toBe('Renamed')
		expect(phase.description).toBe('desc')
		expect(phase.bail).toBe(true)
		expect(phase.concurrency).toBe(3)
	})

	it.for(INVALID_CONCURRENCIES)(
		'throws MUTATION for a direct concurrency of %s and keeps the old throttle',
		(concurrency) => {
			const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
			phase.patch({ concurrency: 2 })

			const error = captureError(() => phase.patch({ name: 'Renamed', concurrency }))

			expect(isWorkflowError(error) && error.code).toBe('MUTATION')
			expect(isWorkflowError(error) && error.context?.id).toBe('p')
			expect(isWorkflowError(error) && error.message).toContain('Max tasks in flight at once')
			expect(phase.concurrency).toBe(2)
			expect(phase.name).toBe('P')
		},
	)

	it('throws MUTATION on a misspelt key, naming the keys to send and changing nothing', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))

		const error = captureError(() => Reflect.apply(phase.patch, phase, [{ concurreny: 1 }]))

		expect(isWorkflowError(error) && error.code).toBe('MUTATION')
		expect(isWorkflowError(error) && error.context).toEqual({
			id: 'p',
			faults: [{ reason: 'extra', path: ['concurreny'] }],
		})
		expect(isWorkflowError(error) && error.message).toContain(
			'use a declared key: name, description, concurrency, bail',
		)
		expect(phase.concurrency).toBeUndefined()
	})

	it('reads the owned patch and never the caller object again', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		const reads = new WorkflowObservation(0)

		phase.patch({
			get concurrency(): number {
				reads.value += 1
				if (reads.value > 2) throw new Error('the read changed')
				return 2
			},
		})

		expect(phase.concurrency).toBe(2)
	})

	it('throws MUTATION on an empty patch, as the manager refuses it', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))

		const error = captureError(() => phase.patch({}))

		expect(isWorkflowError(error) && error.code).toBe('MUTATION')
	})

	it('throws MUTATION when patched while running', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.task('t0')?.start()
		expect(phase.status).toBe('running')
		expect(() => phase.patch({ name: 'x' })).toThrow(/MUTATION|pending/)
	})

	it('throws MUTATION when patched while terminal', () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.stop()
		expect(() => phase.patch({ name: 'x' })).toThrow(/MUTATION|pending/)
	})
})

describe('Phase — skip/stop release parked waiters (symmetric with Workflow)', () => {
	it('releases a parked wait() waiter on skip', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.pause()
		const settled = new WorkflowObservation(false)
		const waiting = phase.wait().then(() => {
			settled.value = true
		})
		await Promise.resolve()
		expect(settled.value).toBe(false)
		phase.skip()
		await waiting
		expect(settled.value).toBe(true)
	})

	it('releases a parked wait() waiter on stop', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		phase.pause()
		const settled = new WorkflowObservation(false)
		const waiting = phase.wait().then(() => {
			settled.value = true
		})
		await Promise.resolve()
		expect(settled.value).toBe(false)
		phase.stop()
		await waiting
		expect(settled.value).toBe(true)
	})
})

describe('Phase — leak checks (repeated pause/resume churn stays sound)', () => {
	it('clears paused state and resolves wait() across repeated pause and resume churn', async () => {
		const phase = requireWorkflowPhase(createWorkflow(buildPhaseWorkflow(1)))
		for (const i of Array.from({ length: 25 }).keys()) {
			void i
			phase.pause()
			expect(phase.paused).toBe(true)
			phase.resume()
			expect(phase.paused).toBe(false)
			await expect(phase.wait()).resolves.toBeUndefined()
		}
	})
})

describe('Phase — emit-safety', () => {
	it('isolates a throwing listener, routes it to the error handler, and still derives', () => {
		const errors = createErrorRecorder()
		const phase = requireWorkflowPhase(
			createWorkflow(buildPhaseWorkflow(1), { phases: { p: { error: errors.handler } } }),
		)
		phase.emitter.on('start', () => {
			throw new Error('listener boom')
		})
		expect(() => phase.task('t0')?.start()).not.toThrow()
		expect(phase.status).toBe('running')
		// The throw is routed to the emitter's error handler — (error, event) order.
		expect(errors.count).toBe(1)
		expect(errors.calls[0]?.[1]).toBe('start')
	})
})
