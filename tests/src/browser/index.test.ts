import * as entry from '@src/browser'
import { describe, expect, it } from 'vitest'

describe('src browser entry', () => {
	it('exports exactly the browser pacer faces, their factories, the priority map, and the host pair reader', () => {
		expect(Object.keys(entry).toSorted()).toStrictEqual([
			'BrowserPacer',
			'FramePacer',
			'IdlePacer',
			'POST_TASK_PRIORITY',
			'createBrowserPacer',
			'createFramePacer',
			'createIdlePacer',
			'readHostPair',
		])
	})
})
