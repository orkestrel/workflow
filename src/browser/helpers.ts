import type { HostPairInterface } from './types.js'
import { isFunction } from '@orkestrel/contract'

/**
 * Reads two named `globalThis` members as one host scheduling pair.
 *
 * @param requestName - The name of the member that arms a callback and returns a numeric handle
 * @param clearName - The name of the member that withdraws the request a handle names
 * @returns The pair, or the `undefined` value when either member is absent or is not a function
 *
 * @example
 * ```ts
 * const pair = readHostPair('requestAnimationFrame', 'cancelAnimationFrame')
 * const handle = pair?.request(() => undefined)
 * ```
 */
export function readHostPair(
	requestName: string,
	clearName: string,
): HostPairInterface | undefined {
	const requestHost: unknown = Reflect.get(globalThis, requestName)
	const clearHost: unknown = Reflect.get(globalThis, clearName)
	if (!isFunction(requestHost) || !isFunction(clearHost)) return undefined
	return {
		request: (callback) => Number(Reflect.apply(requestHost, globalThis, [callback])),
		clear: (handle) => {
			Reflect.apply(clearHost, globalThis, [handle])
		},
	}
}
