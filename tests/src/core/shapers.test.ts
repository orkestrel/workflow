import {
	phaseDefinitionShape,
	phaseUpdateShape,
	silenceShape,
	taskDefinitionShape,
	taskUpdateShape,
	workflowDefinitionShape,
} from '@src/core'
import { compileSchema } from '@orkestrel/contract'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'
import { describe, expect, it } from 'vitest'

describe('taskDefinitionShape', () => {
	it('bounds the `timeout` field from 1 through the `MAX_TIMEOUT_MS` constant and the `retries` field to a non-negative safe integer, and declares a string `description` field', () => {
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
		expect(schema.properties?.description).toMatchObject({ type: 'string' })
	})
})

describe('phaseDefinitionShape', () => {
	it('declares the tasks list, a positive safe integer `concurrency` field, a boolean `bail` field, and a string `description` field', () => {
		const schema = compileSchema(phaseDefinitionShape)
		expect(schema.required).toStrictEqual(['id', 'name', 'tasks'])
		expect(schema.properties?.tasks?.items).toStrictEqual(compileSchema(taskDefinitionShape))
		expect(schema.properties?.concurrency).toMatchObject({
			type: 'integer',
			minimum: 1,
			maximum: Number.MAX_SAFE_INTEGER,
		})
		expect(schema.properties?.bail).toMatchObject({ type: 'boolean' })
		expect(schema.properties?.description).toMatchObject({ type: 'string' })
	})
})

describe('workflowDefinitionShape', () => {
	it('declares the phases list, a boolean `bail` field, and a string `description` field and refuses undeclared keys', () => {
		const schema = compileSchema(workflowDefinitionShape)
		expect(schema.required).toStrictEqual(['id', 'name', 'phases'])
		expect(schema.additionalProperties).toBe(false)
		expect(schema.properties?.phases?.items).toStrictEqual(compileSchema(phaseDefinitionShape))
		expect(schema.properties?.bail).toMatchObject({ type: 'boolean' })
		expect(schema.properties?.description).toMatchObject({ type: 'string' })
	})
})

describe('taskUpdateShape', () => {
	it('declares only the optional `name` and `description` fields, the description a string', () => {
		const schema = compileSchema(taskUpdateShape)
		expect(Object.keys(schema.properties ?? {})).toStrictEqual(['name', 'description'])
		expect(schema.required ?? []).toStrictEqual([])
		expect(schema.properties?.description).toMatchObject({ type: 'string' })
	})
})

describe('phaseUpdateShape', () => {
	it('declares only the optional `name`, `description`, `concurrency`, and `bail` fields, the description a string', () => {
		const schema = compileSchema(phaseUpdateShape)
		expect(Object.keys(schema.properties ?? {})).toStrictEqual([
			'name',
			'description',
			'concurrency',
			'bail',
		])
		expect(schema.required ?? []).toStrictEqual([])
		expect(schema.properties?.description).toMatchObject({ type: 'string' })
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
