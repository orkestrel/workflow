// Traces: src/core/WorkflowRunner.ts:1181-1312

interface RunnerLeaseAbortState {
	phase: 'waiting' | 'warming' | 'acquiring' | 'acquired' | 'checked' | 'invoking' | 'settled'
	signalAborted: boolean
	leaseHeld: boolean
	handlerActive: boolean
	invokedWhileAborted: boolean
	settledCount: number
}

const state: RunnerLeaseAbortState = {
	phase: 'waiting',
	signalAborted: false,
	leaseHeld: false,
	handlerActive: false,
	invokedWhileAborted: false,
	settledCount: 0,
}

export function abortSignal(): void {
	if (state.phase === 'settled' || state.phase === 'checked' || state.signalAborted) return
	state.signalAborted = true
}

export function waitComplete(): void {
	if (state.phase !== 'waiting') return
	if (state.signalAborted) {
		state.phase = 'settled'
		state.settledCount = state.settledCount + 1
		return
	}
	state.phase = 'warming'
}

export function warmComplete(): void {
	if (state.phase !== 'warming') return
	if (state.signalAborted) {
		state.phase = 'settled'
		state.settledCount = state.settledCount + 1
		return
	}
	state.phase = 'acquiring'
}

export function acquireResolve(): void {
	if (state.phase !== 'acquiring') return
	state.phase = 'acquired'
	state.leaseHeld = true
}

export function acquireReject(): void {
	if (state.phase !== 'acquiring') return
	state.phase = 'settled'
	state.settledCount = state.settledCount + 1
}

export function checkPostAcquireAbort(): void {
	if (state.phase !== 'acquired') return
	if (state.signalAborted) {
		state.leaseHeld = false
		state.phase = 'settled'
		state.settledCount = state.settledCount + 1
		return
	}
	state.phase = 'checked'
}

export function invokeHandler(): void {
	if (state.phase !== 'checked') return
	if (state.signalAborted) {
		state.invokedWhileAborted = true
	}
	state.phase = 'invoking'
	state.handlerActive = true
}

export function raceAbort(): void {
	if (state.phase !== 'invoking' || !state.signalAborted) return
	state.phase = 'settled'
	state.settledCount = state.settledCount + 1
}

export function handlerSettle(): void {
	if (!state.handlerActive) return
	state.handlerActive = false
	state.leaseHeld = false
	if (state.phase === 'invoking') {
		state.phase = 'settled'
		state.settledCount = state.settledCount + 1
	}
}

export function noHandlerInvokeWhenAborted(): boolean {
	return !state.invokedWhileAborted
}

export function noLeakedLeaseWhenIdle(): boolean {
	return state.phase !== 'settled' || state.handlerActive || !state.leaseHeld
}

export function attemptSettlesAtMostOnce(): boolean {
	return state.settledCount <= 1
}
