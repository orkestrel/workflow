// Times journal `save` and `load` on the JSON driver at 1 and 2 times a base entry count, against a
// growth bar, beside a planted quadratic control that reloads the run after every save. The bar
// must exceed the linear growth of 2 times the spread two identical sides read, and the control
// must exceed the bar.
import type { WorkflowEntry } from '@src/core'
import { buildEntryId, DatabaseWorkflowJournalStore, WORKFLOW_TABLES } from '@src/core'
import { createDatabase } from '@orkestrel/database'
import { createJSONDriver } from '@orkestrel/database/server'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'

const GROWTH_BAR = 2.5
// The smallest count at which the planted quadratic control reads past the bar.
const BASE_COUNT = 200
// An odd count of kept rounds, so each median is one sample.
const ROUNDS = 7
const scratch = createScratch({ prefix: 'wf-journal-bench-' })
afterAll(() => scratch.destroy())

const ENTRIES: readonly WorkflowEntry[] = Array.from({ length: BASE_COUNT * 2 }, (_, sequence) => ({
	id: buildEntryId('release', sequence),
	run: 'release',
	sequence,
	event: 'pause',
	owner: 'writer-a',
	timestamp: sequence,
	path: [],
}))

const SIDES = [
	{ name: 'identical-a', count: BASE_COUNT, reload: false },
	{ name: 'identical-b', count: BASE_COUNT, reload: false },
	{ name: 'double', count: BASE_COUNT * 2, reload: false },
	{ name: 'control-base', count: BASE_COUNT, reload: true },
	{ name: 'control-double', count: BASE_COUNT * 2, reload: true },
]

it('grows journal save and load cost at most the bar when entries double, while the planted quadratic control exceeds it', async ({
	bench,
	annotate,
}) => {
	const samples = new Map<string, number[]>(SIDES.map((side) => [side.name, []]))
	// Sides run interleaved, one sample each per round, so host drift reaches every side alike; the
	// first round warms the driver and the file system and is discarded.
	for (let round = 0; round <= ROUNDS; round += 1) {
		for (const side of SIDES) {
			const result = await bench(side.name, {}, async () => {
				const database = createDatabase({
					driver: createJSONDriver(join(scratch.path, `${side.name}-${round}.json`)),
					tables: WORKFLOW_TABLES,
				})
				const journal = new DatabaseWorkflowJournalStore(database.table('entries'))
				for (const entry of ENTRIES.slice(0, side.count)) {
					await journal.save(entry)
					await (side.reload ? journal.load('release') : undefined)
				}
				const loaded = await journal.load('release')
				await database.close()
				expect(loaded).toHaveLength(side.count)
			}).run({ iterations: 1, time: 0, warmupIterations: 0, warmupTime: 0 })
			samples
				.get(side.name)
				?.push(round > 0 && result.state === 'completed' ? result.latency.mean : Number.NaN)
		}
	}
	const readings = new Map(
		[...samples].map(([name, list]) => [
			name,
			list.filter((sample) => !Number.isNaN(sample)).toSorted((left, right) => left - right)[
				Math.floor((ROUNDS - 1) / 2)
			] ?? Number.NaN,
		]),
	)
	const [identicalA, identicalB, double, controlBase, controlDouble] = SIDES.map(
		(side) => readings.get(side.name) ?? Number.NaN,
	)
	const spread =
		Math.max(identicalA ?? Number.NaN, identicalB ?? Number.NaN) /
		Math.min(identicalA ?? Number.NaN, identicalB ?? Number.NaN)
	const growth =
		(double ?? Number.NaN) / (((identicalA ?? Number.NaN) + (identicalB ?? Number.NaN)) / 2)
	const control = (controlDouble ?? Number.NaN) / (controlBase ?? Number.NaN)
	await annotate(
		`journal ${JSON.stringify({ medians: Object.fromEntries(readings), spread, growth, control })}`,
		'reading',
	)
	expect({
		linearUnderBar: 2 * spread <= GROWTH_BAR,
		growthUnderBar: growth <= GROWTH_BAR,
		controlOverBar: control > GROWTH_BAR,
	}).toEqual({ linearUnderBar: true, growthUnderBar: true, controlOverBar: true })
})
