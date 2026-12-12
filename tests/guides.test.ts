// The consumer-side guides-parity drop-in: runs `@orkestrel/guide`'s checks against
// this repo's own `guides/README.md` manifest. The constants that follow are this
// package's own, as is the executed section that closes the file.

import type { TaskInterface, TaskUpdate } from '@src/core'
import { GuideCommand } from '@orkestrel/guide/server'
import { readInventory } from '@orkestrel/test/server'
import { createVitest } from 'vitest/node'

/** Every fence language this package's guides are allowed to use. */
const FENCE_LANGUAGES = Object.freeze(['ts'])
/** The fence language whose blocks count as worked examples. */
const EXAMPLE_LANGUAGE = 'ts'
/** The package identity that binds its manifest, module map, and README pitch. */
const PACKAGE_NAME = '@orkestrel/workflow'
/** The one guide this package sources, whose tagline the README pitch equals. */
const GUIDE_SPEC = 'guides/workflow.md'
/** Each import specifier this package's own guides may resolve against, mapped to its face. */
const MODULES = Object.freeze({
	[PACKAGE_NAME]: 'src/core',
	'@orkestrel/workflow/browser': 'src/browser',
	'@orkestrel/workflow/server': 'src/server',
})
/**
 * Declarations deliberately kept out of the barrel, as `computeSymbolKey` strings.
 *
 * Empty: every class is star-exported from its face's `index.ts` barrel. The assertion that
 * follows it fails when a name listed here stops being stranded, so a name added here cannot rot.
 */
const INTERNAL: readonly string[] = Object.freeze([])

