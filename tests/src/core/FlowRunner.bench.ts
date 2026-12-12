// Times `createFlowRunner` over the B1 load (each handler returns its input) and the B3 load (each
// handler rejects its first attempt, then returns) at 200 units per iteration, and over the
// construction arm (a runner built, run, and destroyed over 0, 1, and 7 units at concurrency 1).
// The anchor of every cell is the same units through a bare `createQueue` queue in the same run,
// and each cell asserts counts and results on every side before it times them, so a behavior
// difference fails the file instead of skewing a number.
//
// Each side reads the median of its kept rounds. The ratio is the mean of two identical runner
// sides over the queue side, and the spread is the larger identical side over the smaller. A
// cell's bar is R × max(S, R / Rmin), rounded up to two decimals, where R and Rmin are the largest
// and smallest ratio the cell read across the six runs that set it and S is the largest spread it
// read in them. The bar sits outside both the spread within a run and the range across runs, so
// a runner that adds per-unit cost beyond that range fails its cell. The setting runs were
// ordinary lanes, not a solo window, so each bar is a regression guard, not a speed claim.
//
// The delivered-slowdown cell adds a 100 µs busy wait to each runner handler call and asserts
// that its ratio reads over the bar of the plain load at concurrency 8. The spin moves that ratio
// by at least twice the bar's distance from the smallest ratio of that load, at the largest queue
// cost per unit the setting runs read, so the slowed side reads over the bar at any setting ratio.
import { createFlowRunner } from '@src/core'
import { createQueue } from '@orkestrel/queue'
import { createRecorder } from '@orkestrel/test'
import { expect, it } from 'vitest'

// An odd count of kept rounds, so each median is one sample.
const FLOW_ROUNDS = 7

const FLOW_INPUTS: readonly number[] = Object.freeze([...Array(200).keys()])

// The bar of the plain load at concurrency 8, which the delivered-slowdown cell mirrors.
const FLOW_MIRRORED_BAR = 4.77

// Each cell's `iterations` keeps one sample of either side several milliseconds long.
const FLOW_CELLS = Object.freeze([
	{
		title: 'keeps the plain load at concurrency 1 under its bar of a bare queue',
		units: 200,
		concurrency: 1,
		retries: 0,
		spin: 0,
		iterations: 8,
		bar: 4.88,
		slowed: false,
	},
	{
		title: 'keeps the plain load at concurrency 8 under its bar of a bare queue',
		units: 200,
		concurrency: 8,
		retries: 0,
		spin: 0,
		iterations: 8,
		bar: FLOW_MIRRORED_BAR,
		slowed: false,
	},
	{
		title: 'keeps the plain load at unbounded concurrency under its bar of a bare queue',
		units: 200,
		concurrency: Number.MAX_SAFE_INTEGER,
		retries: 0,
		spin: 0,
		iterations: 8,
		bar: 3.68,
		slowed: false,
	},
	{
		title: 'keeps the retry load at concurrency 1 under its bar of a bare queue',
		units: 200,
		concurrency: 1,
		retries: 1,
		spin: 0,
		iterations: 6,
		bar: 3.79,
		slowed: false,
	},
	{
		title: 'keeps the retry load at concurrency 8 under its bar of a bare queue',
		units: 200,
		concurrency: 8,
		retries: 1,
		spin: 0,
		iterations: 6,
		bar: 3.49,
		slowed: false,
	},
	{
		title: 'keeps the retry load at unbounded concurrency under its bar of a bare queue',
		units: 200,
		concurrency: Number.MAX_SAFE_INTEGER,
		retries: 1,
		spin: 0,
		iterations: 6,
		bar: 3.34,
		slowed: false,
	},
	{
		title: 'keeps a runner built, run, and destroyed over 0 units under its bar of a bare queue',
		units: 0,
		concurrency: 1,
		retries: 0,
		spin: 0,
		iterations: 400,
		bar: 2.82,
		slowed: false,
	},
	{
		title: 'keeps a runner built, run, and destroyed over 1 unit under its bar of a bare queue',
		units: 1,
		concurrency: 1,
		retries: 0,
		spin: 0,
		iterations: 200,
		bar: 2.88,
		slowed: false,
	},
	{
		title: 'keeps a runner built, run, and destroyed over 7 units under its bar of a bare queue',
		units: 7,
		concurrency: 1,
		retries: 0,
		spin: 0,
		iterations: 40,
		bar: 3.43,
		slowed: false,
	},
	{
		title: 'reads the plain load at concurrency 8 over its bar when each runner handler spins',
		units: 200,
		concurrency: 8,
		retries: 0,
		spin: 100,
		iterations: 8,
		bar: FLOW_MIRRORED_BAR,
		slowed: true,
	},
])

