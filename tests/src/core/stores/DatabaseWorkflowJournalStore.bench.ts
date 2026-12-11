// Times journal `save` and `load` calls at a base and a doubled entry count on the JSON and SQLite
// drivers, beside raw `add` calls on the same driver and a planted quadratic control that reloads
// the run after every save. The bar is that the store adds no growth beyond its driver: store
// growth stays within driver growth times the spread of two identical store sides, and the control
// exceeds it. Run it as a `--solo` lane ticket, so no other lane shares the host while it times.
// The absolute growth bar holds on SQLite alone: the JSON driver rewrites its whole document on
// each write, so its own growth sits past that bar (plan § Exclusions), and the JSON reading is a
// stated limit rather than an assertion.
import type { WorkflowEntry } from '@src/core'
import {
	buildEntryId,
	buildEntryQuery,
	DatabaseWorkflowJournalStore,
	WORKFLOW_TABLES,
} from '@src/core'
import { createDatabase } from '@orkestrel/database'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { PERSISTENT_DRIVERS } from '../../../setupServer.js'

const ABSOLUTE_GROWTH_BAR = 2.5
// Large enough that the planted quadratic control reads past the bar on both drivers.
const BASE_COUNT = 200
// An odd count of kept rounds, so each median is one sample.
const BENCH_ROUNDS = 7
const scratch = createScratch({ prefix: 'wf-journal-bench-' })
afterAll(() => scratch.destroy())

const BENCH_ENTRIES: readonly WorkflowEntry[] = [...Array(BASE_COUNT * 2).keys()].map(
	(sequence) => ({
		id: buildEntryId('release', sequence),
		run: 'release',
		sequence,
		event: 'pause',
		owner: 'writer-a',
		timestamp: sequence,
		path: [],
	}),
)

const BENCH_SIDES = [
	{ name: 'identical-a', count: BASE_COUNT, raw: false, reloaded: false },
	{ name: 'identical-b', count: BASE_COUNT, raw: false, reloaded: false },
	{ name: 'doubled', count: BASE_COUNT * 2, raw: false, reloaded: false },
	{ name: 'driver-base', count: BASE_COUNT, raw: true, reloaded: false },
	{ name: 'driver-doubled', count: BASE_COUNT * 2, raw: true, reloaded: false },
	{ name: 'control-base', count: BASE_COUNT, raw: false, reloaded: true },
	{ name: 'control-doubled', count: BASE_COUNT * 2, raw: false, reloaded: true },
]

const BENCH_DRIVERS = PERSISTENT_DRIVERS.map((driver) => ({
	...driver,
	absolute: driver.name === 'sqlite',
}))

const matchesGrowthBar = (growth: number, driverGrowth: number, spread: number): boolean =>
	growth <= driverGrowth * spread

it('accepts a store growth 0.1 under the bar and rejects one 0.1 over the bar', () => {
	expect(matchesGrowthBar(2.5 - 0.1, 2, 1.25)).toBe(true)
	expect(matchesGrowthBar(2.5 + 0.1, 2, 1.25)).toBe(false)
})

it.for(BENCH_DRIVERS)(
	'grows journal save and load cost no more than the $name driver grows when entries double, while the planted quadratic control exceeds the bar',
	async ({ name, open, absolute }, { bench, annotate }) => {
		const samples = new Map<string, number[]>(BENCH_SIDES.map((side) => [side.name, []]))
		// Sides run interleaved, one sample each per round and in a rotated order, so host drift and
		// position reach every side alike; the first round warms the driver and is discarded.
		for (const round of Array(BENCH_ROUNDS + 1).keys()) {
			const shift = round % BENCH_SIDES.length
			for (const side of [...BENCH_SIDES.slice(shift), ...BENCH_SIDES.slice(0, shift)]) {
				const result = await bench(`${name} ${side.name}`, {}, async () => {
					const database = createDatabase({
						driver: open(join(scratch.path, `${name}-${side.name}-${round}`)),
						tables: WORKFLOW_TABLES,
					})
					const table = database.table('entries')
					const journal = new DatabaseWorkflowJournalStore(table)
					for (const entry of BENCH_ENTRIES.slice(0, side.count)) {
						await (side.raw
							? table.add({ id: entry.id, run: entry.run, sequence: entry.sequence, entry })
							: journal.save(entry))
						await (side.reloaded ? journal.load('release') : undefined)
					}
					const loaded = await (side.raw
						? table.records(buildEntryQuery('release'))
						: journal.load('release'))
					await database.close()
					expect(loaded).toHaveLength(side.count)
				}).run({ iterations: 1, time: 0, warmupIterations: 0, warmupTime: 0 })
				if (round > 0 && result.state === 'completed') {
					samples.get(side.name)?.push(result.latency.mean)
				}
			}
		}
		const kept = [...samples.values()].map((list) => list.length)
		const readings = new Map(
			[...samples].map(([side, list]) => [
				side,
				list.toSorted((left, right) => left - right)[Math.floor((BENCH_ROUNDS - 1) / 2)] ??
					Number.NaN,
			]),
		)
		const [
			identicalA,
			identicalB,
			doubled,
			driverBase,
			driverDoubled,
			controlBase,
			controlDoubled,
		] = BENCH_SIDES.map((side) => readings.get(side.name) ?? Number.NaN)
		const [baseA, baseB] = [identicalA ?? Number.NaN, identicalB ?? Number.NaN]
		const spread = Math.max(baseA, baseB) / Math.min(baseA, baseB)
		const growth = (doubled ?? Number.NaN) / ((baseA + baseB) / 2)
		const driverGrowth = (driverDoubled ?? Number.NaN) / (driverBase ?? Number.NaN)
		const control = (controlDoubled ?? Number.NaN) / (controlBase ?? Number.NaN)
		await annotate(
			`journal ${name} ${JSON.stringify({ medians: Object.fromEntries(readings), kept, spread, growth, driverGrowth, control })}`,
			'reading',
		)
		expect(kept).toStrictEqual(BENCH_SIDES.map(() => BENCH_ROUNDS))
		expect({
			growthUnderBar: matchesGrowthBar(growth, driverGrowth, spread),
			controlOverBar: !matchesGrowthBar(control, driverGrowth, spread),
			absoluteUnderBar: !absolute || growth <= ABSOLUTE_GROWTH_BAR,
		}).toStrictEqual({ growthUnderBar: true, controlOverBar: true, absoluteUnderBar: true })
	},
)
