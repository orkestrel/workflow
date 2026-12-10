import type { AbortInterface } from '@orkestrel/abort'
import type { ControllerInterface, ControllerOptions } from './types.js'
import { isAbortSignal } from '@orkestrel/abort'
import {
	isFunction,
	isNonEmptyString,
	isObject,
	optionalOption,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { buildWorkflowOptionError, parkSignal } from './helpers.js'

/**
 * Implements the per-unit handle a runner handler receives — wraps the unit's identity,
 * input, cancellation, and the run controls (`wait` / `spawn` / `abort`).
 *
 * @remarks
 * - **Built by the Runner per unit.** The runner constructs one `Controller` per
 *   unit it dispatches, handing it the unit's `id`, `input`, the unit's `Abort`
 *   handle, the queue attempt's `signal`, and a `spawn` callback that launches a
 *   sibling through the same queue.
 * - **Signal.** `signal` is the queue attempt's signal, which any-combines the
 *   unit's own abort, the runner-level abort (the runner aborts every unit), and
 *   the per-attempt timeout — so it fires on any of the three. `aborted` and
 *   `abort(reason)` delegate to the unit's `Abort` (the cancellation source of
 *   truth); because the attempt signal any-includes that abort, `abort()` fires
 *   `signal` too.
 * - **`wait` promise-parks (never a timer).** It resolves the instant the unit's
 *   `signal` fires (immediately if already aborted) through a one-shot listener — no
 *   `setTimeout`, no polling, no busy-yield — so a parked unit costs no CPU.
 * - **`spawn` is fire-and-track.** It delegates to the runner's launch-a-sibling
 *   callback, which routes the sibling through the queue; the runner's `execute`
 *   awaits the spawn closure, so the sibling runs whether or not its promise is
 *   awaited. (Inline-awaiting a spawn from a slot-holding handler on a bounded
 *   runner can deadlock — fan out instead; see {@link ControllerInterface.spawn}.)
 * - **Event-free by design.** The per-unit handle carries no Emitter; observe the
 *   {@link RunnerInterface.emitter} instead (`unit` / `spawn` / `settle` / `fail` carry the id).
 *
 * @example
 * ```ts
 * import { createAbort } from '@orkestrel/abort'
 * import { Controller } from '@orkestrel/workflow'
 *
 * const abort = createAbort()
 * const controller = new Controller<string, number>({
 * 	id: 'unit',
 * 	input: 'payload',
 * 	abort,
 * 	signal: abort.signal,
 * 	spawn: async (input) => input.length,
 * })
 * controller.id // 'unit'
 * controller.aborted // false
 * ```
 */
export class Controller<TInput, TResult> implements ControllerInterface<TInput, TResult> {
	readonly #id: string
	readonly #input: TInput
	// The queue attempt's signal — any-combines the unit abort, the runner abort, and the timeout.
	readonly #signal: AbortSignal
	// The unit's cancellation handle — the source of truth for `aborted` / `abort`.
	readonly #abort: AbortInterface
	// The runner's launch-a-sibling callback — routes a spawn through the queue.
	readonly #spawn: (input: TInput) => Promise<TResult>

	/**
	 * Builds the per-unit handle one runner handler receives.
	 *
	 * @param options - The unit's identity, input, cancellation, attempt signal, and spawn callback
	 * @throws {WorkflowError} `SCHEDULE` when the bag or one of its fields is invalid
	 */
	constructor(options: ControllerOptions<TInput, TResult>) {
		const resolved = resolveOptionFields(
			options,
			{
				id: requiredOption(isNonEmptyString),
				// `input` is the unit's open payload (any `TInput`, `undefined` included): the field only
				// admits the key, and the constructor carries the payload through from the bag unguarded.
				input: optionalOption((_value): _value is unknown => true),
				abort: requiredOption(isObject),
				signal: requiredOption(isAbortSignal),
				spawn: requiredOption(isFunction),
			},
			{
				door: 'new Controller',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new Controller', fault),
			},
		)
		this.#id = resolved.id
		this.#input = options.input
		this.#abort = options.abort
		this.#signal = resolved.signal
		this.#spawn = options.spawn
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

	wait(): Promise<void> {
		// Promise-park on the unit's signal — the shared `parkSignal` leaf (resolves immediately
		// if already aborted, else on the one-shot 'abort' event). No timer, no poll (the B1 fix).
		return parkSignal(this.#signal)
	}

	spawn(input: TInput): Promise<TResult> {
		return this.#spawn(input)
	}

	abort(reason?: unknown): void {
		this.#abort.abort(reason)
	}
}
