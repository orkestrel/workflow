import * as entry from '@src/server'
import { describe, expect, it } from 'vitest'

describe('src server entry', () => {
	it('exports exactly the Node pacer face and its factory', () => {
		expect(Object.keys(entry).toSorted()).toStrictEqual(['NodePacer', 'createNodePacer'])
	})
})
