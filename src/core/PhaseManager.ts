import type { PhaseInterface, PhaseManagerInterface, PhaseUpdate } from './types.js'
import type { Result } from '@orkestrel/contract'
import type { WorkflowError } from './errors.js'
import { Collection } from './Collection.js'
import { phaseUpdateContract } from './contracts.js'

/**
 * Represents the lean child manager of one workflow's live phases: the phase accessors over one
 * positional {@link Collection} admitting patches through `phaseUpdateContract`.
 *
 * @remarks
 * `append` is the build-time wiring path and throws a `MUTATION` {@link WorkflowError} on a
 * repeated id; `add`, `remove`, `move`, and `update` return a `MUTATION` failure and change
 * nothing. The owning workflow gates on the pending suffix first. The manager emits no event.
 *
 * @example
 * ```ts
 * const phases = new PhaseManager()
 * phases.append(phase)
 * phases.phase(phase.id) === phase // true
 * phases.count // 1
 * ```
 */
export class PhaseManager implements PhaseManagerInterface {
	readonly #phases = new Collection<PhaseInterface, PhaseUpdate>(phaseUpdateContract)

	get count(): number {
		return this.#phases.count
	}

	append(phase: PhaseInterface): void {
		this.#phases.append(phase)
	}

	add(phase: PhaseInterface, index?: number): Result<PhaseInterface, WorkflowError> {
		return this.#phases.add(phase, index)
	}

	remove(id: string): Result<PhaseInterface, WorkflowError> {
		return this.#phases.remove(id)
	}

	move(id: string, index: number): Result<PhaseInterface, WorkflowError> {
		return this.#phases.move(id, index)
	}

	update(id: string, patch: PhaseUpdate): Result<PhaseInterface, WorkflowError> {
		return this.#phases.update(id, patch)
	}

	phase(id: string): PhaseInterface | undefined {
		return this.#phases.entry(id)
	}

	phases(): readonly PhaseInterface[] {
		return this.#phases.entries()
	}
}
