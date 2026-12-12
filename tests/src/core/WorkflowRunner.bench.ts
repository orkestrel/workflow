// Times `createWorkflowRunner` over the deep (50 phases of 4 tasks), wide (4 phases of 50 tasks),
// and flat (1 phase of 200 tasks) trees of trivial tasks, every run on one injected `Lifecycle`
// and one injected pacer that yields one `setImmediate` turn, so the host timer clamp of the
// default pacer does not swamp the CPU cost. The anchor of every cell is the same tree with the
// lifecycle injected, in the same run. A shape cell's measured side is that tree as well, so its
// ratio reads the instrument's own spread; the storage cell's measured side adds
// `createWorkflowStorage` over a fresh in-memory `@orkestrel/database` per iteration. Each cell
// asserts the run status, the task results, durability, and the handler calls on every side
// before it times them, so a behavior difference fails the file instead of skewing a number.
//
// Each side reads the median of its kept rounds. The ratio is the mean of two identical measured
// sides over the anchor, and the spread is the larger identical side over the smaller. A cell's
// bar is R × max(S, R / Rmin), rounded up to two decimals, where R and Rmin are the largest and
// smallest ratio the cell read across the six runs that set it and S is the largest spread it
// read in them. The bar sits outside both the spread within a run and the range across runs. The
// setting runs were ordinary lanes, not a solo window, so each bar is a regression guard, not a
// speed claim. A change that lowers the anchor's cost raises the storage cell's ratio, so re-set
// the storage bar by this formula in the change that lowers it.
//
// The delivered-slowdown cell adds a 400 µs busy wait to each task handler call and asserts that
// its ratio reads over the bar of the wide tree. The spin moves that ratio by at least twice the
// bar's distance from the smallest ratio of the wide tree, at the largest anchor cost per task
// the setting runs read, so the slowed side reads over the bar at any setting ratio.
import type { FlowPacerInterface } from '@src/core'
import {
	createLifecycle,
	createWorkflowRunner,
	createWorkflowStorage,
	WORKFLOW_TABLES,
} from '@src/core'
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { createRecorder } from '@orkestrel/test'
import { expect, it } from 'vitest'

// An odd count of kept rounds, so each median is one sample.
const TREE_ROUNDS = 7

const TREE_LIFECYCLE = createLifecycle()

const TREE_PACER: FlowPacerInterface = Object.freeze({
	yield: () => new Promise<void>((resolve) => setImmediate(resolve)),
	delay: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
})

// The bar of the wide tree, which the delivered-slowdown cell mirrors.
const TREE_MIRRORED_BAR = 1.19

const TREE_CELLS = Object.freeze(
	[
		{
			title: 'keeps the deep tree of 50 phases of 4 tasks under its bar of the same tree',
			phases: 50,
			tasks: 4,
			concurrency: 4,
			storage: false,
			spin: 0,
			iterations: 3,
			bar: 1.28,
			slowed: false,
		},
		{
			title: 'keeps the wide tree of 4 phases of 50 tasks under its bar of the same tree',
			phases: 4,
			tasks: 50,
			concurrency: 8,
			storage: false,
			spin: 0,
			iterations: 3,
			bar: TREE_MIRRORED_BAR,
			slowed: false,
		},
		{
			title: 'keeps the flat tree of 1 phase of 200 tasks under its bar of the same tree',
			phases: 1,
			tasks: 200,
			concurrency: Number.MAX_SAFE_INTEGER,
			storage: false,
			spin: 0,
			iterations: 3,
			bar: 1.21,
			slowed: false,
		},
		{
			title: 'keeps the wide tree on in-memory storage under its bar of the same tree without it',
			phases: 4,
			tasks: 50,
			concurrency: 8,
			storage: true,
			spin: 0,
			iterations: 3,
			bar: 2.26,
			slowed: false,
		},
		{
			title: 'reads the wide tree over its bar of the same tree when each task handler spins',
			phases: 4,
			tasks: 50,
			concurrency: 8,
			storage: false,
			spin: 400,
			iterations: 3,
			bar: TREE_MIRRORED_BAR,
			slowed: true,
		},
	].map((cell) => ({
		...cell,
		definition: {
			id: 'bench',
			name: 'bench',
			phases: Array.from({ length: cell.phases }, (_, phase) => ({
				id: `p${phase}`,
				name: `p${phase}`,
				concurrency: cell.concurrency,
				tasks: Array.from({ length: cell.tasks }, (_slot, task) => ({
					id: `p${phase}-t${task}`,
					name: `p${phase}-t${task}`,
					behavior: 'work',
				})),
			})),
		},
	})),
)

