import type { FlowControllerInterface, FlowControllerOptions } from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import { isAbortSignal } from '@orkestrel/abort'
import {
	isFunction,
	isNonEmptyString,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { buildWorkflowOptionError } from './helpers.js'
import { isAbortHandle, isAttempt } from './validators.js'

/**
 * Represents the handle one attempt of one flow unit receives: the unit's identity, input, abort,
 * and attempt number, and the control that spawns a sibling unit.
 *
 * @remarks
 * - **One per attempt.** A `FlowRunner` instance builds one `FlowController` instance for each
 *   attempt of each unit it dispatches; the `id` field stays the same across a unit's attempts
 *   and the `attempt` field counts from 1.
 * - **Signal.** The `signal` field is the queue attempt's signal, which fires on the unit's own
 *   abort, a runner abort, or the attempt's timeout. The `aborted` field and the `abort` method
 *   read and fire the unit's own abort handle, which the attempt signal includes, so the `abort`
 *   method also fires the `signal` field.
 * - **Spawn.** The `spawn` method hands the input to the runner, which routes the sibling through
 *   the same queue; the runner awaits the sibling whether or not the caller awaits the returned
 *   promise.
 * - **One read.** The constructor reads each bag field one time, so a getter cannot swap a value
 *   after its check.
 *
 * @param options - The {@link FlowControllerOptions} bag
 * @throws Thrown when a field is missing, malformed, or unknown, as a `SCHEDULE`
 * {@link WorkflowError}
 *
 * @example
 * ```ts
 * const abort = createAbort()
 * const controller = new FlowController<string, number>('report', {
 * 	id: 'unit-1',
 * 	abort,
 * 	signal: abort.signal,
 * 	spawn: async (input) => input.length,
 * 	attempt: 1,
 * })
 * controller.attempt // 1
 * controller.aborted // false
 * ```
 */
export class FlowController<TInput, TResult> implements FlowControllerInterface<TInput, TResult> {
	readonly #id: string
	readonly #input: TInput
	readonly #abort: AbortInterface
	readonly #signal: AbortSignal
	readonly #spawn: (input: TInput) => Promise<TResult>
	readonly #attempt: number

	constructor(input: TInput, options: FlowControllerOptions<TInput, TResult>) {
		const resolved = resolveOptionFields(
			options,
			{
				id: requiredOption(isNonEmptyString, { limit: 'a non-empty string' }),
				abort: requiredOption(isAbortHandle, { limit: 'an abort handle' }),
				signal: requiredOption(isAbortSignal, { limit: 'an AbortSignal' }),
				// A callback has no checkable signature beyond callability.
				spawn: requiredOption(
					(value): value is FlowControllerOptions<TInput, TResult>['spawn'] => isFunction(value),
					{ limit: 'a function' },
				),
				attempt: requiredOption(isAttempt, { limit: 'a safe integer of at least 1' }),
			},
			{
				door: 'new FlowController',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new FlowController', fault),
			},
		)
		this.#input = input
		this.#id = resolved.id
		this.#abort = resolved.abort
		this.#signal = resolved.signal
		this.#spawn = resolved.spawn
		this.#attempt = resolved.attempt
	}

	get id(): string {
		return this.#id
	}

	get input(): TInput {
		return this.#input
	}

	get signal(): AbortSignal {
		return this.#signal
	}

	get aborted(): boolean {
		return this.#abort.aborted
	}

	get attempt(): number {
		return this.#attempt
	}

	spawn(input: TInput): Promise<TResult> {
		return this.#spawn(input)
	}

	abort(reason?: unknown): void {
		this.#abort.abort(reason)
	}
}
