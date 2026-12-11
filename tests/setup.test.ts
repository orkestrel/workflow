import { createSubstitutedReason } from './setup.js'
import {
	createAtom,
	createLogicalDefinition,
	createLogicalReasoner,
	createReason,
	createRule,
} from '@orkestrel/reason'
import { describe, expect, it } from 'vitest'

describe('createSubstitutedReason', () => {
	const lamp = createLogicalDefinition('lamp', 'Lamp', [
		createRule(
			'lampAuthored',
			[createAtom('switch', 'equals', 'on')],
			createAtom('light', 'equals', 'bright'),
		),
	])
	const substitute = createLogicalDefinition('lamp', 'Lamp substitute', [
		createRule(
			'lampSubstitute',
			[createAtom('switch', 'equals', 'on')],
			createAtom('light', 'equals', 'dim'),
		),
	])
	const bell = createLogicalDefinition('bell', 'Bell', [
		createRule(
			'bellAuthored',
			[createAtom('switch', 'equals', 'on')],
			createAtom('sound', 'equals', 'ring'),
		),
	])

	it('answers the definition with the matching id from the substitute', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reason({ switch: 'on' }, lamp)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'lampSubstitute', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('answers the same definition from its authored rules on an engine without the substitute', () => {
		const reason = createReason({ reasoners: [createLogicalReasoner()], bail: false })
		expect(reason.reason({ switch: 'on' }, lamp)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'lampAuthored', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('answers a definition with another id from its authored rules', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reason({ switch: 'on' }, bell)).toEqual(
			expect.objectContaining({
				success: true,
				reasoning: 'logical',
				rules: [expect.objectContaining({ id: 'bellAuthored', state: 'met' })],
			}),
		)
		reason.destroy()
	})

	it('registers one logical reasoner under the `substituted` id', () => {
		const reason = createSubstitutedReason('lamp', substitute)
		expect(reason.reasoners().map((reasoner) => [reasoner.id, reasoner.reasoning])).toStrictEqual([
			['substituted', 'logical'],
		])
		reason.destroy()
	})
})
