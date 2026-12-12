import { cpSync } from 'node:fs'
import { join } from 'node:path'
import {
	// These exports remain available to proofs emitted by earlier scaffold releases.
	buildDistributionCases,
	checkDistributionBrowser,
	createDistributionSuite,
	readDistributionOutput,
	runDistributionNode,
	writeDistributionFile,
} from './setupDistribution.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const RECOGNITION = `import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const require = createRequire(import.meta.url)
const copies = [
	await import('@orkestrel/workflow'),
	require('@orkestrel/workflow'),
	await import(pathToFileURL(process.argv[2]).href),
]
assert.equal(new Set(copies.map((entry) => entry.WorkflowError)).size, copies.length)
for (const owner of copies) {
	const error = new owner.WorkflowError('failure', { code: 'MUTATION' })
	class Derived extends owner.WorkflowError {
		name = 'Derived'
	}
	const child = new Derived('failure', { code: 'MUTATION' })
	const lookalike = Object.assign(new Error('failure'), { code: 'MUTATION' })
	const plain = {}
	Object.defineProperty(plain, Symbol.for('@orkestrel/workflow.WorkflowError'), { value: plain })
	for (const reader of copies) {
		assert.equal(reader.isWorkflowError(error), true)
		assert.equal(reader.isWorkflowError(child), true)
		assert.equal(reader.isWorkflowError(lookalike), false)
		assert.equal(reader.isWorkflowError(new Proxy(error, {})), false)
		assert.equal(reader.isWorkflowError(plain), false)
	}
}
`

const ATTEMPTS = `import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const faces = [
	['import', await import('@orkestrel/workflow')],
	['require', require('@orkestrel/workflow')],
]
assert.notEqual(faces[0][1].FlowRunner, faces[1][1].FlowRunner)
const readings = []
for (const [format, entry] of faces) {
	class AuditedRunner extends entry.FlowRunner {
		constructor(attempts, outcomes) {
			super({
				retries: 2,
				on: { complete: () => outcomes.push('complete'), fail: () => outcomes.push('fail') },
				handler: (controller) => {
					attempts.push(controller.attempt)
					if (controller.attempt < 3) throw new Error('attempt fails')
					return 'delivered'
				},
			})
		}
	}
	const attempts = []
	const outcomes = []
	const runner = new AuditedRunner(attempts, outcomes)
	const results = await runner.execute(['report']).catch((error) => error.message)
	const subclass = runner instanceof AuditedRunner && runner instanceof entry.FlowRunner
	readings.push([format, subclass, attempts.join(','), outcomes.join(','), JSON.stringify(results)])
}
process.stdout.write(readings.map((reading) => reading.join(' ')).join('\\n'))
`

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

	it('recognizes branded workflow errors across distinct installed copies [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const copy = join(stage.consumer, 'node_modules', '@orkestrel', 'workflow-copy')
		cpSync(stage.installed, copy, { recursive: true })
		const driver = join(stage.consumer, 'workflow-errors.mjs')
		writeDistributionFile(driver, RECOGNITION)
		const result = runDistributionNode(
			[driver, join(copy, 'dist/src/core/index.js')],
			stage.consumer,
		)
		expect(readDistributionOutput(result)).toBe('')
		expect(result.status).toBe(0)
	})

	it('reports every attempt a `FlowRunner` subclass retries through both entries [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const driver = join(stage.consumer, 'workflow-attempts.mjs')
		writeDistributionFile(driver, ATTEMPTS)
		const result = runDistributionNode([driver], stage.consumer)
		expect(readDistributionOutput(result)).toBe(
			[
				'import true 1,2,3 complete ["delivered"]',
				'require true 1,2,3 complete ["delivered"]',
			].join('\n'),
		)
		expect(result.status).toBe(0)
	})
})
