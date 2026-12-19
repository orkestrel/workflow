// Traces: src/core/WorkflowPersistence.ts:123-216

interface PersistenceChainFaultState {
	chainState: 'idle' | 'writing' | 'verifying' | 'caching' | 'done'
	faulted: boolean
	sequence: number
	retries: number
	snapshotCached: boolean
	writeAfterFault: boolean
	cachedAfterFault: boolean
}

const state: PersistenceChainFaultState = {
	chainState: 'idle',
	faulted: false,
	sequence: -1,
	retries: 0,
	snapshotCached: false,
	writeAfterFault: false,
	cachedAfterFault: false,
}

export function beginWrite(): void {
	if (state.chainState !== 'idle' || state.sequence >= 2) return
	if (state.faulted) return
	state.chainState = 'writing'
	state.retries = 0
}

export function saveOk(): void {
	if (state.chainState !== 'writing') return
	if (state.faulted) {
		state.writeAfterFault = true
	}
	state.sequence = state.sequence + 1
	state.chainState = 'idle'
}

export function saveClaimFail(): void {
	if (state.chainState !== 'writing') return
	state.faulted = true
	state.chainState = 'idle'
}

export function saveUncertainFail(): void {
	if (state.chainState !== 'writing') return
	state.chainState = 'verifying'
}

export function verifyOutcome(outcome: 'ownRow' | 'foreignRow' | 'retry' | 'fail'): void {
	if (state.chainState !== 'verifying') return
	if (outcome === 'ownRow') {
		if (state.faulted) {
			state.writeAfterFault = true
		}
		state.sequence = state.sequence + 1
		state.chainState = 'idle'
		return
	}
	if (outcome === 'retry' && state.retries < 1) {
		state.retries = state.retries + 1
		state.chainState = 'writing'
		return
	}
	state.faulted = true
	state.chainState = 'idle'
}

export function beginFinalize(): void {
	if (state.chainState !== 'idle') return
	if (state.faulted || state.sequence < 0) {
		state.chainState = 'done'
		return
	}
	state.chainState = 'caching'
}

export function cacheSet(outcome: 'ok' | 'fail'): void {
	if (state.chainState !== 'caching') return
	if (state.faulted) {
		state.cachedAfterFault = true
	}
	if (outcome === 'ok') {
		state.snapshotCached = true
	} else {
		state.faulted = true
	}
	state.chainState = 'done'
}

export function noWriteStoredAfterFault(): boolean {
	return !state.writeAfterFault
}

export function noSnapshotCachedAfterFault(): boolean {
	return !state.cachedAfterFault
}

export function snapshotRequiresStoredSequence(): boolean {
	return !state.snapshotCached || state.sequence >= 0
}