const TREE_EXECUTORS = Object.freeze({
	tree: async (cell: (typeof TREE_CELLS)[number], measured: boolean) => {
		const handled = createRecorder<[id: string]>()
		const spin = measured ? cell.spin / 1000 : 0
		const database =
			measured && cell.storage
				? createDatabase({ driver: createInMemoryDriver(), tables: WORKFLOW_TABLES })
				: undefined
		const runner = createWorkflowRunner({
			pacer: TREE_PACER,
			lifecycle: TREE_LIFECYCLE,
			functions: {
				work: (controller) => {
					const until = performance.now() + spin
					while (performance.now() < until) {
						// The delivered slowdown: a busy wait on the clock for `spin` microseconds.
					}
					handled.handler(controller.task.id)
					return 1
				},
			},
			...(database === undefined ? {} : { storage: createWorkflowStorage({ database }) }),
		})
		const result = await runner.execute(cell.definition)
		await runner.destroy()
		await database?.close()
		return {
			status: result.status,
			durable: result.durable === true,
			completed: result.results.filter(
				(entry) => entry.status === 'completed' && entry.result?.success === true,
			).length,
			handled: handled.count,
			distinct: new Set(handled.calls.map(([id]) => id)).size,
		}
	},
})

// Two identical measured sides read the spread; the third side is the anchor.
const TREE_SIDES = Object.freeze([
	{ name: 'measured-a', measured: true },
	{ name: 'measured-b', measured: true },
	{ name: 'anchor', measured: false },
])

it.for(TREE_CELLS)('$title', { timeout: 600_000 }, async (cell, { bench, annotate }) => {
	const count = cell.phases * cell.tasks
	for (const side of TREE_SIDES) {
		expect({ side: side.name, ...(await TREE_EXECUTORS.tree(cell, side.measured)) }).toStrictEqual({
			side: side.name,
			status: 'completed',
			durable: side.measured && cell.storage,
			completed: count,
			handled: count,
			distinct: count,
		})
	}
	const samples = new Map<string, number[]>(TREE_SIDES.map((side) => [side.name, []]))
	// Sides run interleaved, one sample each per round and in a rotated order, so host drift and
	// position reach every side alike; the first round warms the runner and is discarded.
	for (const round of Array(TREE_ROUNDS + 1).keys()) {
		const shift = round % TREE_SIDES.length
		for (const side of [...TREE_SIDES.slice(shift), ...TREE_SIDES.slice(0, shift)]) {
			const result = await bench(side.name, {}, () => TREE_EXECUTORS.tree(cell, side.measured)).run(
				{
					iterations: cell.iterations,
					time: 0,
					warmupIterations: 0,
					warmupTime: 0,
					throws: true,
				},
			)
			if (round > 0) samples.get(side.name)?.push(result.latency.p50)
		}
	}
	const kept = [...samples.values()].map((list) => list.length)
	const [measuredA, measuredB, tree] = TREE_SIDES.map(
		(side) =>
			(samples.get(side.name) ?? []).toSorted((left, right) => left - right)[
				Math.floor(TREE_ROUNDS / 2)
			] ?? Number.NaN,
	)
	const [sideA, sideB, anchor] = [
		measuredA ?? Number.NaN,
		measuredB ?? Number.NaN,
		tree ?? Number.NaN,
	]
	const ratio = (sideA + sideB) / 2 / anchor
	const spread = Math.max(sideA, sideB) / Math.min(sideA, sideB)
	await annotate(
		`tree ${JSON.stringify({ phases: cell.phases, tasks: cell.tasks, storage: cell.storage, spin: cell.spin, medians: { sideA, sideB, anchor }, ratio, spread, bar: cell.bar })}`,
		'reading',
	)
	expect(kept).toStrictEqual(TREE_SIDES.map(() => TREE_ROUNDS))
	expect({
		finite: Number.isFinite(ratio) && Number.isFinite(spread),
		over: ratio > cell.bar,
	}).toStrictEqual({ finite: true, over: cell.slowed })
})
