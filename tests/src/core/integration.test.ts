import type { WorkflowDefinition } from '@src/core'
import {
	createLifecycle,
	createWorkflow,
	createWorkflowManager,
	isWorkflowSnapshot,
	Workflow,
} from '@src/core'
import { requireValue } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'

const LIFECYCLE = createLifecycle()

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
		'restores a tree failed under `bail: %s` into a second tree with equal derived statuses',
		async ([bail, status, events, updated]) => {
			const clock = { value: 1_000 }
			const log: string[] = []
			const workflow = createWorkflow(RELEASE, {
				lifecycle: LIFECYCLE,
				now: () => clock.value,
				bail,
			})
			const build = requireValue(workflow.phase('build'))
			const compile = requireValue(build.task('compile'))
			const lint = requireValue(build.task('lint'))
			compile.emitter.on('fail', () => log.push('task fail'))
			build.emitter.on('fail', () => log.push('phase fail'))
			workflow.emitter.on('fail', () => log.push('workflow fail'))
			compile.start()
			lint.start()
			clock.value = 2_000
			compile.start()
			compile.fail({ origin: 'handler', message: 'exit 2' })
			lint.complete({ warnings: 0 })
			expect(log).toStrictEqual(events)
			expect(workflow.status).toBe(status)
			const parsed: unknown = JSON.parse(JSON.stringify(workflow.snapshot()))
			const snapshot = requireValue([parsed].find(isWorkflowSnapshot))
			// `updated` moves only when the workflow status changes.
			expect(snapshot.updated).toBe(updated)
			const restored = new Workflow(snapshot, { lifecycle: LIFECYCLE, now: () => clock.value })
			const manager = createWorkflowManager({
				store: {
					get: () => Promise.resolve(snapshot),
					set: () => Promise.resolve(),
					delete: () => Promise.resolve(),
				},
				lifecycle: LIFECYCLE,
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
				expect(tree.results()).toEqual(workflow.results())
				expect(tree.snapshot()).toEqual(snapshot)
				expect(tree.phase('build')?.task('compile')?.attempts).toBe(2)
			}
		},
	)

	it('completes a restored tree past its failed phase under `bail: false` while the source stays running', () => {
		const workflow = createWorkflow(RELEASE, { lifecycle: LIFECYCLE, bail: false })
		const compile = requireValue(workflow.phase('build')?.task('compile'))
		const lint = requireValue(workflow.phase('build')?.task('lint'))
		compile.start()
		compile.fail({ origin: 'timeout', message: 'took too long' })
		lint.skip()
		const restored = new Workflow(workflow.snapshot(), { lifecycle: LIFECYCLE, now: () => 0 })
		const publish = requireValue(restored.phase('ship')?.task('publish'))
		publish.start()
		publish.complete(null)
		expect(restored.status).toBe('completed')
		expect(restored.phase('build')?.status).toBe('failed')
		expect(workflow.status).toBe('running')
		expect(workflow.phase('ship')?.task('publish')?.status).toBe('pending')
	})
})
