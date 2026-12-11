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
	phaseShape,
	phaseUpdateShape,
	taskDefinitionShape,
	taskUpdateShape,
	workflowShape,
} from './shapers.js'

/**
 * Holds the compiled {@link WorkflowDefinition} contract a fresh build admits a definition through.
 *
 * @example
 * ```ts
 * workflowContract.audit({ id: 'release', name: 'Release', phases: [], bails: true })
 * // [{ reason: 'extra', path: ['bails'] }]
 * ```
 */
export const workflowContract: ContractInterface<WorkflowDefinition> = createContract(workflowShape)

/**
 * Holds the compiled {@link PhaseDefinition} contract a workflow `add` admits a phase through.
 *
 * @example
 * ```ts
 * phaseContract.is({ id: 'build', name: 'Build', tasks: [] }) // true
 * ```
 */
export const phaseContract: ContractInterface<PhaseDefinition> = createContract(phaseShape)

/**
 * Holds the compiled {@link TaskDefinition} contract a phase `add` admits a task through.
 *
 * @example
 * ```ts
 * taskDefinitionContract.is({ id: 'compile', name: 'Compile', timeout: 0 }) // false
 * ```
 */
export const taskDefinitionContract: ContractInterface<TaskDefinition> =
	createContract(taskDefinitionShape)

/**
 * Holds the compiled {@link TaskUpdate} contract a task `update` admits a patch through.
 *
 * @example
 * ```ts
 * taskUpdateContract.is({ name: 'Compile again' }) // true
 * ```
 */
export const taskUpdateContract: ContractInterface<TaskUpdate> = createContract(taskUpdateShape)

/**
 * Holds the compiled {@link PhaseUpdate} contract a phase `update` admits a patch through.
 *
 * @example
 * ```ts
 * phaseUpdateContract.is({ concurrency: 0 }) // false
 * ```
 */
export const phaseUpdateContract: ContractInterface<PhaseUpdate> = createContract(phaseUpdateShape)
