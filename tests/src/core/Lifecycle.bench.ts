// Times the construction of a Lifecycle, which settles all 212 subjects of the four tables, against
// a declared bar, then reads the per-call cost of each lookup. Each answer is asserted before its
// cell is timed.
import { Lifecycle } from '@src/core'
import { expect, it } from 'vitest'

// Construction of every settled table stays under a bar the host can hold across a cold start.
// On 2026-12-11, 12 cold child processes settled the 212 subjects through one logical reasoner in
// 127.0 to 140.1 ms (median 132.5 ms) on 4 cores at load average 0.19, so the bar sits at about
// 3.5 times that maximum.
const LIFECYCLE_SETTLE_BAR_MS = 500

const LIFECYCLE = new Lifecycle()

const LOOKUPS = [
	{
		name: 'answers one transition by lookup',
		answer: { accepted: false, to: 'running', rule: 'taskLifecycle-7' },
		run: () => LIFECYCLE.transition({ from: 'running', event: 'start', retryable: false }),
	},
	{
		name: 'answers one derivation by lookup',
		answer: { status: 'failed', rule: 'statusDerivation-3' },
		run: () =>
			LIFECYCLE.derive({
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
		run: () => LIFECYCLE.admit({ tree: 'ready', valid: true, claim: 'lost', aborted: false }),
	},
	{
		name: 'answers one settlement by lookup',
		answer: { event: 'fail', origin: 'timeout', rule: 'attemptSettlement-3' },
		run: () =>
			LIFECYCLE.settle({ aborted: false, expired: true, rejected: false, retryable: false }),
	},
]

it('constructs a Lifecycle that settles every table under the declared bar', async ({
	bench,
	annotate,
}) => {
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
	expect(readings).toStrictEqual([
		{
			p50: expect.toSatisfy((value: number) => value < LIFECYCLE_SETTLE_BAR_MS),
			p99: expect.any(Number),
			samples: expect.any(Number),
		},
	])
})

it.for(LOOKUPS)('$name', async ({ name, answer, run }, { bench, annotate }) => {
	expect(run()).toStrictEqual(answer)
	const result = await bench(name, {}, run).run({ time: 500 })
	const readings = [result].flatMap((entry) =>
		entry.state === 'completed' ? [{ p50: entry.latency.p50, p99: entry.latency.p99 }] : [],
	)
	await annotate(`${name} ${JSON.stringify(readings)}`, 'reading')
	expect(readings).toHaveLength(1)
})
