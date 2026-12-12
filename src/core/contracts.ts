import type {
	PhaseDefinition,
	PhaseUpdate,
	TaskDefinition,
	TaskUpdate,
	WorkflowDefinition,
} from './types.js'
import type { ContractInterface } from '@orkestrel/contract'
import { createContract } from '@orkestrel/contract'
import {
	phaseDefinitionShape,
	phaseUpdateShape,
	silenceShape,
	taskDefinitionShape,
	taskUpdateShape,
	workflowDefinitionShape,
} from './shapers.js'

/**
 * Holds the compiled {@link WorkflowDefinition} contract a fresh build admits a definition through.
 *
 * @example
 * ```ts
 * workflowDefinitionContract.audit({ id: 'release', name: 'Release', phases: [], bails: true })
 * // [{ reason: 'extra', path: ['bails'] }]
 * ```
 */
export const workflowDefinitionContract: ContractInterface<WorkflowDefinition> =
	createContract(workflowDefinitionShape)

/**
 * Holds the compiled {@link PhaseDefinition} contract a workflow the `add` method admits a phase
 * through.
 *
 * @example
 * ```ts
 * phaseDefinitionContract.is({ id: 'build', name: 'Build', tasks: [] }) // true
 * ```
 */
export const phaseDefinitionContract: ContractInterface<PhaseDefinition> =
	createContract(phaseDefinitionShape)

/**
 * Holds the compiled {@link TaskDefinition} contract a phase the `add` method admits a task
 * through.
 *
 * @example
 * ```ts
 * taskDefinitionContract.is({ id: 'compile', name: 'Compile', timeout: 0 }) // false
 * ```
 */
export const taskDefinitionContract: ContractInterface<TaskDefinition> =
	createContract(taskDefinitionShape)

/**
 * Holds the compiled {@link TaskUpdate} contract a task the `update` method admits a patch through.
 *
 * @example
 * ```ts
 * taskUpdateContract.is({ name: 'Compile again' }) // true
 * ```
 */
export const taskUpdateContract: ContractInterface<TaskUpdate> = createContract(taskUpdateShape)

/**
 * Holds the compiled {@link PhaseUpdate} contract a phase the `update` method admits a patch
 * through.
 *
 * @example
 * ```ts
 * phaseUpdateContract.is({ concurrency: 0 }) // false
 * ```
 */
export const phaseUpdateContract: ContractInterface<PhaseUpdate> = createContract(phaseUpdateShape)

// === Entities

/**
 * Holds the compiled silence-window contract a task, a phase, and a workflow admit their
 * `silence` option through.
 *
 * @example
 * ```ts
 * silenceContract.is(30_000) // true
 * silenceContract.is(1.5) // false
 * ```
 */
export const silenceContract: ContractInterface<number> = createContract(silenceShape)
