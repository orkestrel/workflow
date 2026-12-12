import type {
	HostOperationFunction,
	HostOperationInterface,
	HostOperationOptions,
} from './types.js'
import { createAbort, isAbortSignal, linkSignal } from '@orkestrel/abort'
import { attempt, optionalOption, resolveOptionFields } from '@orkestrel/contract'
import { WorkflowError } from './errors.js'
import { buildWorkflowOptionError } from './helpers.js'

/**
 * Represents one owned host operation: it arms the operation, owns its abort, and settles its
 * promise exactly one time.
 *
 * @remarks
 * - **Refusal.** A malformed option bag or `signal` option rejects the promise with a `SCHEDULE`
 *   {@link WorkflowError} before anything is armed, so a caller meets one settlement path and never
 *   a synchronous throw. A signal that passes the guard but cannot be linked rejects the same way,
 *   with the link failure as the `cause` option.
 * - **Owned settlement.** A completion handle and a failure handle are linked to the optional
 *   caller signal before the `start` function runs, and the operation listens only on that owned
 *   composite, so a caller's listener methods are never called.
 * - **Race.** The first completion resolves, the first failure rejects with its exact value, and a
 *   caller abort rejects with the exact caller reason; every later settlement is ignored. An
 *   already-aborted signal arms nothing. A throwing `start` function rejects with the exact error.
 * - **Abort closure.** A failure or a caller abort calls the closure the `start` function
 *   returned, and so does a settlement that lands before the `start` function returns. A throw
 *   from the closure is swallowed and never replaces the settlement.
 *
 * @param options - The {@link HostOperationOptions} bag, whose refusal rejects the operation
 * promise instead of throwing
 *
 * @example
 * ```ts
 * const controller = new AbortController()
 * const operation = new HostOperation(
 * 	(complete) => {
 * 		const handle = setTimeout(complete, 10)
 * 		return () => clearTimeout(handle)
 * 	},
 * 	{ signal: controller.signal },
 * )
 * await operation.promise // resolves after 10 ms unless the controller aborts first
 * ```
 */
export class HostOperation implements HostOperationInterface {
	readonly #promise: Promise<void>
	#abort: (() => void) | undefined
	#failure: unknown

	constructor(start: HostOperationFunction, options?: HostOperationOptions) {
		const resolved = attempt(() =>
			resolveOptionFields(
				options,
				{ signal: optionalOption(isAbortSignal) },
				{
					door: 'new HostOperation',
					refuse: (fault) => buildWorkflowOptionError('SCHEDULE', 'new HostOperation', fault),
				},
			),
		)
		if (!resolved.success) {
			this.#promise = Promise.reject(resolved.error)
			return
		}
		const completion = createAbort()
		const failed = createAbort()
		const linked = attempt(() =>
			linkSignal(linkSignal(completion.signal, failed.signal), resolved.value.signal),
		)
		if (!linked.success) {
			this.#promise = Promise.reject(
				new WorkflowError('HostOperation could not link the caller signal', {
					code: 'SCHEDULE',
					cause: linked.error,
					context: { door: 'new HostOperation' },
				}),
			)
			return
		}
		const settled = linked.value
		if (settled.aborted) {
			this.#promise = Promise.reject(settled.reason)
			return
		}
		this.#promise = new Promise<void>((resolve, reject) => {
			settled.addEventListener(
				'abort',
				() => {
					if (completion.aborted) {
						resolve()
						return
					}
					const reason = failed.aborted ? this.#failure : settled.reason
					this.#release()
					reject(reason)
				},
				{ once: true },
			)
			// Writing the failure before firing its handle lets the one-time listener read it.
			const armed = attempt(() =>
				start(
					() => completion.abort(),
					(error) => {
						this.#failure = error
						failed.abort()
					},
				),
			)
			if (armed.success) {
				this.#abort = armed.value
			} else {
				this.#failure = armed.error
				failed.abort()
			}
			if (settled.aborted) this.#release()
		})
	}

	get promise(): Promise<void> {
		return this.#promise
	}

	// Calls the armed abort closure; a throw from it never replaces the settlement.
	#release(): void {
		const release = this.#abort
		attempt(() => release?.())
	}
}
