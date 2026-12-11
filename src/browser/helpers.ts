import type { HostPairInterface } from './types.js'
import { isFunction } from '@orkestrel/contract'

/**
 * Reads two named `globalThis` members as one host scheduling pair.
 *
 * @param request - The name of the member that arms a callback and returns a numeric handle
 * @param clear - The name of the member that withdraws the request a handle names
 * @returns The pair, or `undefined` when either member is absent or is not a function
 *
 * @example
 * ```ts
 * const pair = readHostPair('requestAnimationFrame', 'cancelAnimationFrame')
 * const handle = pair?.request(() => undefined)
 * ```
 */
export function readHostPair(request: string, clear: string): HostPairInterface | undefined {
	const requestHost: unknown = Reflect.get(globalThis, request)
	const clearHost: unknown = Reflect.get(globalThis, clear)
	if (!isFunction(requestHost) || !isFunction(clearHost)) return undefined
	return {
		request: (callback) => Number(Reflect.apply(requestHost, globalThis, [callback])),
		clear: (handle) => {
			Reflect.apply(clearHost, globalThis, [handle])
		},
	}
}
