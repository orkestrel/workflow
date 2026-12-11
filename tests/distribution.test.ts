import {
	// These exports remain available to proofs emitted by earlier scaffold releases.
	buildDistributionCases,
	checkDistributionBrowser,
	createDistributionSuite,
} from './setupDistribution.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const DISTRIBUTION_SUITE = createDistributionSuite()

describe('installed package consumer', () => {
	const cases = buildDistributionCases(DISTRIBUTION_SUITE).map((row) => [row.label, row] as const)

	beforeAll(() => DISTRIBUTION_SUITE.start())

	afterAll(() => DISTRIBUTION_SUITE.destroy())

	it.for(cases)('proves the package %s', async ([, row], context) => {
		const observation = await row.observe(context)
		expect(observation.actual).toStrictEqual(observation.expected)
	})
	it('publishes what it declares to a real browser [requires a browser]', async (context) => {
		expect(await checkDistributionBrowser(DISTRIBUTION_SUITE.read(context), context)).toStrictEqual(
			[],
		)
	})
})
