/**
 * Declares one host scheduling pair: a request function that arms a callback and returns a
 * numeric handle, and a clear function that withdraws the request that handle names.
 *
 * @remarks
 * The `readHostPair` function resolves the pair from two named `globalThis` members, so the
 * caller can arm a callback and withdraw it without reading the host member names again.
 */
export interface HostPairInterface {
	/**
	 * Arms the callback with the host and returns the handle of the request.
	 *
	 * @param callback - The function the host calls later
	 * @returns The numeric handle that names the request
	 */
	request(callback: () => void): number

	/**
	 * Withdraws the request that the handle names.
	 *
	 * @param handle - The handle the `request` method returned
	 */
	clear(handle: number): void
}
