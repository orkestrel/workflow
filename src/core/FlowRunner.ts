import type {
	FlowEntryOptions,
	FlowHandler,
	FlowRunnerEventMap,
	FlowRunnerInterface,
	FlowRunnerOptions,
} from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import type { Failure, Result, Success } from '@orkestrel/contract'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { QueueContext, QueueInterface } from '@orkestrel/queue'
import { createAbort } from '@orkestrel/abort'
import {
	attempt,
	failure,
	isError,
	isFunction,
	isNumber,
	isObject,
	optionalOption,
	pickDefined,
	requiredOption,
	resolveOptionFields,
	success,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { createQueue, isQueueError } from '@orkestrel/queue'
import { WorkflowError } from './errors.js'
import { FlowController } from './FlowController.js'
import { buildWorkflowOptionError, generateAttempts, wrapQueueError } from './helpers.js'

/**
 * Represents a one-shot runner over one flow: the declared inputs and the siblings they spawn run
 * through one bounded `@orkestrel/queue` queue, with results ordered declared units first.
 *
 * @remarks
 * - **Queue.** Every unit, declared or spawned, is one queue entry, so concurrency, order, retries,
 *   the per-attempt timeout, and the `pause`, `resume`, and `stop` methods are the queue's. The
 *   queue entry `id` field is the unit id, and the runner builds one {@link FlowController} per
 *   attempt over the queue attempt's signal, counting the `attempt` field from 1.
 * - **Closure.** The `execute` method awaits every launched unit, so a sibling spawned
 *   mid-handler runs and its result follows the declared results in spawn order.
 * - **Fail-fast.** The first unit failure is recorded and aborts every unit; later failures are
 *   ignored and the `execute` call rejects with the first one. The `abort` method rejects a
 *   running `execute` call with the given reason.
 * - **Stop.** The `stop` method lets in-flight units settle; a pending unit the queue rejects is
 *   never recorded as a failure, and the `execute` call resolves with the results that completed.
 * - **Errors.** A handler's thrown value and a unit's abort reason arrive unchanged. A queue error
 *   arrives wrapped in a `SCHEDULE` {@link WorkflowError} whose `cause` property is the queue
 *   error: an option the queue refuses at construction, an entry it refuses, a stopped pending
 *   entry, or a timeout.
 * - **Observation.** Each event is emitted after its transition, and the emitter routes a listener
 *   throw to the `error` option, so an observer cannot unbalance the count or skip fail-fast.
 * - **Subclass.** The constructor reads no `this.constructor` property and calls no public
 *   method, and the runner calls none of its own public members, so a subclass override never
 *   runs in its place.
 *
 * @param options - The {@link FlowRunnerOptions} bag
 * @throws Thrown when an option is missing, malformed, or unknown, or the queue refuses one, as a
 * `SCHEDULE` {@link WorkflowError} whose `cause` property is the queue error when the queue
 * refused it
 *
 * @example
 * ```ts
 * const runner = new FlowRunner<number, number>({
 * 	concurrency: 4,
 * 	handler: (controller) => {
 * 		if (controller.input < 10) void controller.spawn(controller.input + 100)
 * 		return controller.input
 * 	},
 * })
 * await runner.execute([1, 2]) // [1, 2, 101, 102]
 * ```
 */
export class FlowRunner<TInput, TResult> implements FlowRunnerInterface<TInput, TResult> {
	readonly #handler: FlowHandler<TInput, TResult>
	readonly #entries: ((input: TInput) => FlowEntryOptions) | undefined
	readonly #emitter: Emitter<FlowRunnerEventMap<TResult>>
	readonly #queue: QueueInterface<TInput, TResult>
	// Each launched and unsettled unit's own abort handle, by unit id.
	readonly #aborts = new Map<string, AbortInterface>()
	// Each launched and unsettled unit's attempt iterator, by unit id.
	readonly #attempts = new Map<string, Generator<number, never, undefined>>()
	// The launched and unsettled units the queue dispatched at least one attempt of.
	readonly #dispatched = new Set<string>()
	// The launched and unsettled units whose entry options resolved before the queue call.
	readonly #queued = new Set<string>()
	// Each error a handler raised, mapped to the value it threw, so a queue cannot replace it.
	readonly #thrown = new WeakMap<Error, unknown>()
	// The launch order of every unit, declared first and then spawned, read whole by the `#collect` method.
	readonly #order: string[] = []
	readonly #values = new Map<string, Success<TResult>>()
	readonly #drain = Promise.withResolvers<void>()
	#phase: 'idle' | 'running' | 'drained' = 'idle'
	#failure: Failure<unknown> | undefined
	#stopping: Promise<void> | undefined
	#aborting: Promise<void> | undefined
	#destroying: Promise<void> | undefined

	constructor(options: FlowRunnerOptions<TInput, TResult>) {
		const resolved = resolveOptionFields(
			options,
			{
				// A callback has no checkable signature beyond callability; the queue checks the numbers.
				on: optionalOption((value): value is EmitterHooks<FlowRunnerEventMap<TResult>> =>
					isObject(value),
				),
				error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
				handler: requiredOption((value): value is FlowHandler<TInput, TResult> =>
					isFunction(value),
				),
				concurrency: optionalOption(isNumber),
				retries: optionalOption(isNumber),
				timeout: optionalOption(isNumber),
				entries: optionalOption((value): value is (input: TInput) => FlowEntryOptions =>
					isFunction(value),
				),
			},
			{
				door: 'new FlowRunner',
				refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new FlowRunner', fault),
			},
		)
		this.#handler = resolved.handler
		this.#entries = resolved.entries
		this.#emitter = new Emitter<FlowRunnerEventMap<TResult>>(
			pickDefined({ on: resolved.on, error: resolved.error }),
		)
		const queue = attempt(() =>
			createQueue<TInput, TResult>({
				handler: (input, context) => this.#dispatch(input, context),
				...pickDefined({
					concurrency: resolved.concurrency,
					retries: resolved.retries,
					timeout: resolved.timeout,
				}),
			}),
		)
		if (!queue.success) throw isQueueError(queue.error) ? wrapQueueError(queue.error) : queue.error
		this.#queue = queue.value
	}

	get emitter(): EmitterInterface<FlowRunnerEventMap<TResult>> {
		return this.#emitter
	}

	get count(): number {
		return this.#aborts.size
	}

	get stopped(): boolean {
		return this.#ended()
	}

	get paused(): boolean {
		return this.#queue.paused
	}

	async execute(inputs: readonly TInput[]): Promise<readonly TResult[]> {
		if (this.#phase !== 'idle') {
			throw new WorkflowError('Runner has already executed', {
				code: 'TRANSITION',
				context: { phase: this.#phase },
			})
		}
		if (this.#ended()) {
			throw new WorkflowError('Runner is stopped', {
				code: 'TRANSITION',
				context: { stopped: true },
			})
		}
		this.#phase = 'running'
		for (const input of inputs) {
			if (!this.#accepts()) break
			void this.#launch(input, undefined, false)
		}
		// Launching first orders a spawn from a `start` listener after every declared unit.
		this.#emitter.emit('start')
		if (this.#aborts.size === 0) this.#drain.resolve()
		await this.#drain.promise
		this.#phase = 'drained'
		const cleanup = await this.#cleanup()
		if (this.#failure !== undefined) throw this.#failure.error
		if (cleanup !== undefined) throw cleanup.error
		const results = this.#collect()
		this.#emitter.emit('finish', results)
		const final = await this.#cleanup()
		if (final !== undefined) throw final.error
		return results
	}

	spawn(input: TInput): Promise<TResult> | undefined {
		if (!this.#accepts()) return undefined
		return this.#launch(input, undefined, true)
	}

	abort(reason?: unknown): Promise<void> {
		return this.#abort(reason)
	}

	pause(): void {
		if (this.#ended() || this.#queue.paused) return
		this.#queue.pause()
	}

	resume(): void {
		if (this.#ended() || !this.#queue.paused) return
		this.#queue.resume()
	}

	stop(): Promise<void> {
		if (this.#destroying !== undefined) return this.#destroying
		if (this.#aborting !== undefined) return this.#aborting
		if (this.#stopping !== undefined) return this.#stopping
		const barrier = Promise.withResolvers<void>()
		this.#stopping = barrier.promise
		void barrier.promise.catch(() => undefined)
		void this.#settleBarrier(barrier, this.#queue.stop(), false)
		return barrier.promise
	}

	destroy(): Promise<void> {
		if (this.#destroying !== undefined) return this.#destroying
		const barrier = Promise.withResolvers<void>()
		this.#destroying = barrier.promise
		void barrier.promise.catch(() => undefined)
		void this.#abort(undefined)
		void this.#settleBarrier(barrier, this.#queue.destroy(), true)
		return barrier.promise
	}

	// Emits `abort` last, so a listener observes the run already ended and every unit aborted.
	#abort(reason: unknown): Promise<void> {
		if (this.#aborting !== undefined) return this.#aborting
		const barrier = Promise.withResolvers<void>()
		this.#aborting = barrier.promise
		void barrier.promise.catch(() => undefined)
		if (this.#phase === 'running' && this.#failure === undefined) {
			this.#failure = failure(reason === undefined ? new Error('runner aborted') : reason)
		}
		for (const abort of this.#aborts.values()) abort.abort(reason)
		void this.#settleBarrier(barrier, this.#queue.abort(reason), false)
		this.#emitter.emit('abort', reason)
		return barrier.promise
	}

	// Registers the unit before the `spawn` event and the queue call, so the count gate holds it.
	#launch(input: TInput, parent: string | undefined, announce: boolean): Promise<TResult> {
		const abort = createAbort()
		const id = abort.id
		this.#aborts.set(id, abort)
		this.#attempts.set(id, generateAttempts())
		this.#order.push(id)
		if (announce) this.#emitter.emit('spawn', id, parent)
		const queued = attempt(() => {
			const entry = this.#entries?.(input)
			const options = pickDefined({ retries: entry?.retries, timeout: entry?.timeout })
			// Marking before the call classifies a stop the resolver requested as never-dispatched work.
			this.#queued.add(id)
			return this.#queue.enqueue(input, { id, signal: abort.signal, ...options })
		})
		const promise = (queued.success ? queued.value : Promise.reject<TResult>(queued.error)).catch(
			(error: unknown) => this.#translate(error, abort),
		)
		void promise.then(
			(value) => this.#settle(id, success(value)),
			(error: unknown) => this.#settle(id, failure(error)),
		)
		return promise
	}

	// Records each value the handler throws, so the queue cannot replace it.
	#dispatch(input: TInput, context: QueueContext): Promise<TResult> {
		const abort = this.#aborts.get(context.id)
		const attempts = this.#attempts.get(context.id)
		if (abort === undefined || attempts === undefined) {
			return Promise.reject(
				new WorkflowError('Unit is not launched', {
					code: 'INVARIANT',
					context: { unit: context.id },
				}),
			)
		}
		const controller = new FlowController<TInput, TResult>(input, {
			id: context.id,
			abort,
			signal: context.signal,
			spawn: (sibling) => this.#spawn(sibling, context.id),
			attempt: attempts.next().value,
		})
		this.#dispatched.add(context.id)
		this.#emitter.emit('launch', context.id)
		const called = attempt(() => this.#handler(controller))
		const outcome = called.success
			? Promise.resolve(called.value)
			: Promise.reject<TResult>(called.error)
		return outcome.catch((error: unknown) => this.#record(error))
	}

	// Routes a handler-spawned sibling through `#launch`, refusing it outside an accepting run.
	#spawn(input: TInput, parent: string): Promise<TResult> {
		if (!this.#accepts()) {
			throw new WorkflowError('Spawn is unavailable outside an active run', {
				code: 'TRANSITION',
				context: { parent },
			})
		}
		return this.#launch(input, parent, true)
	}

	// Carries a value that is not an `Error` instance, because the queue replaces such a value.
	#record(error: unknown): never {
		if (isError(error)) {
			this.#thrown.set(error, error)
			throw error
		}
		const carrier = new Error('Handler threw a value that is not an Error')
		this.#thrown.set(carrier, error)
		throw carrier
	}

	// Restores a handler's thrown value first, so a queue error the handler threw stays unwrapped.
	#translate(error: unknown, abort: AbortInterface): never {
		if (isError(error) && this.#thrown.has(error)) throw this.#thrown.get(error)
		if (!isQueueError(error)) throw error
		if (abort.aborted) throw abort.signal.reason
		throw wrapQueueError(error)
	}

	// Boxes a success by id, so an `undefined` result keeps its slot in the `#collect` order.
	#settle(id: string, outcome: Result<TResult, unknown>): void {
		if (outcome.success) {
			this.#values.set(id, outcome)
			this.#emitter.emit('complete', id)
		} else if (this.#stopping !== undefined && this.#queued.has(id) && !this.#dispatched.has(id)) {
			// A never-dispatched unit's stop refusal settles the count gate and nothing else.
		} else if (this.#failure === undefined) {
			this.#failure = outcome
			this.#emitter.emit('fail', id, outcome.error)
			void this.#abort(outcome.error)
		}
		this.#aborts.delete(id)
		this.#attempts.delete(id)
		this.#dispatched.delete(id)
		this.#queued.delete(id)
		if (this.#aborts.size === 0) this.#drain.resolve()
	}

	#collect(): readonly TResult[] {
		return this.#order.flatMap((id) => {
			const box = this.#values.get(id)
			return box === undefined ? [] : [box.value]
		})
	}

	#accepts(): boolean {
		return this.#phase === 'running' && !this.#ended()
	}

	#ended(): boolean {
		return (
			this.#stopping !== undefined || this.#aborting !== undefined || this.#destroying !== undefined
		)
	}

	async #cleanup(): Promise<Failure<unknown> | undefined> {
		const barrier = this.#destroying ?? this.#aborting ?? this.#stopping
		if (barrier === undefined) return undefined
		return barrier.then(
			() => undefined,
			(error: unknown) => failure(error),
		)
	}

	// Awaits the drain, so a barrier settles only after every launched unit has settled.
	async #settleBarrier(
		barrier: PromiseWithResolvers<void>,
		cleanup: Promise<void>,
		teardown: boolean,
	): Promise<void> {
		const cleanupFailure = await cleanup.then(
			() => undefined,
			(error: unknown) => failure(error),
		)
		if (this.#aborts.size > 0) await this.#drain.promise
		if (teardown) this.#emitter.destroy()
		if (cleanupFailure === undefined) barrier.resolve()
		else barrier.reject(cleanupFailure.error)
	}
}
