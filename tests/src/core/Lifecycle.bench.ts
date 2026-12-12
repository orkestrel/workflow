// Times the warm construction of a `Lifecycle` class instance, which settles every subject of the
// four tables, against a declared bar, then reads the per-call cost of each lookup. Each answer is
// asserted before its cell is timed.
import {
	ADMISSION_SUBJECTS,
	Lifecycle,
	PRESENCE_SUBJECTS,
	SETTLEMENT_SUBJECTS,
	TRANSITION_SUBJECTS,
} from '@src/core'
import { expect, it } from 'vitest'

// A regression in warm construction fails the cell: the bar is 1.5 times the largest p50 that two
// interleaved builds of the identical constructor read in a solo window, and it sits above the warm
// p99 of the real constructor.
const LIFECYCLE_WARM_BAR_MS = 25

const LIFECYCLE_SETTLED_COUNT =
	TRANSITION_SUBJECTS.length +
	PRESENCE_SUBJECTS.length +
	ADMISSION_SUBJECTS.length +
	SETTLEMENT_SUBJECTS.length

const matchesWarmBar = (value: number): boolean => value < LIFECYCLE_WARM_BAR_MS

const lifecycle = new Lifecycle()

const LIFECYCLE_LOOKUPS = [
	{
		name: 'answers one transition by lookup',
		answer: { accepted: false, to: 'running', rule: 'taskLifecycle-7' },
		execute: () => lifecycle.transition({ from: 'running', event: 'start', retryable: false }),
	},
	{
		name: 'answers one derivation by lookup',
		answer: { status: 'failed', rule: 'statusDerivation-3' },
		execute: () =>
			lifecycle.derive({
				level: 'phase',
				started: true,
				open: false,
				failed: true,
				stopped: false,
				completed: false,
			}),
	},
	{
		name: 'answers one admission by lookup',
		answer: { admitted: false, stopped: false, code: 'CLAIM', rule: 'runAdmission-7' },
		execute: () => lifecycle.admit({ tree: 'ready', valid: true, claim: 'lost', aborted: false }),
	},
	{
		name: 'answers one settlement by lookup',
		answer: { event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' },
		execute: () =>
			lifecycle.settle({ aborted: false, expired: true, rejected: false, retryable: false }),
	},
]

const LIFECYCLE_CATALOG = {
	name: 'answers every catalog subject of the four tables by lookup',
	execute: (): readonly string[] => [
		...TRANSITION_SUBJECTS.map((subject) => lifecycle.transition(subject).rule),
		...PRESENCE_SUBJECTS.map((subject) => lifecycle.derive(subject).rule),
		...ADMISSION_SUBJECTS.map((subject) => lifecycle.admit(subject).rule),
		...SETTLEMENT_SUBJECTS.map((subject) => lifecycle.settle(subject).rule),
	],
}

it('accepts a value under the warm bar and rejects the bar plus 1', () => {
	expect(matchesWarmBar(LIFECYCLE_WARM_BAR_MS - 1)).toBe(true)
	expect(matchesWarmBar(LIFECYCLE_WARM_BAR_MS + 1)).toBe(false)
})

it('constructs a `Lifecycle` instance whose warm p50 stays under the declared bar', async ({
	bench,
	annotate,
}) => {
	expect(LIFECYCLE_SETTLED_COUNT).toBe(212)
	expect(new Lifecycle().definitions).toHaveLength(4)
	const result = await bench('constructs a Lifecycle', {}, () => new Lifecycle()).run({
		time: 2000,
	})
	const readings = [result].flatMap((entry) =>
		entry.state === 'completed'
			? [{ p50: entry.latency.p50, p99: entry.latency.p99, samples: entry.latency.samplesCount }]
			: [],
	)
	await annotate(`construction ${JSON.stringify(readings)}`, 'reading')
	expect(readings).toHaveLength(1)
	expect(readings.every((reading) => matchesWarmBar(reading.p50))).toBe(true)
})

it('answers every catalog subject of the four tables by lookup', async ({ bench, annotate }) => {
	const rules = LIFECYCLE_CATALOG.execute()
	expect(rules).toHaveLength(LIFECYCLE_SETTLED_COUNT)
	expect(
		['taskLifecycle-', 'statusDerivation-', 'runAdmission-', 'attemptSettlement-'].map(
			(prefix) => rules.filter((rule) => rule.startsWith(prefix)).length,
		),
	).toStrictEqual([
		TRANSITION_SUBJECTS.length,
		PRESENCE_SUBJECTS.length,
		ADMISSION_SUBJECTS.length,
		SETTLEMENT_SUBJECTS.length,
	])
	const result = await bench(LIFECYCLE_CATALOG.name, {}, LIFECYCLE_CATALOG.execute).run({
		time: 500,
	})
	const readings = [result].flatMap((entry) =>
		entry.state === 'completed' ? [{ p50: entry.latency.p50, p99: entry.latency.p99 }] : [],
	)
	await annotate(`${LIFECYCLE_CATALOG.name} ${JSON.stringify(readings)}`, 'reading')
	expect(readings).toHaveLength(1)
})

it.for(LIFECYCLE_LOOKUPS)('$name', async ({ name, answer, execute }, { bench, annotate }) => {
	expect(execute()).toStrictEqual(answer)
	const result = await bench(name, {}, execute).run({ time: 500 })
	const readings = [result].flatMap((entry) =>
		entry.state === 'completed' ? [{ p50: entry.latency.p50, p99: entry.latency.p99 }] : [],
	)
	await annotate(`${name} ${JSON.stringify(readings)}`, 'reading')
	expect(readings).toHaveLength(1)
})
