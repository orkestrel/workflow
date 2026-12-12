import {
	arrayShape,
	booleanShape,
	integerShape,
	objectShape,
	optionalShape,
	stringShape,
} from '@orkestrel/contract'
import { MAX_TIMEOUT_MS } from '@orkestrel/timeout'

/**
 * Describes a {@link import('./types.js').TaskDefinition}: its identity, an optional `behavior`
 * registry key, and the optional `retries` and `timeout` settings.
 *
 * @remarks
 * The `retries` setting is a non-negative safe integer and the `timeout` setting an integer from
 * the `1` value through the `MAX_TIMEOUT_MS` constant of the `@orkestrel/timeout` package.
 * Undeclared keys refuse.
 *
 * @example
 * ```ts
 * createContract(taskDefinitionShape).is({ id: 'compile', name: 'Compile', timeout: 5000 }) // true
 * ```
 */
export const taskDefinitionShape = objectShape({
	id: stringShape({ min: 1, description: 'The task id, unique within its phase.' }),
	name: stringShape({ min: 1, description: 'The task name a person reads.' }),
	description: optionalShape(stringShape({ description: 'The optional task prose.' })),
	behavior: optionalShape(
		stringShape({
			min: 1,
			description: 'The registry key of the behavior to run; omit it for a task that runs nothing.',
		}),
	),
	retries: optionalShape(
		integerShape({
			min: 0,
			max: Number.MAX_SAFE_INTEGER,
			description: 'The extra attempts after the first on failure; omit it for none.',
		}),
	),
	timeout: optionalShape(
		integerShape({
			min: 1,
			max: MAX_TIMEOUT_MS,
			description: 'The deadline of one attempt in milliseconds; omit it for no deadline.',
		}),
	),
})

/**
 * Describes a {@link import('./types.js').PhaseDefinition}: its identity, its ordered tasks, an
 * optional `concurrency` throttle, and an optional `bail` policy.
 *
 * @remarks
 * The `concurrency` throttle is a positive safe integer. Undeclared keys refuse.
 *
 * @example
 * ```ts
 * createContract(phaseDefinitionShape).is({ id: 'build', name: 'Build', tasks: [], concurrency: 0 }) // false
 * ```
 */
export const phaseDefinitionShape = objectShape({
	id: stringShape({ min: 1, description: 'The phase id, unique within its workflow.' }),
	name: stringShape({ min: 1, description: 'The phase name a person reads.' }),
	description: optionalShape(stringShape({ description: 'The optional phase prose.' })),
	tasks: arrayShape(taskDefinitionShape, { description: 'The tasks, which run concurrently.' }),
	concurrency: optionalShape(
		integerShape({
			min: 1,
			max: Number.MAX_SAFE_INTEGER,
			description: 'The most tasks in flight at once; omit it for no bound.',
		}),
	),
	bail: optionalShape(
		booleanShape({ description: 'The phase failure policy; omit it to use the workflow policy.' }),
	),
})

/**
 * Describes a {@link import('./types.js').WorkflowDefinition}: its identity, its ordered phases, and
 * an optional `bail` policy.
 *
 * @remarks
 * The root a person or a model authors. Undeclared keys refuse at every level.
 *
 * @example
 * ```ts
 * createContract(workflowDefinitionShape).is({ id: 'release', name: 'Release', phases: [] }) // true
 * ```
 */
export const workflowDefinitionShape = objectShape({
	id: stringShape({ min: 1, description: 'The workflow id.' }),
	name: stringShape({ min: 1, description: 'The workflow name a person reads.' }),
	description: optionalShape(stringShape({ description: 'The optional workflow prose.' })),
	phases: arrayShape(phaseDefinitionShape, { description: 'The phases, which run in order.' }),
	bail: optionalShape(
		booleanShape({
			description: 'The failure policy: true stops on the first failure; false completes anyway.',
		}),
	),
})

/**
 * Describes a {@link import('./types.js').TaskUpdate}: an optional `name` and `description` fields
 * for a pending task.
 *
 * @remarks
 * Each field carries the constraint of its {@link taskDefinitionShape} counterpart.
 *
 * @example
 * ```ts
 * createContract(taskUpdateShape).is({ name: '' }) // false
 * ```
 */
export const taskUpdateShape = objectShape({
	name: optionalShape(stringShape({ min: 1, description: 'The task name a person reads.' })),
	description: optionalShape(stringShape({ description: 'The task prose.' })),
})

/**
 * Describes a {@link import('./types.js').PhaseUpdate}: an optional `name`, `description`,
 * `concurrency`, and `bail` fields for a pending phase.
 *
 * @remarks
 * Each field carries the constraint of its {@link phaseDefinitionShape} counterpart.
 *
 * @example
 * ```ts
 * createContract(phaseUpdateShape).is({ concurrency: 4, bail: true }) // true
 * ```
 */
export const phaseUpdateShape = objectShape({
	name: optionalShape(stringShape({ min: 1, description: 'The phase name a person reads.' })),
	description: optionalShape(stringShape({ description: 'The phase prose.' })),
	concurrency: optionalShape(
		integerShape({
			min: 1,
			max: Number.MAX_SAFE_INTEGER,
			description: 'The most tasks in flight at once.',
		}),
	),
	bail: optionalShape(booleanShape({ description: 'The phase failure policy.' })),
})

// === Entities

/**
 * Describes a silence window: an integer count of milliseconds from the `1` value through the
 * `MAX_TIMEOUT_MS` constant of the `@orkestrel/timeout` package.
 *
 * @remarks
 * The bound a task, a phase, and a workflow admit for the window the runner arms between two
 * reports or pulses.
 *
 * @example
 * ```ts
 * createContract(silenceShape).is(30_000) // true
 * createContract(silenceShape).is(0) // false
 * ```
 */
export const silenceShape = integerShape({
	min: 1,
	max: MAX_TIMEOUT_MS,
	description: 'The silence window in milliseconds between two reports or pulses.',
})
