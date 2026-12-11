/**
 * Declares the narrowed `requestIdleCallback` and `cancelIdleCallback` pair feature-detected off
 * `globalThis`, with the host member names mirrored verbatim.
 *
 * @remarks
 * The members transliterate the `Window` methods of the same names that the
 * {@link https://w3c.github.io/requestidlecallback/ | W3C Cooperative Scheduling of Background Tasks}
 * specification defines: `requestIdleCallback` takes a callback and returns a numeric handle,
 * and `cancelIdleCallback` takes that handle. {@link IdlePacer} feature-detects the pair
 * through a guard (`isFunction`, never an `as`) and resolves to `undefined` when the API is
 * absent, so `yield` falls back to a macrotask.
 */
export interface IdleInterface {
	readonly requestIdleCallback: (callback: () => void) => number
	readonly cancelIdleCallback: (handle: number) => void
}

/**
 * Declares the narrowed `requestAnimationFrame` and `cancelAnimationFrame` pair feature-detected
 * off `globalThis`, with the host member names mirrored verbatim.
 *
 * @remarks
 * {@link FramePacer} feature-detects the pair through a guard (`isFunction`, never an `as`) and
 * resolves to `undefined` when the API is absent, so `yield` falls back to a macrotask.
 */
export interface FrameInterface {
	readonly requestAnimationFrame: (callback: () => void) => number
	readonly cancelAnimationFrame: (handle: number) => void
}
