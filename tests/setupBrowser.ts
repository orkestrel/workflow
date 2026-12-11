import { isFunction, isObject } from '@orkestrel/contract'

/**
 * Represents the host-global ledger of one test file, which changes a `globalThis` member in
 * exactly one of three ways: a delegating observer wraps it, the `remove` method removes it, or
 * the `stub` method replaces it with one scripted stub, and the `restore` method puts each
 * changed member back.
 *
 * @remarks
 * - **Restore.** The ledger reads `Object.getOwnPropertyDescriptor(globalThis, name)` before the
 *   first change to a name and restores that descriptor, or deletes the own property when none
 *   existed, so an accessor or an inherited member returns as it was.
 * - **Observer.** A wrapped function delegates to the real function through the `proceed`
 *   closure, so the observed call keeps its real host behavior. A wrapped member sits on an
 *   object that inherits from the real host object, so it stays a class-instance-like host
 *   rather than a plain record.
 *
 * @example
 * ```ts
 * const globals = new HostGlobals()
 * afterEach(() => globals.restore())
 * globals.wrap('requestAnimationFrame', (proceed, args) => proceed(args))
 * ```
 */
export class HostGlobals {
	readonly #saved = new Map<string, PropertyDescriptor | undefined>()

	/**
	 * Wraps a host function, or one function member of a host object, in a delegating observer.
	 *
	 * @param name - The `globalThis` member to wrap
	 * @param around - The observer, called with the `proceed` closure that runs the real function and the call arguments
	 * @param member - The function member of the host object to wrap; omit it to wrap the global function itself
	 * @throws {TypeError} When the host member is not a function or the host object is not an object
	 */
	wrap(
		name: string,
		around: (proceed: (args: readonly unknown[]) => unknown, args: readonly unknown[]) => unknown,
		member?: string,
	): void {
		const host: unknown = Reflect.get(globalThis, name)
		if (member === undefined) {
			if (!isFunction(host)) throw new TypeError(`The \`${name}\` global is not a function`)
			this.stub(name, (...args: readonly unknown[]) =>
				around((next) => Reflect.apply(host, globalThis, next), args),
			)
			return
		}
		if (!isObject(host)) throw new TypeError(`The \`${name}\` global is not an object`)
		const real: unknown = Reflect.get(host, member)
		if (!isFunction(real))
			throw new TypeError(`The \`${name}\` global has no \`${member}\` function`)
		const observer = Object.create(host)
		Object.defineProperty(observer, member, {
			value: (...args: readonly unknown[]) =>
				around((next) => Reflect.apply(real, host, next), args),
			enumerable: true,
			configurable: true,
			writable: true,
		})
		this.stub(name, observer)
	}

	/**
	 * Replaces a `globalThis` member with one scripted stub.
	 *
	 * @param name - The `globalThis` member to replace
	 * @param value - The stub the member holds until the `restore` method runs
	 */
	stub(name: string, value: unknown): void {
		if (!this.#saved.has(name)) {
			this.#saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
		}
		Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
	}

	/**
	 * Removes a `globalThis` member by replacing it with `undefined`.
	 *
	 * @param name - The `globalThis` member to remove until the `restore` method runs
	 */
	remove(name: string): void {
		this.stub(name, undefined)
	}

	/** Restores every changed member to the descriptor it held before its first change. */
	restore(): void {
		for (const [name, descriptor] of this.#saved) {
			if (descriptor === undefined) Reflect.deleteProperty(globalThis, name)
			else Object.defineProperty(globalThis, name, descriptor)
		}
		this.#saved.clear()
	}
}