const FLOW_EXECUTORS = Object.freeze({
	runner: async (cell: (typeof FLOW_CELLS)[number]) => {
		const launches = createRecorder<[id: string]>()
		const completions = createRecorder<[id: string]>()
		const failures = createRecorder<[id: string, error: unknown]>()
		// The ids whose first attempt already failed; a unit keeps its id across attempts.
		const failed = new Set<string>()
		const runner = createFlowRunner<number, number>({
			concurrency: cell.concurrency,
			retries: cell.retries,
			handler: (controller) => {
				const until = performance.now() + cell.spin / 1000
				while (performance.now() < until) {
					// The delivered slowdown: a busy wait on the clock for `spin` microseconds.
				}
				if (cell.retries === 0 || failed.has(controller.id)) return controller.input
				failed.add(controller.id)
				throw new Error('first attempt')
			},
			on: { launch: launches.handler, complete: completions.handler, fail: failures.handler },
		})
		const results = await runner.execute(FLOW_INPUTS.slice(0, cell.units))
		await runner.destroy()
		return {
			results,
			launches: launches.count,
			completions: completions.count,
			failures: failures.count,
			failed: failed.size,
		}
	},
	queue: async (cell: (typeof FLOW_CELLS)[number]) => {
		const launches = createRecorder<[id: string]>()
		// The queue reads `start` one time per entry and `retry` before each later attempt.
		const retries = createRecorder<[id: string, attempt: number]>()
		const completions = createRecorder<[id: string, result: number]>()
		const failures = createRecorder<[id: string, error: unknown]>()
		const failed = new Set<string>()
		const queue = createQueue<number, number>({
			concurrency: cell.concurrency,
			retries: cell.retries,
			handler: (input, context) => {
				if (cell.retries === 0 || failed.has(context.id)) return input
				failed.add(context.id)
				throw new Error('first attempt')
			},
			on: {
				start: launches.handler,
				retry: retries.handler,
				success: completions.handler,
				failure: failures.handler,
			},
		})
		const results = await Promise.all(
			FLOW_INPUTS.slice(0, cell.units).map((input) => queue.enqueue(input)),
		)
		await queue.destroy()
		return {
			results,
			launches: launches.count + retries.count,
			completions: completions.count,
			failures: failures.count,
			failed: failed.size,
		}
	},
})

// Two identical runner sides read the spread; the queue side is the anchor.
const FLOW_SIDES = Object.freeze([
	{ name: 'runner-a', execute: FLOW_EXECUTORS.runner },
	{ name: 'runner-b', execute: FLOW_EXECUTORS.runner },
	{ name: 'queue', execute: FLOW_EXECUTORS.queue },
])

it.for(FLOW_CELLS)('$title', { timeout: 300_000 }, async (cell, { bench, annotate }) => {
	for (const side of FLOW_SIDES) {
		expect({ side: side.name, ...(await side.execute(cell)) }).toStrictEqual({
			side: side.name,
			results: FLOW_INPUTS.slice(0, cell.units),
			launches: cell.units * (cell.retries + 1),
			completions: cell.units,
			failures: 0,
			failed: cell.units * cell.retries,
		})
	}
	const samples = new Map<string, number[]>(FLOW_SIDES.map((side) => [side.name, []]))
	// Sides run interleaved, one sample each per round and in a rotated order, so host drift and
	// position reach every side alike; the first round warms the runner and is discarded.
	for (const round of Array(FLOW_ROUNDS + 1).keys()) {
		const shift = round % FLOW_SIDES.length
		for (const side of [...FLOW_SIDES.slice(shift), ...FLOW_SIDES.slice(0, shift)]) {
			const result = await bench(side.name, {}, () => side.execute(cell)).run({
				iterations: cell.iterations,
				time: 0,
				warmupIterations: 0,
				warmupTime: 0,
				throws: true,
			})
			if (round > 0) samples.get(side.name)?.push(result.latency.p50)
		}
	}
	const kept = [...samples.values()].map((list) => list.length)
	const [runnerA, runnerB, queue] = FLOW_SIDES.map(
		(side) =>
			(samples.get(side.name) ?? []).toSorted((left, right) => left - right)[
				Math.floor(FLOW_ROUNDS / 2)
			] ?? Number.NaN,
	)
	const [sideA, sideB, anchor] = [runnerA ?? Number.NaN, runnerB ?? Number.NaN, queue ?? Number.NaN]
	const ratio = (sideA + sideB) / 2 / anchor
	const spread = Math.max(sideA, sideB) / Math.min(sideA, sideB)
	await annotate(
		`flow ${JSON.stringify({ units: cell.units, concurrency: cell.concurrency, retries: cell.retries, spin: cell.spin, medians: { sideA, sideB, anchor }, ratio, spread, bar: cell.bar })}`,
		'reading',
	)
	expect(kept).toStrictEqual(FLOW_SIDES.map(() => FLOW_ROUNDS))
	expect({
		finite: Number.isFinite(ratio) && Number.isFinite(spread),
		over: ratio > cell.bar,
	}).toStrictEqual({ finite: true, over: cell.slowed })
})
