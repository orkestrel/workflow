import type { TaskActivity, WorkflowSnapshot } from './types.js'
import { attempt, cloneJSONValue } from '@orkestrel/contract'
import { WorkflowError } from './errors.js'
import { scanSnapshotContext } from './helpers.js'
import { isTaskActivity, isTaskActivityInput, isWorkflowSnapshot } from './validators.js'

/**
 * Returns an owned, deeply frozen copy of a stored workflow snapshot after checking it.
 *
 * @remarks
 * The value is read one time through `cloneJSONValue`, and `isWorkflowSnapshot` judges the copy,
 * so the result shares no object with the input. A status the phases or tasks do not derive is
 * outside this check; a restore that holds a lifecycle checks it.
 *
 * @param input - The snapshot a store returned, unchecked
 * @returns The owned snapshot
 * @throws Thrown when the input is not plain JSON data, carrying the read failure as `cause`, or
 * when the copy is no coherent snapshot, naming the first malformed `phase` and `task` under
 * `context`, as a `RESTORE` {@link WorkflowError}
 *
 * @example
 * ```ts
 * const snapshot = cloneWorkflowSnapshot(JSON.parse(text))
 * ```
 */
export function cloneWorkflowSnapshot(input: unknown): WorkflowSnapshot {
	const owned = attempt(() => cloneJSONValue(input))
	if (!owned.success) {
		throw new WorkflowError('Workflow snapshot is not plain JSON data', {
			code: 'RESTORE',
			cause: owned.error,
		})
	}
	const snapshot = owned.value
	if (!isWorkflowSnapshot(snapshot)) {
		const context = scanSnapshotContext(snapshot)
		throw new WorkflowError('Workflow snapshot is malformed', {
			code: 'RESTORE',
			...(context === undefined ? {} : { context }),
		})
	}
	return snapshot
}

/**
 * Returns an owned, deeply frozen {@link TaskActivity} from a reported frame or a stored one.
 *
 * @remarks
 * With `updated`, the input is a reported {@link import('./types.js').TaskActivityInput}: it
 * carries no `updated` key, an omitted span list reads as empty, and `updated` stamps the frame.
 * Without `updated`, the input is a stored frame and keeps its own stamp. The value is read one
 * time through `cloneJSONValue`, so the result shares no object with the input.
 *
 * @param input - The frame to own, unchecked
 * @param updated - The time in milliseconds since the epoch that stamps a reported frame
 * @returns The owned activity
 * @throws Thrown when the input is not plain JSON data, carrying the read failure as `cause`, or
 * when the frame or the stamp is malformed, as a `MUTATION` {@link WorkflowError}
 *
 * @example
 * ```ts
 * cloneTaskActivity({ note: 'Compiling' }, 12)
 * // { note: 'Compiling', operations: [], constraints: [], updated: 12 }
 * ```
 */
export function cloneTaskActivity(input: unknown, updated?: number): TaskActivity {
	const owned = attempt(() => cloneJSONValue(input))
	if (!owned.success) {
		throw new WorkflowError('Task activity is not plain JSON data', {
			code: 'MUTATION',
			cause: owned.error,
		})
	}
	const frame = owned.value
	if (updated === undefined) {
		if (isTaskActivity(frame)) return frame
		throw new WorkflowError('Stored task activity is malformed', { code: 'MUTATION' })
	}
	if (!isTaskActivityInput(frame)) {
		throw new WorkflowError('Task activity report is malformed', { code: 'MUTATION' })
	}
	const activity = Object.freeze({
		...(frame.note === undefined ? {} : { note: frame.note }),
		...(frame.progress === undefined ? {} : { progress: frame.progress }),
		operations: frame.operations ?? Object.freeze([]),
		constraints: frame.constraints ?? Object.freeze([]),
		updated,
	})
	if (!isTaskActivity(activity)) {
		throw new WorkflowError('Task activity stamp is not a finite non-negative time', {
			code: 'MUTATION',
			context: { updated },
		})
	}
	return activity
}
