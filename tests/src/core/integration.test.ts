import type { WorkflowDefinition } from '@src/core'
import { createWorkflow, createWorkflowManager, isWorkflowSnapshot, Workflow } from '@src/core'
import { createRecorder, requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { LIFECYCLE_FIXTURE, TestClock } from '../../setup.js'

const RELEASE: WorkflowDefinition = {
	id: 'release',
	name: 'Release',
	phases: [
		{
			id: 'build',
			name: 'Build',
			tasks: [
				{ id: 'compile', name: 'Compile', retries: 1 },
				{ id: 'lint', name: 'Lint' },
			],
		},
		{ id: 'ship', name: 'Ship', tasks: [{ id: 'publish', name: 'Publish' }] },
	],
}

describe('workflow entities', () => {
	it.for([
		[true, 'failed', ['task fail', 'phase fail', 'workflow fail'], 2_000],
		[false, 'running', ['task fail', 'phase fail'], 1_000],
	] as const)(
		'restores a tree failed under a `bail` policy of `%s` into a second tree with equal derived statuses',
		async ([bail, status, events, updated]) => {
			const clock = new TestClock(1_000)
			const log = createRecorder<readonly [event: string]>()
			const workflow = createWorkflow(RELEASE, {
				lifecycle: LIFECYCLE_FIXTURE,
				now: () => clock.now(),
				bail,
			})
			const build = requireValue(workflow.phase('build'))
			const compile = requireValue(build.task('compile'))
			const lint = requireValue(build.task('lint'))
			compile.emitter.on('fail', () => log.handler('task fail'))
			build.emitter.on('fail', () => log.handler('phase fail'))
			workflow.emitter.on('fail', () => log.handler('workflow fail'))
			compile.start()
			lint.start()
			clock.set(2_000)
			compile.start()
			compile.fail({ origin: 'handler', message: 'exit 2' })
			lint.complete({ warnings: 0 })
			expect(log.calls.flat()).toStrictEqual(events)
			expect(workflow.status).toBe(status)
			const parsed: unknown = JSON.parse(JSON.stringify(workflow.snapshot()))
			const snapshot = requireValue([parsed].find(isWorkflowSnapshot))
			// `updated` moves only when the workflow status changes.
			expect(snapshot.updated).toBe(updated)
			const restored = new Workflow(snapshot, {
				lifecycle: LIFECYCLE_FIXTURE,
				now: () => clock.now(),
			})
			const manager = createWorkflowManager({
				store: {
					get: () => Promise.resolve(snapshot),
					set: () => Promise.resolve(),
					delete: () => Promise.resolve(),
				},
				lifecycle: LIFECYCLE_FIXTURE,
			})
			const opened = requireValue(await manager.open('release'))
			for (const tree of [restored, opened]) {
				expect(tree.status).toBe(status)
				expect(tree.phases.phases().map((phase) => phase.status)).toStrictEqual([
					'failed',
					'pending',
				])
				expect(
					tree.phases.phases().flatMap((phase) => phase.tasks.tasks().map((task) => task.status)),
				).toStrictEqual(['failed', 'completed', 'pending'])
				expect(tree.results().map((result) => [result.task.id, result.status])).toStrictEqual([
					['compile', 'failed'],
					['lint', 'completed'],
				])
				expect(tree.snapshot()).toEqual(snapshot)
				expect(tree.phase('build')?.task('compile')?.attempts).toBe(2)
			}
		},
	)

	it('completes a restored tree past its failed phase under a `bail` policy of `false` while the source stays running', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE_FIXTURE, bail: false })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const lint = requireValue(workflow.phase('build')?.task('lint'))
		compile.start()
		compile.fail({ origin: 'timeout', message: 'took too long' })
		lint.skip()
		const restored = new Workflow(workflow.snapshot(), {
			lifecycle: LIFECYCLE_FIXTURE,
			now: () => 0,
		})
		const publish = requireValue(restored.phase('ship')?.task('publish'))
		publish.start()
		publish.complete(null)
		expect(restored.status).toBe('completed')
		expect(restored.phase('build')?.status).toBe('failed')
		expect(workflow.status).toBe('running')
		expect(workflow.phase('ship')?.task('publish')?.status).toBe('pending')
	})
})