await new GuideCommand({
	root: new URL('../', import.meta.url),
	patterns: ['src/**/*.ts', 'tests/**/*.ts', 'guides/*.md', '*.md', 'package.json'],
	modules: MODULES,
	languages: FENCE_LANGUAGES,
	language: EXAMPLE_LANGUAGE,
	reader: readInventory,
	runner: createVitest,
}).execute(async ({ files, report, rows }) => {
	const { isRecord, parseJSON } = await import('@orkestrel/contract')
	const { computeSymbolKey, findMissingSymbols } = await import('@orkestrel/guide')
	const { createDatabase, createInMemoryDriver } = await import('@orkestrel/database')
	const { createJSONDriver } = await import('@orkestrel/database/server')
	const { createLogicalReasoner } = await import('@orkestrel/reason')
	const { createRecorder, requireValue, waitForAbort, waitForCondition } =
		await import('@orkestrel/test')
	const { createScratch } = await import('@orkestrel/test/server')
	const { isTimeoutError } = await import('@orkestrel/timeout')
	const { join } = await import('node:path')
	const {
		buildEntryId,
		Collection,
		definitionToSnapshot,
		createFlowPacer,
		createFlowRunner,
		createInMemoryWorkflowStorage,
		createLifecycle,
		createWorkflow,
		createWorkflowManager,
		createWorkflowPersistence,
		createWorkflowRunner,
		createWorkflowStorage,
		taskUpdateContract,
		WORKFLOW_TABLES,
	} = await import('@src/core')
	const { readHostPair } = await import('@src/browser')
	const { describe, expect, it, onTestFinished } = await import('vitest')
	const own = requireValue(
		rows.find((row) => row.entry.spec === GUIDE_SPEC),
		`Missing manifest row: ${GUIDE_SPEC}`,
	)
	const manifest = parseJSON(requireValue(files['package.json'], 'Missing inventory: package.json'))
	if (!isRecord(manifest)) throw new Error('Invalid package manifest: package.json')
	// The guide wraps its prose, so a prose pin compares against the text with whitespace collapsed.
	const prose = requireValue(files[GUIDE_SPEC], `Missing inventory: ${GUIDE_SPEC}`).replace(
		/\s+/g,
		' ',
	)

	it('lists at least one guide in the manifest', () => {
		expect(report.input).toEqual([])
		expect(rows.length).toBeGreaterThan(0)
		expect(own.entry.spec).toBe(GUIDE_SPEC)
	})

	// The example half of the equality case is silent over an empty population: with no
	// title on both sides `findDrift` compares no pair and the case passes on the summaries
	// alone. This pins the population this repository's own guide contributes, so removing
	// every `@example` title reddens the suite instead of quietly retiring half the gate.
	// The failure names both title sets, because a pin reporting only its own emptiness
	// leaves the reader to work out which side dropped the title.
	it('pairs at least one example title across the guide and the source', () => {
		expect(report.examples.titles.filter((finding) => finding.spec === GUIDE_SPEC)).toEqual([])
	})

	// The README's pitch and the guide's tagline are one text, each read as the blockquote
	// under its file's H1. The native report owns their comparison. The manifest assertion
	// binds that report to this package rather than allowing an unrelated package identity.
	it('opens the README with the guide tagline', () => {
		expect(manifest.name).toBe(PACKAGE_NAME)
		expect(report.pitch).toEqual([])
	})

	describe.for(rows.map((row) => ({ ...row, concept: row.entry.concept })))(
		'guide $concept',
		({ entry, guide, source }) => {
			it('uses only listed fence languages', () => {
				expect(report.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('extracts a non-empty documented surface', () => {
				expect(guide.surface().length).toBeGreaterThan(0)
			})
			it('re-exports every direct declaration that is not named internal', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(stranded.filter((key) => !INTERNAL.includes(key))).toEqual([])
			})
			it('names no symbol internal that the barrel already exports', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(INTERNAL.filter((key) => !stranded.includes(key))).toEqual([])
			})
			it('re-exports only direct declarations', () => {
				expect(findMissingSymbols(source.surface(), source.exports())).toEqual([])
			})
			it('documents every barrel export', () => {
				expect(findMissingSymbols(source.surface(), guide.surface())).toEqual([])
			})
			it('documents only barrel exports', () => {
				expect(findMissingSymbols(guide.surface(), source.surface())).toEqual([])
			})

			it('exposes no hidden module-scope declarations', () => {
				expect(source.hidden().map(computeSymbolKey)).toEqual([])
			})

			it('documents a populated method group', () => {
				expect(report.sections.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('keeps behavioral interfaces and implementing classes in parity', () => {
				expect(report.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('documents every behavioral declaration in its method group', () => {
				expect(report.declarations.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			// The equality gate: a `Summary` cell against its export's description paragraph, a
			// titled fence against the `@example` of that title. `findDrift` owns the comparison
			// and names both sides; converge the two sides through the native entry, never by
			// weakening this assertion. `findDrift` pairs an example only where a title is
			// present on both sides, so an untitled `@example` block is outside this case. Each
			// collected line is the spec, the key, and each side's text or `absent` — the same
			// worklist the native entry prints, so a failure here is read the way that command's
			// output is.
			it('keeps every compared summary and example equal to its source', () => {
				expect(report.drift.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('documents an example for every Surface function', () => {
				expect(report.examples.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
				expect(report.examples.functions.filter((finding) => finding.spec === entry.spec)).toEqual(
					[],
				)
			})

			it('documents an example for every method', () => {
				expect(report.examples.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('imports only real exports in every ```ts fence', () => {
				expect(report.imports.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('resolves every relative link', () => {
				expect(report.links.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})
			it('links only to test files that exist', () => {
				expect(report.tests.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})
		},
	)

	// Name resolution is not a behavioural proof: a fence documenting a value the code
	// contradicts passes every preceding parity assertion. These cases transcribe each
	// value-claiming fence of `guides/workflow.md` and assert the value its `//` comment claims.
	// Change a fence, change the transcription beside it.
	describe('guide fences', () => {
		it('returns the status the run-a-workflow fence claims', async () => {
			const runner = createWorkflowRunner({ functions: { compile: () => 'built' } })
			onTestFinished(() => runner.destroy())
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
		})

		it('returns the answers the four-tables fence claims', () => {
			const lifecycle = createLifecycle()
			expect(lifecycle.transition({ from: 'pending', event: 'start', retryable: true }).to).toBe(
				'running',
			)
			expect(
				lifecycle.transition({ from: 'completed', event: 'start', retryable: true }).accepted,
			).toBe(false)
			expect(
				lifecycle.derive({
					level: 'phase',
					started: true,
					open: false,
					failed: false,
					stopped: false,
					completed: true,
				}).status,
			).toBe('completed')
			expect(
				lifecycle.admit({ tree: 'ready', valid: true, claim: 'claimed', aborted: false }).admitted,
			).toBe(true)
			expect(
				lifecycle.settle({ aborted: false, expired: true, rejected: false, retryable: false })
					.origin,
			).toBe('timeout')
		})

		it('throws `INVARIANT` for a subject outside the transition domain', () => {
			const lifecycle = createLifecycle()
			expect(() =>
				Reflect.apply(lifecycle.transition, lifecycle, [{ from: 'pending', event: 'start' }]),
			).toThrow(expect.objectContaining({ code: 'INVARIANT' }))
		})

		it('keeps both trees of the shared-evaluator fence pending', () => {
			const lifecycle = createLifecycle()
			const first = createWorkflow({ id: 'first', name: 'First', phases: [] }, { lifecycle })
			const second = createWorkflow({ id: 'second', name: 'Second', phases: [] }, { lifecycle })
			expect(first.status).toBe('pending')
			expect(second.status).toBe('pending')
		})

		it('throws the refusal the construction-options fence claims', () => {
			expect(() => createWorkflowStorage({ database: Reflect.get({}, 'database') })).toThrow(
				'createWorkflowStorage: missing required option database; expected a workflow database',
			)
		})

		it('returns the attempt results the attempts fence claims', async () => {
			const reasons = createRecorder<[boolean]>()
			const runner = createWorkflowRunner({
				functions: {
					flaky: (controller) => {
						if (controller.attempt === 1) throw new Error('first attempt fails')
						return controller.attempt
					},
					hang: (controller) =>
						new Promise<null>((resolve) => {
							controller.signal.addEventListener('abort', () => {
								reasons.handler(isTimeoutError(controller.signal.reason))
								resolve(null)
							})
						}),
				},
			})
			onTestFinished(() => runner.destroy())
			const result = await runner.execute({
				id: 'attempts',
				name: 'Attempts',
				phases: [
					{
						id: 'work',
						name: 'Work',
						tasks: [
							{ id: 'retry', name: 'Retry', behavior: 'flaky', retries: 1 },
							{ id: 'deadline', name: 'Deadline', behavior: 'hang', timeout: 5 },
						],
					},
				],
			})
			expect(result.results[0]?.result).toEqual({ success: true, value: 2 })
			expect(result.results[1]?.result).toMatchObject({
				success: false,
				error: { origin: 'timeout' },
			})
			expect(reasons.calls).toEqual([[true]])
		})

		it('returns the ordered results the flow-runner fence claims', async () => {
			const runner = createFlowRunner<number, number>({
				handler: (controller) => controller.input * 10 + controller.attempt,
			})
			onTestFinished(() => runner.destroy())
			expect(await runner.execute([1, 2])).toEqual([11, 21])
		})

		it('applies the tree edits the edit fence claims', () => {
			const workflow = createWorkflow({
				id: 'release',
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			})
			const build = requireValue(workflow.phase('build'), 'Missing phase: build')
			expect(build.add({ id: 'lint', name: 'Lint' }).success).toBe(true)
			expect(build.move('lint', 0).success).toBe(true)
			expect(build.update('lint', { name: 'Lint sources' }).success).toBe(true)
			build.patch({ description: 'Compiles and lints' })
			expect(build.task('lint')?.name).toBe('Lint sources')
			expect(build.snapshot().tasks.map((task) => task.id)).toEqual(['lint', 'compile'])
			const ship = { id: 'ship', name: 'Ship', tasks: [{ id: 'upload', name: 'Upload' }] }
			expect(workflow.add(ship).success).toBe(true)
			expect(workflow.move('ship', 0).success).toBe(true)
			expect(workflow.update('ship', { name: 'Publish' }).success).toBe(true)
			expect(workflow.snapshot().phases.map((phase) => phase.name)).toEqual(['Publish', 'Build'])
		})

		it('reads the entries the collection fence claims', () => {
			const workflow = createWorkflow({
				id: 'docs',
				name: 'Docs',
				phases: [{ id: 'write', name: 'Write', tasks: [{ id: 'draft', name: 'Draft' }] }],
			})
			const tasks = new Collection<TaskInterface, TaskUpdate>(taskUpdateContract)
			for (const task of workflow.phase('write')?.tasks.tasks() ?? []) tasks.append(task)
			expect(tasks.entries().map((task) => task.id)).toEqual(['draft'])
			expect(tasks.entry('draft')?.name).toBe('Draft')
		})

		it('settles the statuses the lifecycle fence claims', () => {
			const workflow = createWorkflow({
				id: 'audit',
				name: 'Audit',
				phases: [
					{
						id: 'scan',
						name: 'Scan',
						tasks: [
							{ id: 'read', name: 'Read' },
							{ id: 'parse', name: 'Parse' },
						],
					},
				],
			})
			const scan = requireValue(workflow.phase('scan'), 'Missing phase: scan')
			const read = requireValue(scan.task('read'), 'Missing task: read')
			read.patch({ description: 'Reads the inputs' })
			read.start()
			expect(read.report({ note: 'Reading', progress: { progress: 1, total: 2 } }).success).toBe(
				true,
			)
			expect(read.pulse()).toBe(true)
			expect(read.lapse()).toBe(true)
			read.pause()
			read.resume()
			read.complete({ files: 12 })
			expect(read.snapshot().status).toBe('completed')
			const parse = requireValue(scan.task('parse'), 'Missing task: parse')
			parse.start()
			parse.fail({ origin: 'handler', message: 'parser exited 2' })
			expect(scan.status).toBe('failed')
			scan.pause()
			scan.resume()
			expect(workflow.status).toBe('completed')
			const empty = createWorkflow({ id: 'empty', name: 'Empty', phases: [] })
			empty.complete()
			expect(empty.status).toBe('completed')
			const halted = createWorkflow({ id: 'halted', name: 'Halted', phases: [] })
			halted.skip()
			halted.stop()
			expect(halted.status).toBe('skipped')
		})

		it('completes the controller run the activity fence claims', async () => {
			const runner = createWorkflowRunner({
				functions: {
					build: async (controller) => {
						controller.report({ note: 'Compiling', progress: { progress: 1, total: 2 } })
						controller.pulse()
						await controller.wait()
						return controller.attempt
					},
				},
			})
			onTestFinished(() => runner.destroy())
			const result = await runner.execute({
				id: 'ci',
				name: 'CI',
				phases: [
					{
						id: 'main',
						name: 'Main',
						tasks: [{ id: 'compile', name: 'Compile', behavior: 'build' }],
					},
				],
			})
			expect(result.status).toBe('completed')
			expect(result.results[0]?.result).toEqual({ success: true, value: 1 })
		})

		it('orders the spawned sibling after the declared units, as the fan-out fence claims', async () => {
			const runner = createFlowRunner<number, number>({
				handler: (controller) => {
					if (controller.input === 1) void controller.spawn(3)
					return controller.input
				},
			})
			expect(await runner.execute([1, 2])).toEqual([1, 2, 3])
			expect(runner.spawn(4)).toBeUndefined()
			await runner.destroy()
		})

		it('reads no host pair under Node.js, as the host-pair fence claims', () => {
			expect(readHostPair('requestIdleCallback', 'cancelIdleCallback')).toBeUndefined()
		})

		it('reads the stores and the registry the restore fence claims', async () => {
			const storage = createInMemoryWorkflowStorage()
			const runner = createWorkflowRunner({ storage })
			await runner.execute({
				id: 'nightly',
				name: 'Nightly',
				phases: [{ id: 'sync', name: 'Sync', tasks: [{ id: 'pull', name: 'Pull' }] }],
			})
			const entries = await storage.journal.load('nightly')
			expect(entries[0]?.event).toBe('execute')
			const snapshot = requireValue(await storage.snapshots.get('nightly'), 'Missing snapshot')
			expect(snapshot.status).toBe('completed')
			await storage.snapshots.set(snapshot)
			await storage.journal.clear()
			expect(await storage.journal.load('nightly')).toEqual([])
			expect(await runner.restore()).toEqual([])
			await runner.destroy()
			const manager = createWorkflowManager({ store: createInMemoryWorkflowStorage().snapshots })
			manager.add({ id: 'draft', name: 'Draft', phases: [] })
			expect(await manager.save('draft')).toBe(true)
			expect(manager.workflows().map((workflow) => workflow.id)).toEqual(['draft'])
			manager.clear()
			expect(manager.workflows()).toEqual([])
		})

		it('stores the entry the persistence fence claims', async () => {
			const storage = createInMemoryWorkflowStorage()
			const workflow = createWorkflow({
				id: 'audit',
				name: 'Audit',
				phases: [{ id: 'scan', name: 'Scan', tasks: [{ id: 'read', name: 'Read' }] }],
			})
			const persistence = createWorkflowPersistence({
				workflow,
				storage,
				owner: 'writer-1',
				now: Date.now,
			})
			expect(
				await persistence.record({ event: 'execute', path: [], snapshot: workflow.snapshot() }),
			).toBe(true)
			expect(await persistence.finalize()).toBe(true)
			persistence.detach()
			const entries = await storage.journal.load('audit')
			expect(entries.map((entry) => [entry.sequence, entry.owner])).toEqual([[0, 'writer-1']])
		})

		it('resolves pacer waits and rejects an aborted wait with its reason, as the pacer fence claims', async () => {
			const pacer = createFlowPacer()
			const reason = new Error('cancelled')
			const controller = new AbortController()
			controller.abort(reason)
			await expect(pacer.yield()).resolves.toBeUndefined()
			await expect(pacer.delay(5)).resolves.toBeUndefined()
			await expect(pacer.delay(5, { signal: controller.signal })).rejects.toBe(reason)
		})

		it('rejects a stored workflow id with `CLAIM` until its rows are removed', async () => {
			const storage = createInMemoryWorkflowStorage()
			const runner = createWorkflowRunner({ storage })
			onTestFinished(() => runner.destroy())
			const definition = {
				id: 'release',
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			}
			const first = await runner.execute(definition)
			expect(first.durable).toBe(true)
			const second = await runner.execute(definition).catch((error: unknown) => error)
			expect(second).toMatchObject({ code: 'CLAIM' })
			await storage.journal.remove('release')
			await storage.snapshots.delete('release')
			const third = await runner.execute(definition)
			expect(third.status).toBe('completed')
		})

		it('refuses task edits of a pending phase after a workflow stop and before the pending suffix, as the edit prose claims', () => {
			const halted = createWorkflow({
				id: 'halted',
				name: 'Halted',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			})
			const build = requireValue(halted.phase('build'), 'Missing phase: build')
			halted.stop()
			expect([build.status, build.add({ id: 'lint', name: 'Lint' }).success]).toEqual([
				'pending',
				false,
			])
			const fixed = createWorkflow({
				id: 'fixed',
				name: 'Fixed',
				phases: [
					{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A' }] },
					{ id: 'two', name: 'Two', tasks: [{ id: 'b', name: 'B' }] },
				],
			})
			requireValue(fixed.phase('two')?.task('b'), 'Missing task: b').start()
			const one = requireValue(fixed.phase('one'), 'Missing phase: one')
			expect([
				one.status,
				one.add({ id: 'c', name: 'C' }).success,
				one.remove('a').success,
				one.update('a', { name: 'Again' }).success,
			]).toEqual(['pending', false, false, false])
		})

		it('lists `context.faults` only for a refused patch and for a definition its contract refuses or that repeats an id, as the edit prose claims', () => {
			const workflow = createWorkflow({
				id: 'release',
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			})
			const build = requireValue(workflow.phase('build'), 'Missing phase: build')
			expect(build.remove('absent')).toEqual({
				success: false,
				error: expect.objectContaining({ code: 'MUTATION', context: { id: 'absent' } }),
			})
			const malformed: unknown = { name: '' }
			expect(Reflect.apply(build.update, build, ['compile', malformed])).toMatchObject({
				success: false,
				error: {
					code: 'MUTATION',
					context: { id: 'compile', faults: [expect.objectContaining({ path: ['name'] })] },
				},
			})
			expect(build.update('compile', {})).toMatchObject({
				success: false,
				error: { code: 'MUTATION', context: { id: 'compile', faults: [] } },
			})
			expect(
				workflow.add({
					id: 'docs',
					name: 'Docs',
					tasks: [
						{ id: 'write', name: 'Write' },
						{ id: 'write', name: 'Write again' },
					],
				}),
			).toEqual({
				success: false,
				error: expect.objectContaining({
					code: 'MUTATION',
					context: { faults: [], duplicates: [['tasks', '1', 'id']] },
				}),
			})
		})

		it('refuses a `createLifecycle` option with `INVARIANT` and another door with `SCHEDULE`, as the construction-options prose claims', () => {
			expect(() => Reflect.apply(createLifecycle, undefined, [{ reason: 5 }])).toThrow(
				expect.objectContaining({
					code: 'INVARIANT',
					context: { fault: expect.objectContaining({ key: 'reason' }) },
				}),
			)
			expect(() => createWorkflowStorage({ database: Reflect.get({}, 'database') })).toThrow(
				expect.objectContaining({
					code: 'SCHEDULE',
					context: expect.objectContaining({ door: 'createWorkflowStorage' }),
				}),
			)
		})

		it('redelivers a restored attempt under a higher `attempt` number, as the attempts prose claims', async () => {
			const storage = createInMemoryWorkflowStorage()
			const definition = {
				id: 'deliver',
				name: 'Deliver',
				phases: [
					{
						id: 'main',
						name: 'Main',
						tasks: [{ id: 'send', name: 'Send', behavior: 'send', retries: 1 }],
					},
				],
			}
			await storage.journal.save({
				id: buildEntryId('deliver', 0),
				run: 'deliver',
				sequence: 0,
				event: 'execute',
				owner: 'runner-a',
				timestamp: 1,
				path: [],
				snapshot: definitionToSnapshot(definition, 1),
			})
			await storage.journal.save({
				id: buildEntryId('deliver', 1),
				run: 'deliver',
				sequence: 1,
				event: 'start',
				owner: 'runner-a',
				timestamp: 2,
				path: ['main', 'send'],
				attempt: 1,
			})
			await storage.jobs.save({ id: 'deliver', input: 'deliver', attempts: 0 })
			const deliveries = createRecorder<[string, number]>()
			const runner = createWorkflowRunner({
				storage,
				functions: {
					send: (controller) => {
						deliveries.handler(controller.task.id, controller.attempt)
						return 'sent'
					},
				},
			})
			onTestFinished(() => runner.destroy())
			const [result] = await runner.restore()
			expect(result?.status).toBe('completed')
			expect(deliveries.calls).toEqual([['send', 2]])
		})

		it('rejects every later run that reaches a lease with `SCHEDULE` after a started pool floor spends its restarts, and resolves an aborted run `stopped`, as the pools prose claims', async () => {
			const loss = new AbortController()
			const destroyed = createRecorder<[]>()
			const runner = createWorkflowRunner<string>({
				pool: {
					create: () => 'socket',
					on: { destroy: destroyed.handler },
					watch: (_resource, signal) => waitForAbort(AbortSignal.any([loss.signal, signal])),
					min: 1,
					restarts: 0,
				},
				functions: { use: (controller) => controller.resource },
			})
			onTestFinished(() => runner.destroy())
			const first = await runner.execute(
				{
					id: 'first',
					name: 'First',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
				},
				{ timeout: 300 },
			)
			expect(first.status).toBe('completed')
			loss.abort()
			await waitForCondition('the pool disposed its lost idle record', () => destroyed.count === 1)
			const second = await runner
				.execute(
					{
						id: 'second',
						name: 'Second',
						phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
					},
					{ timeout: 300 },
				)
				.then(
					() => undefined,
					(error: unknown) => error,
				)
			const third = await runner
				.execute(
					{
						id: 'third',
						name: 'Third',
						phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
					},
					{ timeout: 300 },
				)
				.then(
					() => undefined,
					(error: unknown) => error,
				)
			expect([second, third]).toEqual([
				expect.objectContaining({ code: 'SCHEDULE' }),
				expect.objectContaining({ code: 'SCHEDULE' }),
			])
			const aborted = await runner.execute(
				{
					id: 'fourth',
					name: 'Fourth',
					phases: [{ id: 'one', name: 'One', tasks: [{ id: 'a', name: 'A', behavior: 'use' }] }],
				},
				{ signal: AbortSignal.abort() },
			)
			expect(aborted.status).toBe('stopped')
		})

		it('rejects a `load` call with `RESTORE` for a row whose key column disagrees with its entry and with `INVARIANT` for a malformed run id, as the storage-faults prose claims', async () => {
			const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const storage = createWorkflowStorage({ database })
			const workflow = createWorkflow({
				id: 'mirror',
				name: 'Mirror',
				phases: [{ id: 'scan', name: 'Scan', tasks: [{ id: 'read', name: 'Read' }] }],
			})
			const persistence = createWorkflowPersistence({
				workflow,
				storage,
				owner: 'writer-1',
				now: () => 1,
			})
			expect(
				await persistence.record({ event: 'execute', path: [], snapshot: workflow.snapshot() }),
			).toBe(true)
			const [entry] = await storage.journal.load('mirror')
			const stored = requireValue(entry, 'Missing entry: mirror')
			await database
				.table('entries')
				.set({ id: stored.id, run: 'mirror', sequence: 9, entry: stored })
			await expect(storage.journal.load('mirror')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
			})
			await expect(
				Reflect.apply(storage.journal.load, storage.journal, ['']),
			).rejects.toMatchObject({ name: 'WorkflowError', code: 'INVARIANT' })
		})

		it('rejects a `load` call with `RESTORE` for a stored row that fails admission, as the storage-faults prose claims', async () => {
			const database = createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
			onTestFinished(() => database.close())
			const storage = createWorkflowStorage({ database })
			await database.table('entries').set({
				id: buildEntryId('audit', 0),
				run: 'audit',
				sequence: 0,
				entry: { event: 'execute' },
			})
			await expect(storage.journal.load('audit')).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'RESTORE',
			})
		})

		it('settles a write in flight after `detach` and records no later edit, as the persistence prose claims', async () => {
			const storage = createInMemoryWorkflowStorage()
			const workflow = createWorkflow({
				id: 'audit',
				name: 'Audit',
				phases: [{ id: 'scan', name: 'Scan', tasks: [{ id: 'read', name: 'Read' }] }],
			})
			const persistence = createWorkflowPersistence({
				workflow,
				storage,
				owner: 'writer-1',
				now: Date.now,
			})
			const written = persistence.record({
				event: 'execute',
				path: [],
				snapshot: workflow.snapshot(),
			})
			persistence.detach()
			expect(workflow.phase('scan')?.add({ id: 'lint', name: 'Lint' }).success).toBe(true)
			expect([await written, await persistence.finalize()]).toEqual([true, true])
			expect((await storage.journal.load('audit')).map((entry) => entry.event)).toEqual(['execute'])
		})

		it('loads the `@orkestrel/reason` evaluator through the `FlowRunner` module graph of the package entry, as the flow-runner prose claims', () => {
			expect(createLogicalReasoner).toBeTypeOf('function')
			expect(manifest.exports).toMatchObject({
				'.': { import: { default: './dist/src/core/index.js' } },
			})
			expect([
				files['src/core/index.ts'],
				files['src/core/FlowRunner.ts'],
				files['src/core/helpers.ts'],
			]).toEqual([
				expect.stringContaining("export * from './FlowRunner.js'"),
				expect.stringMatching(/^import \{[^}]*\} from '\.\/helpers\.js'$/m),
				expect.stringMatching(/^import \{[^}]*\} from '@orkestrel\/reason'$/m),
			])
			expect(prose).toContain(
				'The package entry loads the `@orkestrel/reason` evaluator, so a process that imports the `FlowRunner` class alone still loads it.',
			)
		})

		it('settles a run whose job removal fails with a `final` fault and a `durable` field of the `false` value over a stored final entry and snapshot, as the durable-runs prose claims', async () => {
			const inner = createInMemoryWorkflowStorage()
			const runner = createWorkflowRunner({
				storage: {
					...inner,
					jobs: {
						save: (job) => inner.jobs.save(job),
						load: () => inner.jobs.load(),
						remove: () => Promise.reject(new Error('disk full')),
						clear: () => inner.jobs.clear(),
					},
				},
			})
			const result = await runner.execute({
				id: 'release',
				name: 'Release',
				phases: [{ id: 'build', name: 'Build', tasks: [{ id: 'compile', name: 'Compile' }] }],
			})
			const last = requireValue(
				(await inner.journal.load('release')).at(-1),
				'Missing entry: release',
			)
			const snapshot = requireValue(await inner.snapshots.get('release'), 'Missing snapshot')
			expect([
				result.status,
				result.durable,
				result.fault?.checkpoint,
				snapshot.status,
				snapshot.sequence,
				(await inner.jobs.load()).map((job) => job.id),
			]).toEqual(['completed', false, 'final', 'completed', last.sequence, ['release']])
			await expect(runner.destroy()).rejects.toMatchObject({ code: 'STORAGE' })
			expect(prose).toContain(
				"The `durable` field reads the `true` value only when the final entry and the final snapshot reached storage and the run queue removed the run's stored job. A failed removal settles the run with the `durable` field at the `false` value and a `fault` field whose `checkpoint` member reads the `final` value, although the entry and the snapshot are stored.",
			)
		})

		it('keeps only the later instance rows when two JSON driver instances in one process share one file, as the drivers prose claims', async () => {
			const scratch = createScratch({ prefix: 'wf-guide-json-' })
			onTestFinished(() => scratch.destroy())
			const path = join(scratch.path, 'workflow.json')
			const first = createDatabase({ driver: createJSONDriver(path), tables: WORKFLOW_TABLES })
			const second = createDatabase({ driver: createJSONDriver(path), tables: WORKFLOW_TABLES })
			onTestFinished(() => first.close())
			onTestFinished(() => second.close())
			await first.open()
			await second.open()
			await createWorkflowStorage({ database: first }).jobs.save({
				id: 'nightly',
				input: 'nightly',
				attempts: 0,
			})
			await createWorkflowStorage({ database: second }).jobs.save({
				id: 'release',
				input: 'release',
				attempts: 0,
			})
			const reader = createDatabase({ driver: createJSONDriver(path), tables: WORKFLOW_TABLES })
			onTestFinished(() => reader.close())
			expect(
				(await createWorkflowStorage({ database: reader }).jobs.load()).map((job) => job.id),
			).toEqual(['release'])
			expect(prose).toContain(
				'Give one JSON file to one driver instance in one process. The JSON driver is a decorator over the in-memory driver',
			)
		})

		it('rejects `destroy` with `STORAGE` for a failed job-store removal and with `SCHEDULE` for a failed pool cleanup or both, and still destroys the emitter, as the runner-methods prose claims', async () => {
			const kept = createInMemoryWorkflowStorage()
			const store = createWorkflowRunner({
				storage: {
					...kept,
					jobs: {
						save: (job) => kept.jobs.save(job),
						load: () => kept.jobs.load(),
						remove: () => Promise.reject(new Error('disk full')),
						clear: () => kept.jobs.clear(),
					},
				},
				functions: { use: () => 'built' },
			})
			const pool = createWorkflowRunner<string>({
				pool: {
					create: () => 'socket',
					destroy: () => {
						throw new Error('close failed')
					},
				},
				functions: { use: (controller) => controller.resource },
			})
			const held = createInMemoryWorkflowStorage()
			const both = createWorkflowRunner<string>({
				storage: {
					...held,
					jobs: {
						save: (job) => held.jobs.save(job),
						load: () => held.jobs.load(),
						remove: () => Promise.reject(new Error('disk full')),
						clear: () => held.jobs.clear(),
					},
				},
				pool: {
					create: () => 'socket',
					destroy: () => {
						throw new Error('close failed')
					},
				},
				functions: { use: (controller) => controller.resource },
			})
			const definition = {
				id: 'release',
				name: 'Release',
				phases: [
					{
						id: 'build',
						name: 'Build',
						tasks: [{ id: 'compile', name: 'Compile', behavior: 'use' }],
					},
				],
			}
			await store.execute(definition)
			await pool.execute(definition)
			await both.execute(definition)
			await expect(store.destroy()).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'STORAGE',
				context: { queue: 'cleanup' },
			})
			await expect(pool.destroy()).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'SCHEDULE',
				context: { pool: 'cleanup' },
			})
			await expect(both.destroy()).rejects.toMatchObject({
				name: 'WorkflowError',
				code: 'SCHEDULE',
				context: { queue: 'cleanup', pool: 'cleanup' },
			})
			expect([store.emitter.destroyed, pool.emitter.destroyed, both.emitter.destroyed]).toEqual([
				true,
				true,
				true,
			])
			expect(prose).toContain(
				'A failed teardown still destroys the emitter and rejects with a `WorkflowError` instance: the `STORAGE` code for a failed job-store removal in the run queue, and the `SCHEDULE` code for a failed pool cleanup or a failure in both.',
			)
		})
	})
})
