import {
	phaseShape,
	phaseUpdateShape,
	silenceShape,
	taskDefinitionShape,
	taskUpdateShape,
	workflowShape,
} from '@src/core'
import { compileSchema } from '@orkestrel/contract'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'

describe('taskDefinitionShape', () => {
	it('bounds `timeout` from 1 through the `MAX_TIMEOUT_MS` constant and `retries` to a non-negative safe integer', () => {
		const schema = compileSchema(taskDefinitionShape)
		expect(schema.required).toStrictEqual(['id', 'name'])
		expect(schema.additionalProperties).toBe(false)
		expect(schema.properties?.timeout).toMatchObject({
			type: 'integer',
			minimum: 1,
			maximum: MAX_TIMEOUT_MS,
		})
		expect(schema.properties?.retries).toMatchObject({
			type: 'integer',
			minimum: 0,
			maximum: Number.MAX_SAFE_INTEGER,
		})
		expect(schema.properties?.behavior).toMatchObject({ type: 'string', minLength: 1 })
	})
})

describe('phaseShape', () => {
	it('declares the tasks list, a positive safe integer `concurrency`, and a boolean `bail`', () => {
		const schema = compileSchema(phaseShape)
		expect(schema.required).toStrictEqual(['id', 'name', 'tasks'])
		expect(schema.properties?.tasks?.items).toStrictEqual(compileSchema(taskDefinitionShape))
		expect(schema.properties?.concurrency).toMatchObject({
			minimum: 1,
			maximum: Number.MAX_SAFE_INTEGER,
		})
		expect(schema.properties?.bail).toMatchObject({ type: 'boolean' })
	})
})

describe('workflowShape', () => {
	it('declares the phases list and a boolean `bail` and refuses undeclared keys', () => {
		const schema = compileSchema(workflowShape)
		expect(schema.required).toStrictEqual(['id', 'name', 'phases'])
		expect(schema.additionalProperties).toBe(false)
		expect(schema.properties?.phases?.items).toStrictEqual(compileSchema(phaseShape))
		expect(schema.properties?.bail).toMatchObject({ type: 'boolean' })
	})
})

describe('taskUpdateShape', () => {
	it('declares only the optional `name` and `description` fields', () => {
		const schema = compileSchema(taskUpdateShape)
		expect(Object.keys(schema.properties ?? {})).toStrictEqual(['name', 'description'])
		expect(schema.required ?? []).toStrictEqual([])
	})
})

describe('phaseUpdateShape', () => {
	it('declares only the optional `name`, `description`, `concurrency`, and `bail` fields', () => {
		const schema = compileSchema(phaseUpdateShape)
		expect(Object.keys(schema.properties ?? {})).toStrictEqual([
			'name',
			'description',
			'concurrency',
			'bail',
		])
		expect(schema.required ?? []).toStrictEqual([])
	})
})

// === Entities

describe('silenceShape', () => {
	it('bounds the window to an integer from 1 through the `MAX_TIMEOUT_MS` constant', () => {
		expect(compileSchema(silenceShape)).toMatchObject({
			type: 'integer',
			minimum: 1,
			maximum: MAX_TIMEOUT_MS,
		})
	})
})
