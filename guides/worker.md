# Worker

> A resource-backed job worker: a thin facade composing a `Queue` (`@orkestrel/queue`) with
> a `Pool` (`@orkestrel/pool`), where each job's handler runs against an automatically
> acquired pooled resource released when the job settles.

All concurrency, retries, per-attempt timeout, and lifecycle are the Queue's, and all
resource lifecycle (idle reuse, `max` backpressure, FIFO waiting) is the Pool's; the facade
adds only the resource pairing, and it reimplements neither primitive. At most one resource
exists per in-flight job by default, and idle resources are reused across jobs. Each job
acquires over the attempt's `context.signal`, so an abort or a timeout while waiting for a
resource rejects the acquire cleanly (no token to release). For what construction captures,
when each value is validated, and which validator a runtime `null` reaches, see
`## Contract`.

The worker is observable through its own `emitter` — see [Observing](#observing). For CPU
parallelism, `createNodeWorker` (`@orkestrel/worker/server`) specializes
`createWorker` over a pool of `node:worker_threads`, with `serveWorker` as the worker-side
entry, and `createWebWorker` (`@orkestrel/worker/browser`) specializes it over module Web Workers,
with `serveWebWorker`, optional zero-copy `transfer` buffers, `registerServiceWorker` for
offline Service Workers, and `serveServiceWorker` for their versioned cache; the structured-clone boundary is narrowed by `input` / `result` guards with
no `as`. Source: [`src/core`](../src/core) (the `Worker` facade),
[`src/browser`](../src/browser) (Web Workers and Service Worker registration), and
[`src/server`](../src/server) (the Node thread pool and worker-side entry). Surfaced through the
`@orkestrel/worker`, `@orkestrel/worker/browser`, and `@orkestrel/worker/server` exports.

## Surface

Create a worker over a resource lifecycle and a handler, then `enqueue` inputs and await
their results:

```ts
import { createWorker } from '@orkestrel/worker'

const worker = createWorker<Query, Connection, Rows>({
	pool: { create: () => connect(), destroy: (connection) => connection.close() },
	handler: (query, connection, { signal }) => connection.run(query, signal),
	concurrency: 4, // up to four jobs in flight; the pool defaults its `max` to match
	retries: 1,
})

const rows = await worker.enqueue(query)
await worker.destroy() // awaits queue cleanup, then pool cleanup, then emitter teardown
```

### Factories

The package publishes these factories. `createWorker` is the `@orkestrel/worker` export;
`createJSONQueueStore`, `createNodeWorker`, and `serveWorker` are the
`@orkestrel/worker/server` exports.

| Name                   | Kind     | Signature                                                                                                             | Summary                                                                                                                                                                                                                                               |
| ---------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createWorker`         | function | `<TInput, TResource, TResult>(options: WorkerOptions<TInput, TResource, TResult>) => QueueInterface<TInput, TResult>` | Creates a resource-backed job worker — a `Queue` (`@orkestrel/queue`) composed with a `Pool` (`@orkestrel/pool`), where each enqueued input runs through the handler against an automatically acquired pooled resource released when the job settles. |
| `createBrowserThread`  | function | `(script: WebWorkerScript, options?: BrowserThreadOptions) => Promise<WebThread>`                                     | Starts one browser module Web Worker and resolves it as a `WebThread`.                                                                                                                                                                                |
| `createWebWorker`      | function | `<TInput, TResult>(options: WebWorkerOptions<TInput, TResult>) => QueueInterface<TInput, TResult>`                    | Creates a queued, pooled worker backed by browser module Web Workers.                                                                                                                                                                                 |
| `serveWebWorker`       | function | `<TInput, TResult>(options: ServeWebWorkerOptions<TInput, TResult>) => void`                                          | Registers the browser worker-side run and abort protocol on a module Web Worker scope or port.                                                                                                                                                        |
| `serveServiceWorker`   | function | `(options: ServeServiceWorkerOptions) => void`                                                                        | Registers the offline cache lifecycle and fetch strategies on a Service Worker scope.                                                                                                                                                                 |
| `createJSONQueueStore` | function | `<TInput extends ContractShape>(path: string, input: TInput) => QueueStoreInterface<Infer<TInput>>`                   | Creates a persistent JSON-file `QueueStoreInterface` — the core `createDatabaseQueueStore` over a server `createJSONDriver`.                                                                                                                          |
| `createNodeWorker`     | function | `<TInput, TResult>(options: NodeWorkerOptions<TInput, TResult>) => QueueInterface<TInput, TResult>`                   | Creates a CPU-parallel worker over `node:worker_threads` — a thin specialization of the core `createWorker` whose pooled resource is a worker thread.                                                                                                 |
| `serveWorker`          | function | `<TInput, TResult>(options: ServeWorkerOptions<TInput, TResult>) => void`                                             | Registers a worker-thread handler — the worker-side half of `createNodeWorker`.                                                                                                                                                                       |

### Validators

The core guards `Job` and `BrowserJob` resolve their `context` option and filter inbound messages
through, published from `@orkestrel/worker`. Each is total: a throwing accessor or a revoked proxy
returns `false`. A dispatcher correlates a narrowed `Reply` by its own `id`.

```ts
import { isJobContext, isReply } from '@orkestrel/worker'

const context = { id: 'job-1', signal: new AbortController().signal }
console.log(isJobContext(context)) // true
console.log(isJobContext({ id: 'job-1' })) // false
console.log(isReply({ id: 'reply-1', ok: true, value: 42 })) // true
console.log(isReply({ id: 'reply-1', ok: true })) // false
```

| Name           | Kind     | Signature                                   | Summary                                                                                |
| -------------- | -------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `isJobContext` | function | `(value: unknown) => value is QueueContext` | Narrows a value to a `QueueContext`: a record with a string `id` and an `AbortSignal`. |
| `isReply`      | function | `(value: unknown) => value is Reply`        | Narrows an inbound `message` to a `Reply` — no assertion.                              |

### Constants

The text `Job`, `NodeWorker`, `BrowserJob`, and `WebWorker` pass as the `limit` of their `grace` option
field, so a refusal names the accepted range:

```ts
import { GRACE_LIMIT } from '@orkestrel/worker'

console.log(GRACE_LIMIT) // 'a safe integer in 0..2147483647'
```

| Name          | Kind  | Signature                           | Summary                                                                            |
| ------------- | ----- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| `GRACE_LIMIT` | const | `"a safe integer in 0..2147483647"` | Describes the accepted range of a job `grace` option for `ContractError` refusals. |

### Threads

The lower-level `node:worker_threads` machinery `createNodeWorker` composes over
(`@orkestrel/worker/server`) — the thread-pool lifecycle hooks behind the public factory. Use
these to drive one thread yourself; `createNodeWorker` is the entry point for pooled, queued
work. Driving a thread by hand:

```ts
import { createThread, Job } from '@orkestrel/worker/server'

const isNumber = (value: unknown): value is number => typeof value === 'number'

const thread = await createThread(new URL('./double.ts', import.meta.url), {
	workerData: { scale: 2 },
})
const controller = new AbortController()
try {
	const context = { id: 'job-1', signal: controller.signal }
	const job = new Job(thread, { input: 21, context, result: isNumber, grace: 250 })
	console.log(await job.promise) // 42
	thread.evict() // marks the thread dead so a pool replaces it on the next lease
	console.log(thread.alive) // false
} finally {
	await thread.worker.terminate()
}
```

`Thread`, `Job`, and `NodeWorker` resolve their option bags through `resolveOptionFields`: a bag that
is not a plain object or carries an undeclared key throws a `ContractError`, as do a missing or
malformed `context` or `result` on `Job`, a missing or malformed `script`, `input`, or `result` on
`NodeWorker`, or a `grace` outside `0..2_147_483_647`. `input` on `Job` and `workerData` on
`Thread` and `NodeWorker` accept any value, `undefined` included.

The thread-level functions behind `createNodeWorker`:

| Name           | Kind     | Signature                                                                      | Summary                                                                                      |
| -------------- | -------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `createThread` | function | `(script: string \| URL, options?: ThreadOptions) => Promise<ThreadInterface>` | Creates one live worker thread and resolves it as a `ThreadInterface` after it comes online. |

### Browser helpers

Browser capability checks, Service Worker registration, and port narrowing from `@orkestrel/worker/browser`:

```ts
import {
	BrowserThread,
	createBrowserThread,
	createWebWorker,
	isWebWorkerPort,
	registerServiceWorker,
	serveWebWorker,
	supportsServiceWorker,
	supportsWebWorker,
	WebWorker,
} from '@orkestrel/worker/browser'

const isNumber = (value: unknown): value is number => typeof value === 'number'

if (supportsServiceWorker()) {
	const sw = await registerServiceWorker('/sw.js', { scope: '/' })
	await sw.ready // `navigator.serviceWorker.ready`: the registration controlling this page; never settles while no active registration covers the current page
	await sw.update()
	await sw.unregister()
}
if (supportsWebWorker()) {
	const owned = new BrowserThread(new URL('./worker.js', import.meta.url), { name: 'owned' })
	await owned.ready
	owned.evict() // marks it dead so a pool replaces it on the next lease
	owned.destroy() // latches `death` and terminates the worker
	const thread = await createBrowserThread(new URL('./worker.js', import.meta.url), {
		name: 'double',
	})
	thread.worker.terminate()
	const entity = new WebWorker({
		script: new URL('./worker.js', import.meta.url),
		input: isNumber,
		result: isNumber,
	})
	const queue = entity.build() // an independent queue and pool per call
	await queue.destroy()
	const worker = createWebWorker({
		script: new URL('./worker.js', import.meta.url),
		input: isNumber,
		result: isNumber,
	})
	await worker.destroy()
}

const channel = new MessageChannel()
if (isWebWorkerPort(channel.port1)) {
	serveWebWorker({ input: isNumber, handler: (value) => value * 2, port: channel.port1 })
	channel.port2.addEventListener('message', (event) => console.log(event.data)) // each reply
	channel.port2.start()
	channel.port2.postMessage({ id: 'job-1', job: 'job-1', command: 'run', input: 21 })
}
```

`BrowserThread`, `BrowserJob`, and `WebWorker` resolve their option bags through
`resolveOptionFields`: a bag that is not a plain object or carries an undeclared key throws a
`ContractError`, as do a non-string `name` on `BrowserThread`, a missing or
malformed `context` or `result` on `BrowserJob`, a missing or malformed `script`, `input`, or
`result` on `WebWorker`, a malformed `transfer`, or a `grace` outside `0..2_147_483_647`. `input` on
`BrowserJob` accepts any value, `undefined` included.

| Name                    | Kind     | Signature                                                                                 | Summary                                                                                   |
| ----------------------- | -------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `isWebWorkerPort`       | function | `(value: unknown) => value is WebWorkerPort`                                              | Narrows an unknown scope or port value to a `WebWorkerPort`.                              |
| `supportsWebWorker`     | function | `() => boolean`                                                                           | Checks whether the current browser environment exposes the Web `Worker` constructor.      |
| `supportsServiceWorker` | function | `() => boolean`                                                                           | Checks whether the current secure context exposes `navigator.serviceWorker`.              |
| `registerServiceWorker` | function | `(script: string \| URL, options?: ServiceWorkerOptions) => Promise<ServiceWorkerHandle>` | Registers a Service Worker script in a supporting browser context and returns its handle. |

### Service Worker cache

`serveServiceWorker` runs inside a Service Worker script. It precaches a versioned asset list on
`install`, deletes older versions of its own cache on `activate`, and answers same-origin `GET`
requests under a `ServiceWorkerStrategy`. It never rebuilds a response, so the headers the server
sent, such as `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`, reach the page and
the cache unchanged. In a page or a Dedicated Worker it registers nothing:

```ts
// sw.ts — a Service Worker script
import {
	collectServiceWorkerAssets,
	isServiceWorkerTarget,
	matchesServiceWorkerBypass,
	matchesStorableResponse,
	resolveServiceWorkerStrategy,
	respondServiceWorker,
	serveServiceWorker,
} from '@orkestrel/worker/browser'

serveServiceWorker({
	cache: { name: 'app', version: '1.0.0' }, // owns the `app-1.0.0` cache; `activate` deletes older `app-*` caches
	source: '/sw-assets.json', // a JSON string array; other-origin entries are dropped
	assets: ['/', '/index.html'], // precached when the source fails or is malformed
	shell: '/index.html', // the offline answer to a failed navigation
	immediate: true, // `skipWaiting` on install, `clients.claim` on activate
	route: (url) => (url.pathname.startsWith('/api/') ? 'bypass' : undefined),
})

isServiceWorkerTarget(globalThis) // true inside a Service Worker, false in a page

const location = { origin: 'https://example.com', href: 'https://example.com/sw.js' }
matchesServiceWorkerBypass(new Request('https://example.com/sw.js'), location) // true
resolveServiceWorkerStrategy(new Request('https://example.com/app.js')) // 'cache'
await collectServiceWorkerAssets(location, ['/index.html']) // ['/index.html']

const response = await fetch('/index.html')
matchesStorableResponse(response) // true for a plain same-origin 200

const event = {
	request: new Request('/index.html'),
	respondWith: (answer: Response | Promise<Response>) => void answer,
	waitUntil: (promise: Promise<unknown>) => void promise,
}
await respondServiceWorker(event, 'network', 'app-1.0.0', '/index.html')
```

A request is left to the browser when it is not a `GET`, targets another origin, carries a
`Range` header, is an `only-if-cached` request outside `same-origin` mode, or fetches the worker
script or the asset `source`. A response is stored only when it is a `200` `basic` response that
was not redirected and carries neither `Vary: *` nor `Cache-Control: no-store`.

| Name                           | Kind     | Signature                                                                                                                                              | Summary                                                                                             |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `isServiceWorkerTarget`        | function | `(value: unknown) => value is ServiceWorkerTarget`                                                                                                     | Narrows an unknown scope value to a `ServiceWorkerTarget`.                                          |
| `matchesStorableResponse`      | function | `(response: Pick<Response, 'headers' \| 'redirected' \| 'status' \| 'type'>) => boolean`                                                               | Checks whether a response may be written to the `serveServiceWorker` cache.                         |
| `matchesServiceWorkerBypass`   | function | `(request: Pick<Request, 'cache' \| 'headers' \| 'method' \| 'mode' \| 'url'>, location: ServiceWorkerTarget['location'], source?: string) => boolean` | Checks whether `serveServiceWorker` leaves a request to the browser without answering it.           |
| `resolveServiceWorkerStrategy` | function | `(request: Request, route?: ServeServiceWorkerOptions['route']) => ServiceWorkerStrategy`                                                              | Resolves the `ServiceWorkerStrategy` `serveServiceWorker` applies to a request.                     |
| `collectServiceWorkerAssets`   | function | `(location: ServiceWorkerTarget['location'], assets: readonly string[], source?: string) => Promise<readonly string[]>`                                | Collects the asset URLs `serveServiceWorker` precaches on `install`.                                |
| `respondServiceWorker`         | function | `(event: ServiceWorkerFetchEvent, strategy: ServiceWorkerStrategy, cache: string, shell?: string) => Promise<Response>`                                | Answers one Service Worker `fetch` event from the versioned cache and the network under a strategy. |

### Classes

The classes the core, browser, and server faces export:

| Name            | Kind  | Signature                                                                                                                 | Summary                                                                                                                                                           |
| --------------- | ----- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BrowserJob`    | class | `new <TResult>(thread: WebThread, options: BrowserJobOptions<TResult>) => JobInterface<TResult>`                          | Represents one dispatched Web Worker job whose `promise` settles with the guarded reply.                                                                          |
| `BrowserThread` | class | `new (script: WebWorkerScript, options?: BrowserThreadOptions) => BrowserThreadInterface`                                 | Represents a live browser module Web Worker and its latched terminal liveness state.                                                                              |
| `WebWorker`     | class | `new <TInput, TResult>(options: WebWorkerOptions<TInput, TResult>) => WebWorkerInterface<TInput, TResult>`                | Represents the composition entity backing `createWebWorker` over browser Web Workers.                                                                             |
| `Job`           | class | `new <TResult>(thread: NodeThread, options: JobOptions<TResult>) => JobInterface<TResult>`                                | Represents one dispatched worker-thread job — the lifecycle entity behind a job posted to a leased `NodeThread`, whose `promise` settles with the narrowed reply. |
| `Thread`        | class | `new (script: string \| URL, options?: ThreadOptions) => ThreadInterface`                                                 | Represents one live `node:worker_threads` thread plus its latched liveness state.                                                                                 |
| `NodeWorker`    | class | `new <TInput, TResult>(options: NodeWorkerOptions<TInput, TResult>) => NodeWorkerInterface<TInput, TResult>`              | Represents the composition entity behind `createNodeWorker`.                                                                                                      |
| `Worker`        | class | `new <TInput, TResource, TResult>(options: WorkerOptions<TInput, TResource, TResult>) => QueueInterface<TInput, TResult>` | Represents a resource-backed job worker — a thin facade composing a `Queue` (`@orkestrel/queue`) with a `Pool` (`@orkestrel/pool`).                               |

### Types

Each type and interface the core, browser, and server faces publish:

| Name                          | Kind      | Signature                                                                                                                                      | Summary                                                                                                                                               |
| ----------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WorkerHandler`               | type      | `(input: TInput, resource: TResource, context: QueueContext) => Promise<TResult> \| TResult`                                                   | Runs one worker job with a leased pool resource.                                                                                                      |
| `JobInterface`                | interface | `{ promise }`                                                                                                                                  | Represents one dispatched worker job whose `promise` settles with the narrowed reply.                                                                 |
| `Reply`                       | type      | `{ readonly id: string; readonly ok: true; readonly value: unknown; } \| { readonly id: string; readonly ok: false; readonly error: string; }` | Represents a worker-to-main reply envelope in the worker wire protocol.                                                                               |
| `WorkerOptions`               | interface | `{ on?, error?, handler, pool, concurrency?, retries?, timeout?, store? }`                                                                     | Configures `createWorker`.                                                                                                                            |
| `NodeWorkerOptions`           | interface | `{ on?, error?, script, input, result, workerData?, concurrency?, retries?, timeout?, grace?, store? }`                                        | Configures `createNodeWorker` — a CPU-parallel worker over `node:worker_threads`.                                                                     |
| `ServeWorkerOptions`          | interface | `{ input, handler }`                                                                                                                           | Configures `serveWorker` — the worker-side entry a thread script registers.                                                                           |
| `NodeThread`                  | interface | `{ worker, alive, death }`                                                                                                                     | Represents a live worker thread plus its latched liveness state — the pooled resource a `createNodeWorker` leases per job.                            |
| `ThreadInterface`             | interface | `{ ready, evict() }`                                                                                                                           | Represents the behavioral contract of `Thread`: a `NodeThread` that also reports readiness and can be evicted from its pool.                          |
| `ThreadOptions`               | interface | `{ workerData? }`                                                                                                                              | Configures one `NodeThread` spawned over `node:worker_threads`.                                                                                       |
| `JobOptions`                  | interface | `{ input, context, result, grace? }`                                                                                                           | Configures one `JobInterface` dispatched onto a leased `NodeThread`.                                                                                  |
| `NodeWorkerInterface`         | interface | `{ build() }`                                                                                                                                  | Represents the composition entity behind `createNodeWorker`: a queue over pooled worker threads built from one `NodeWorkerOptions` bag.               |
| `WebWorkerPort`               | interface | `{ postMessage(), addEventListener(), start?() }`                                                                                              | Represents a message port or dedicated worker global scope accepted by `serveWebWorker`.                                                              |
| `WebWorkerScript`             | type      | `string \| URL \| (() => Worker)`                                                                                                              | Represents a worker module path, URL, or bundler factory accepted by `createBrowserThread` and `createWebWorker`.                                     |
| `WebThread`                   | interface | `{ worker, alive, death }`                                                                                                                     | Represents a live module Web Worker plus its latched terminal liveness state.                                                                         |
| `BrowserThreadInterface`      | interface | `{ ready, evict(), destroy() }`                                                                                                                | Represents the behavioral contract of `BrowserThread`: a `WebThread` that also reports readiness, can be evicted from its pool, and can be destroyed. |
| `BrowserThreadOptions`        | interface | `{ name? }`                                                                                                                                    | Configures `createBrowserThread` when starting one browser module Web Worker.                                                                         |
| `BrowserJobOptions`           | interface | `{ input, context, result, transfer?, grace? }`                                                                                                | Configures one `JobInterface` dispatched onto a leased `WebThread`.                                                                                   |
| `WebWorkerInterface`          | interface | `{ build() }`                                                                                                                                  | Represents the composition entity behind `createWebWorker`: queued, pooled module Web Workers built from one `WebWorkerOptions` bag.                  |
| `WebWorkerOptions`            | interface | `{ on?, error?, script, name?, input, result, transfer?, concurrency?, retries?, timeout?, grace?, store? }`                                   | Configures `createWebWorker` — a queued, pooled worker backed by browser module Web Workers.                                                          |
| `ServeWebWorkerOptions`       | interface | `{ input, handler, transfer?, port? }`                                                                                                         | Configures `serveWebWorker` — the worker-side handler registered inside a browser Web Worker.                                                         |
| `ServiceWorkerOptions`        | interface | `{ scope?, type?, updateViaCache?, signal? }`                                                                                                  | Configures `registerServiceWorker` when registering an offline Service Worker script.                                                                 |
| `ServiceWorkerHandle`         | interface | `{ registration, ready, update(), unregister() }`                                                                                              | Represents a registered Service Worker lifecycle handle returned by `registerServiceWorker`.                                                          |
| `ServiceWorkerStrategy`       | type      | `'cache' \| 'network' \| 'revalidate' \| 'bypass'`                                                                                             | Names the fetch strategy `serveServiceWorker` applies to one same-origin `GET` request.                                                               |
| `ServiceWorkerCacheOptions`   | interface | `{ name, version }`                                                                                                                            | Names the versioned Cache Storage entry `serveServiceWorker` owns.                                                                                    |
| `ServiceWorkerLifecycleEvent` | interface | `{ waitUntil() }`                                                                                                                              | Represents the structural `install` or `activate` event `serveServiceWorker` extends.                                                                 |
| `ServiceWorkerFetchEvent`     | interface | `{ request, respondWith() }`                                                                                                                   | Represents the structural `fetch` event `serveServiceWorker` answers.                                                                                 |
| `ServiceWorkerTarget`         | interface | `{ location, clients, skipWaiting(), addEventListener() }`                                                                                     | Represents the Service Worker global scope `serveServiceWorker` registers its listeners on.                                                           |
| `ServeServiceWorkerOptions`   | interface | `{ cache, assets?, source?, shell?, immediate?, route?, target? }`                                                                             | Configures `serveServiceWorker` — the offline cache handler registered inside a Service Worker script.                                                |

`Worker` implements `@orkestrel/queue`'s `QueueInterface`, and `createWorker` and
`createNodeWorker` return that interface. Its `emitter` / `count` / `active` / `paused` / `stopped`
members are `readonly` data members: `emitter` is the typed push observation surface
carrying the queue's `QueueEventMap` (see [Observing](#observing)), and the call-signature
methods are documented under [Methods](#methods). `Queue` / `Pool` themselves — and their
own options, event maps, and stores — are documented in their own packages:
[queue.md](queue.md) / [pool.md](pool.md).

## Methods

The public methods of `Worker` — every call-signature member of `QueueInterface` it
implements, with no method beyond them.

#### `Worker`

| Method    | Returns            | Summary                                                                                                            |
| --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `enqueue` | `Promise<TResult>` | Submits one job in FIFO order; the handler runs against an acquired resource, released when the job settles.       |
| `restore` | `Promise<void>`    | Re-enqueues the store's outstanding entries through the underlying queue; no-op without a store.                   |
| `start`   | `void`             | Starts or restarts the underlying queue's worker loops.                                                            |
| `stop`    | `Promise<void>`    | Stops the queue, rejects pending work, and awaits current-loop and durable cleanup quiescence.                     |
| `pause`   | `void`             | Suspends dequeuing through the underlying queue, leaving in-flight jobs untouched.                                 |
| `resume`  | `void`             | Continues a paused worker through the underlying queue.                                                            |
| `abort`   | `Promise<void>`    | Cancels in-flight work, rejects pending work, and awaits queue-owned cleanup; an aborted attempt is never retried. |
| `clear`   | `Promise<void>`    | Drops pending jobs and awaits their durable cleanup, leaving in-flight jobs untouched.                             |
| `destroy` | `Promise<void>`    | Tears down the queue, then the pool, and finally the worker emitter, behind one stable barrier.                    |

`stop`, `abort`, and `clear` return the exact cleanup promises supplied by the underlying
queue. `destroy` is its own stable barrier: every call, including a call reentered
synchronously from the queue's `abort` event, returns the same promise. Queue cleanup always
settles before pool cleanup begins, and the worker emitter is destroyed only after both have
settled. No cleanup failure prevents the next owned layer from being attempted. One failure
rejects the barrier with that exact value; failures from both queue and pool reject with a
native `AggregateError` whose errors are ordered queue first, pool second.

The call-signature members of each behavioral interface the server and browser faces publish,
documented in the same shape:

#### `ThreadInterface`

| Method  | Returns | Summary                                                                 |
| ------- | ------- | ----------------------------------------------------------------------- |
| `evict` | `void`  | Marks the thread dead so the owning pool replaces it on the next lease. |

#### `BrowserThreadInterface`

| Method    | Returns | Summary                                                                           |
| --------- | ------- | --------------------------------------------------------------------------------- |
| `evict`   | `void`  | Marks the thread dead so the owning pool replaces it on the next lease.           |
| `destroy` | `void`  | Marks the thread dead, latches `death`, and terminates the underlying Web Worker. |

#### `NodeWorkerInterface`

| Method  | Returns                           | Summary                                           |
| ------- | --------------------------------- | ------------------------------------------------- |
| `build` | `QueueInterface<TInput, TResult>` | Builds the queue backed by pooled worker threads. |

#### `WebWorkerInterface`

| Method  | Returns                           | Summary                                               |
| ------- | --------------------------------- | ----------------------------------------------------- |
| `build` | `QueueInterface<TInput, TResult>` | Builds the queue backed by pooled module Web Workers. |

#### `WebWorkerPort`

| Method             | Returns | Summary                                                                                      |
| ------------------ | ------- | -------------------------------------------------------------------------------------------- |
| `postMessage`      | `void`  | Posts a message to the other side of the port, optionally transferring ownership of objects. |
| `addEventListener` | `void`  | Registers a listener for each `message` event the port receives.                             |
| `start`            | `void`  | Starts message delivery on a port that queues messages until started.                        |

#### `ServiceWorkerHandle`

| Method       | Returns                              | Summary                                                                              |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------------ |
| `update`     | `Promise<ServiceWorkerRegistration>` | Checks the script for a new version and resolves with the registration.              |
| `unregister` | `Promise<boolean>`                   | Unregisters the Service Worker and resolves with whether a registration was removed. |

#### `ServiceWorkerLifecycleEvent`

| Method      | Returns | Summary                                                     |
| ----------- | ------- | ----------------------------------------------------------- |
| `waitUntil` | `void`  | Extends the event lifetime until the given promise settles. |

#### `ServiceWorkerFetchEvent`

| Method        | Returns | Summary                                                            |
| ------------- | ------- | ------------------------------------------------------------------ |
| `respondWith` | `void`  | Answers the request with the given response or the promise of one. |
| `waitUntil`   | `void`  | Extends the event lifetime until the given promise settles.        |

#### `ServiceWorkerTarget`

| Method             | Returns         | Summary                                                                   |
| ------------------ | --------------- | ------------------------------------------------------------------------- |
| `skipWaiting`      | `Promise<void>` | Activates the installed worker without waiting for open clients to close. |
| `addEventListener` | `void`          | Registers a listener for the `install`, `activate`, or `fetch` event.     |

## Contract

These invariants hold across `src/core` ↔ `worker.md`:

1. **Doc ↔ source bijection.** Every `function` / `class` / `interface` / `type` row in
   the `## Surface` tables is a real export of the worker module, and every export
   appears as a Surface row — exhaustive, both directions.
2. **Composition, not reimplementation.** A `Worker` does not reimplement concurrency /
   retry / lifecycle — it composes a `Queue` (`@orkestrel/queue`) with a `Pool`
   (`@orkestrel/pool`). Its queue handler `acquire`s a resource over the attempt's
   `context.signal`, runs the caller's handler against it, and `release`s it in a
   `finally` (so a throwing or aborted handler still frees the resource). Because the
   `finally` runs only when the handler actually settles, a handler that ignores its
   `context.signal` keeps its leased resource until it returns — so on a timeout /
   abort the resource can outlive the freed queue slot; a cooperative handler that
   honours the signal releases promptly. Construction snapshots every caller-owned
   top-level option once. Only `undefined` defaults `concurrency` or pool `max`; runtime
   `null` reaches Queue or Pool validation. Queue's integer timeout contract is preserved:
   `timeout` must be in `0..2_147_483_647` milliseconds, and `0` disables the deadline.
   Queue is constructed successfully before the
   pool option is read, and every declared pool member (`max`, `min`, `restarts`, `watch`,
   `on`, `error`, `create`, `destroy`, `validate`) is then captured once by direct access,
   preserving inherited and non-enumerable structural options. Pool validates the forwarded
   members. Pool `max` defaults to concurrency only when both `max` and `min` are absent.
   With `min`, Pool defaults `max` to `min` and refuses unequal explicit values or a missing
   `restarts` bound. The worker starts the pool at construction, so a floor warms before
   work arrives and can exceed queue concurrency. A spent floor's startup rejection is
   observed internally; acquire reports the pool failure to jobs. `stop` / `abort` / `clear` return the
   queue's exact cleanup barriers. `destroy` installs one stable barrier before it invokes
   queue teardown (including synchronous abort-event reentry), awaits queue then pool
   settlement serially, aggregates the queue's failure and the pool's in that order, and
   destroys the worker emitter last.
3. **Observable — the queue lifecycle re-exposed.** The `Worker` owns a typed `Emitter`
   exposed as `readonly emitter` carrying `QueueEventMap<TResult>`
   (`enqueue` / `start` / `retry` / `success` / `failure` / `abort` / `drain`), bridged
   from the underlying queue's own emitter at construction — each bridge listener
   re-emits directly on the worker's emitter and never throws, so the inner queue's own
   emit stays balanced regardless of what a worker observer does. **Emitting is
   observation-only** — the emitter isolates a listener throw (routing it to the `error`
   handler, never a domain event) and every event sits strictly after the relevant
   queue transition, so a buggy observer can never corrupt the queue or pool. The pool's
   own `create` / `acquire` / `release` / `destroy` events stay the pool's internal
   concern — observe a `Pool` directly for those.
4. **Doc ↔ source method bijection.** The `## Methods` table lists exactly the public
   methods of `Worker` — exhaustive, both directions — and they are the methods of the
   `QueueInterface` it implements, no more.
5. **`createNodeWorker` is a thread specialization of `createWorker` (`@orkestrel/worker/server`).**
   It does not reimplement concurrency / retry / timeout / lifecycle — it calls
   `createWorker` with a `Pool` whose resource is a `node:worker_threads` thread
   (`create` = the spawn `createThread` publishes, `destroy` = `terminate()`,
   `validate` = `alive && threadId > 0`) and an internal handler that narrows the input
   through `options.input` then runs a `Job` against the leased thread. `TInput` and
   `TResult` infer from the `input` and `result` guards, so a call site needs no type
   argument. The structured-clone boundary is crossed with no `as`: a `Job` narrows each reply
   value through `options.result` (a value that fails it rejects with `'reply did not
   satisfy result guard'`), and the worker side narrows each payload through
   `options.input` (a bad input replies `'input did not satisfy input guard'`) —
   `TInput` / `TResult` are reconstructed by validation, never asserted. A throwing
   caller guard is contained and rejects only that job; the pooled worker remains usable.
   The run/abort/reply protocol is published as `Reply` and `isReply`: main → thread posts
   `{ id, job, command: 'run', input }` / `{ id, command: 'abort' }`; thread → main posts
   `{ id, ok: true, value }` / `{ id, ok: false, error }`. The run `id` is a fresh
   per-dispatch correlation key used exclusively for replies, aborts, controllers, and
   listeners; `job` is the Queue entry's stable `QueueContext.id`, preserved across retry
   attempts and crash restore and exposed to the thread handler as `context.id`. A run
   without a string `job` fails closed: the handler is not invoked and no reply is sent.
6. **Abort terminates and evicts the thread without losing its cause.** Because CPU-bound
   work cannot honour an `AbortSignal`, an `abort` / `timeout` posts the cooperative
   `abort`, flips `alive = false` for a thread this package produced, and observes
   `terminate()` settlement. Successful
   termination rejects with the exact `context.signal.reason`. If the cooperative post
   fails, that reason remains first in `AggregateError.errors`, followed by the notification
   failure, with message `worker abort notification failed`. A termination failure rejects
   with `AggregateError.errors` ordered as reason, optional notification failure, then
   termination failure, with message `worker termination failed`. Neither failure escapes
   its event callback. The freed pool slot spawns a fresh thread on the next job. A positive
   `grace` puts the job in a `draining` state first: a matching reply within `grace`
   milliseconds rejects with the exact reason and keeps the thread pooled, while a thread
   `error`, `exit`, `messageerror`, malformed reply, or the expired timer terminates it as
   above and rejects with that same reason. `grace` must be a safe integer in
   `0..2_147_483_647`, and `0` keeps the immediate termination.
7. **A thread death settles its job under every event ordering — the `death` latch.**
   Every spawned thread carries persistent `error` / `messageerror` / `exit` listeners that
   flip `alive = false`
   and latch the first terminal event on `NodeThread.death`; a `Job` checks that latch
   synchronously at construction, so a job dispatched onto a thread that already died rejects
   immediately. A thread can become terminal before the readiness promise continuation
   attaches `Job` listeners, and those events will never fire again; without the latch
   the job would wait forever. A death mid-flight still rejects through the `Job`'s own
   `error` / `exit` listeners; exit rejects with that exact already-latched `death` object,
   whose message retains the exit code (for example, `worker thread exited (code 1)`). An
   inbound `messageerror` also evicts and terminates the thread, rejects the
   job, and is detached with the other per-job listeners. A death before `online`
   rejects the spawn itself.
8. **`serveWorker` captures registration options once.** After the main-thread
   `parentPort === null` no-op, registration reads `options.input` and then
   `options.handler` exactly once. Getter failure is therefore fail-fast during registration,
   the handler getter is not read after an input-getter failure, and every later job retains
   the initially captured guard and handler identities. The main-thread no-op reads neither.
9. **Structured-clone constraints.** `TInput` / `TResult` / `workerData` must be
   structured-cloneable (no functions / Promises / `AbortSignal`). A non-cloneable result
   cannot strand a job: `serveWorker` replaces the failed success post with a clone-safe
   failure envelope, and closes the parent port if even that fallback cannot be posted so the
   main side observes exit. A matching-id malformed reply similarly rejects the job,
   terminates and evicts the tainted thread, and leaves id-less / foreign-id chatter ignored.
   Raw TypeScript is unflagged on Node 22.18+ and Node 23.6+; Node 22.12–22.17 and Node
   23.0–23.5 require `--experimental-strip-types`. A built `.js` / `.mjs` script is an
   alternative across supported Node versions. The worker script's
   module must call `serveWorker` — the worker-side entry
   that runs the handler and answers the protocol; it is self-contained and imports only
   `node:worker_threads` at runtime,
   so it loads as a raw module in a spawned thread. `createNodeWorker` returns the plain
   `QueueInterface`, so it inherits the Worker's `emitter` unchanged (clause 3).
10. **`createJSONQueueStore` is `@orkestrel/queue`'s `createDatabaseQueueStore` over a
    server JSON driver.** A queue's durable state is a `@orkestrel/database` table,
    so JSON persistence reuses the existing driver rather than a bespoke store — see
    [queue.md](queue.md) for the `QueueStoreInterface` contract itself.

## NodeWorker

`createNodeWorker` (`@orkestrel/worker/server`) runs jobs on a pool of `node:worker_threads` threads —
true CPU parallelism for work that would otherwise block the event loop. It is a thin
specialization of [`createWorker`](#surface): the pooled resource is a worker thread, and
it returns the plain `QueueInterface`, so its methods, lifecycle, concurrency, retries,
timeout, and durability are exactly the Worker's (see [Methods](#methods)). The only
additions are the thread pairing and the zero-`as` wire bridge.

The `input` and `result` guards define the boundary and the inference: `input` narrows each
payload (and fail-fasts a bad one before it crosses to a thread), and `result` narrows each
reply value. `TInput` and `TResult` infer from these, so call sites pass no type arguments:

```ts
import { createNodeWorker } from '@orkestrel/worker/server'

const isNumber = (value: unknown): value is number => typeof value === 'number'

const worker = createNodeWorker({
	script: new URL('./double.js', import.meta.url), // built JavaScript works across supported Node
	input: isNumber, // narrows + infers TInput; fail-fasts a bad input before posting
	result: isNumber, // narrows each reply — the zero-`as` type bridge; infers TResult
	concurrency: 4, // up to four threads run jobs in parallel
	retries: 1,
})

const doubled = await worker.enqueue(21) // 42, computed on a worker thread
await worker.destroy() // awaits termination of every thread
```

`createNodeWorker` constructs a `NodeWorker` and returns its `build()`. Construct the entity
directly when you want the options captured once and several independent queues from them; a
bag that fails `resolveOptions` throws a `ContractError` at construction:

```ts
import { NodeWorker } from '@orkestrel/worker/server'

const isNumber = (value: unknown): value is number => typeof value === 'number'

const entity = new NodeWorker({
	script: new URL('./double.js', import.meta.url),
	input: isNumber,
	result: isNumber,
	grace: 250, // a safe integer in 0..2_147_483_647; 0 terminates at once
})
const queue = entity.build() // each call returns an independent queue and pool
console.log(await queue.enqueue(21)) // 42
await queue.destroy()
```

The worker script registers its handler with `serveWorker`, which must be the thread
module's entry. On a worker thread, registration captures `input` then `handler` exactly
once and retains those identities for every job; on the main thread it reads neither.
It receives the narrowed input and the Queue's `{ id, signal }` context. `id` is the stable
Queue idempotency key across retries and crash restore; it identifies the work, not its caller,
and is not authentication or authorization evidence. `signal` is per attempt and fires on
a cooperative abort. The handler's resolved value is the reply:

```ts
// double.ts — the worker script
import { serveWorker } from '@orkestrel/worker/server'

serveWorker<number, number>({
	input: (value): value is number => typeof value === 'number',
	handler: (value, { id, signal }) => {
		console.log(`running ${id}`)
		if (signal.aborted) throw signal.reason
		return value * 2
	},
})
```

Per-job consumer context is explicit, structured-cloneable `TInput`. Ambient main-thread
state, including `AsyncLocalStorage`, does not cross a worker-thread structured-clone boundary;
there is no implicit caller transport.

Because CPU-bound work cannot honour its signal, an `abort` or a per-attempt `timeout`
**terminates** the in-flight thread and evicts it from the pool — the next job spawns a
fresh one. Set `grace` to wait that many milliseconds for a cooperative handler to answer the
abort first; a thread that answers in time stays warm for the next job, and one that does not
is terminated when the window closes. `createWebWorker` takes the same `grace` option. Successful
termination preserves the exact signal reason; notification and
termination failures aggregate after that primary cause in protocol order. A thread that
dies (a crash, a script that fails to load or even to resolve) always settles its job with
the exact latched `NodeThread.death`, including its exit-code message, so even a job
dispatched after the death — its events already fired — rejects immediately rather than
waiting on a reply that never comes. `workerData`, the input, and the result must all be
structured-cloneable (no functions, Promises, or `AbortSignal`s cross the boundary). The
`workerData` key mirrors the `node:worker_threads` `Worker` constructor option of the same
name, and the thread reads it back from `node:worker_threads`.

A thread worker takes the same `on` and `error` hooks as the core worker: pass `on` to wire
initial `QueueEventMap` listeners at construction, and `error` to receive a listener's throw
(see [Observing](#observing)).

## Persistence

`createJSONQueueStore` (`@orkestrel/worker/server`) builds a `QueueStoreInterface` over a JSON file —
`@orkestrel/queue`'s `createDatabaseQueueStore` composed with `@orkestrel/database`'s
`createJSONDriver` — so a fresh store over the same path resumes a prior process's
outstanding work:

```ts
import { stringShape } from '@orkestrel/contract'
import { createJSONQueueStore } from '@orkestrel/worker/server'

const store = createJSONQueueStore('data/worker.json', stringShape())
await store.save({ id: 'job-1', input: 'https://example.com', attempts: 0 })

// A later process — the entries persisted to the file are still outstanding:
const resumed = createJSONQueueStore('data/worker.json', stringShape())
const work = await resumed.load() // [{ id: 'job-1', input: 'https://example.com', attempts: 0 }]
```

Pass the resulting `store` to `createWorker`'s `store` option to wire it into a worker's
underlying queue — see [queue.md](queue.md) for the `QueueStoreInterface` contract, the
`save` / `remove` / `load` / `clear` semantics, and what a store must persist across restarts.

## Observing

The `Worker` exposes a typed `emitter` carrying the job lifecycle it
re-exposes from its underlying queue — logging, metrics, tracing. Subscribe through
`worker.emitter.on(...)`, or wire initial listeners through the reserved `on?` option;
supply an `error?` handler to receive a listener's throw.

```ts
import { createWorker } from '@orkestrel/worker'

const worker = createWorker({
	pool: { create: () => connect() },
	handler: (job, connection) => run(job, connection),
	on: { drain: () => console.log('worker idle') }, // initial listener at construction
})

worker.emitter.on('success', (id, result) => metrics.record(id, result))
worker.emitter.on('failure', (id, error) => log.warn(`job ${id} failed`, error))
```

The events the worker's emitter carries:

| Event map                | Events                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `QueueEventMap<TResult>` | `enqueue(id)` · `start(id)` · `retry(id, attempt)` · `success(id, result)` · `failure(id, error)` · `abort(reason)` · `drain()` |

The worker forwards queue event payloads unchanged. In particular, `abort(reason)` carries
the queue's coded `QueueError` with code `aborted`; its `cause` retains the caller-supplied
abort reason.

See [queue.md](queue.md) / [pool.md](pool.md) for the underlying
`Queue` / `Pool` event vocabulary and their listener isolation, which holds here too: one
listener's throw never prevents a sibling listener, and the throw reaches the emitter's
`error` handler, so a buggy worker observer leaves the inner queue and pool intact.

## Pool options

The `pool` option takes Pool's resource options and refuses the `capacity` option, so each
resource serves one job at a time. Pool owns validation of the forwarded options:

| Member     | Behavior                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| `create`   | Creates a resource on demand or while filling a configured floor.                                    |
| `destroy`  | Disposes each resource during pool cleanup or loss.                                                  |
| `validate` | Checks an idle resource before reuse.                                                                |
| `max`      | Caps pool capacity; defaults to `concurrency` only when `min` is absent.                             |
| `min`      | Sets a positive safe integer warm floor; Pool defaults `max` to it and requires equality.            |
| `restarts` | Sets the required non-negative safe integer refill bound with `min`; invalid without `min`.          |
| `watch`    | Observes each created resource; settlement declares loss while live, and disposal aborts its signal. |
| `on`       | Installs initial pool lifecycle listeners.                                                           |
| `error`    | Receives pool listener failures and live watch rejections or throws.                                 |

Pool `start()` fills the floor when the worker is constructed. Without `min`, resources remain
lazy. A `restarts: 1` bound permits another create after the first failure and spends the
floor after the second failure. Jobs then receive Pool's `create` error with the last cause.
A resource lost while idle adds a strike even if it served a job before its last release.
With `min: 1` and `restarts: 0`, that loss spends the floor, and the next job rejects with
Pool's `create` error without creating a replacement.
Worker `start()` restarts queue loops only; it does not reset a spent pool's restart bound.
See [Pool](pool.md), under “Warm floor and loss”, for refill, retained
cleanup failures, and watch listener cleanup.

## Patterns

### A resource-backed worker

Pair a resource lifecycle with a handler and let the queue drive both:

```ts
import { createWorker } from '@orkestrel/worker'

// A Queue whose handler runs each job against a pooled resource (acquired before the
// handler, released after it — even on throw). The pool's `max` defaults to `concurrency`.
const worker = createWorker<Query, Connection, Rows>({
	pool: { create: () => connect(), destroy: (connection) => connection.close() },
	handler: (query, connection, { signal }) => connection.run(query, signal),
	concurrency: 4,
	retries: 1,
})

const rows = await worker.enqueue(query)
await worker.destroy() // awaits queue cleanup, pool cleanup, then emitter teardown
```

### CPU-parallel jobs over threads

Run the same job shape across a pool of worker threads:

```ts
import { createNodeWorker } from '@orkestrel/worker/server'

const isNumber = (value: unknown): value is number => typeof value === 'number'

const worker = createNodeWorker({
	script: new URL('./double.ts', import.meta.url),
	input: isNumber,
	result: isNumber,
	concurrency: 4,
})

const doubled = await worker.enqueue(21) // 42
await worker.destroy()
```

### Durable jobs across restarts

Back the queue with a store so outstanding work survives a restart:

```ts
import { stringShape } from '@orkestrel/contract'
import { createWorker } from '@orkestrel/worker'
import { createJSONQueueStore } from '@orkestrel/worker/server'

const store = createJSONQueueStore('data/worker.json', stringShape())
const worker = createWorker({ store, pool: { create: () => connect() }, handler: run })

await worker.enqueue('https://example.com') // durably saved before it runs

// …after a crash + restart, a fresh worker over the same store resumes the work:
const resumed = createWorker({ store, pool: { create: () => connect() }, handler: run })
await resumed.restore() // re-enqueues every still-outstanding entry, then runs it
```

### Pause, drain, and shut down

Enqueue work, wait for the `drain` event, then drive the lifecycle and close the worker down:

```ts
import { createWorker } from '@orkestrel/worker'

const idle = Promise.withResolvers<void>()
const worker = createWorker({
	pool: { create: () => connect() },
	handler: run,
	on: { drain: () => idle.resolve() }, // fires when nothing is pending and nothing in flight
})

await worker.enqueue('https://example.com')
await idle.promise // the queue has drained

worker.pause() // suspends dequeuing; jobs already in flight keep running
worker.resume() // continues where the pause left off

await worker.clear() // drops pending jobs and awaits their durable cleanup
await worker.stop() // rejects pending work and awaits cleanup quiescence
worker.start() // restarts the loops a stop halted

await worker.abort('shutting down') // aborts in-flight jobs; `start` cannot revive the worker
await worker.destroy() // queue cleanup, then pool cleanup, then emitter teardown
```

### Practices

Follow these practices when you run a worker in production:

- **Honour `context.signal`** — pass it through to the resource's operation and bail
  out when it fires, so timeouts and aborts actually stop work rather than abandoning
  its result.
- **Size the pool through `concurrency`** — when neither `pool.max` nor `pool.min` is given,
  the pool's `max` defaults to it. Set `pool.max` for a separate lazy resource cap, or
  `pool.min` with `pool.restarts` for a warm floor independent of queue concurrency.
  Concurrency must be a positive safe integer; invalid values are rejected by Queue and
  are never normalized.
- **`abort` is terminal** — a worker-level abort aborts in-flight work and stops the
  underlying queue; await its cleanup barrier, then create a new worker to start over.
- **Await lifecycle cleanup** — `stop`, `abort`, `clear`, and `destroy` are completion
  barriers. `destroy` is stable across repeated/reentrant calls and completes only after
  serial queue then pool cleanup and emitter teardown.
- **Observe, don't drive** — subscribe to `worker.emitter` for lifecycle moments (see
  [Observing](#observing)); emitting is a pure side-channel.
- **CPU-parallel work needs `createNodeWorker`** — the core `createWorker` runs its
  handler on the same event loop (a resource pool, not a thread pool); reach for
  `createNodeWorker` only when the work is genuinely CPU-bound and would otherwise
  block.

## Tests

These tests pin the behaviour this guide documents:

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the
  `## Surface` ↔ `src/core` / `src/server` bijection (value + type exports), the
  `## Methods` ↔ `Worker` method bijection, and the equality gate: every `Summary`
  cell against its declaration's description paragraph, the titled
  `A resource-backed worker` fence against the `@example` block of that title (pinned so
  the titled pair cannot be retired silently), and the README pitch against this guide's
  tagline. It also transcribes the Threads, NodeWorker, Persistence, CPU-parallel, and
  lifecycle fences, running each against the real exports: it checks every trailing comment
  that names a returned value against that value, and checks the lifecycle fence's claims —
  the `drain` hook, dequeuing suspended while in-flight work runs, the loops restarted after
  `stop`, and the worker left terminal by `abort`.
- [`tests/policy.test.ts`](../tests/policy.test.ts) — the fleet placement sweep over
  `src`: every module function sits in a function-kind file, every centralized declaration
  is exported, types sit in `types.ts`, classes match their file, and every module test
  under `tests/src` mirrors a real source module.
- [`tests/config.test.ts`](../tests/config.test.ts) — the root configuration resolves every
  declared alias to a real entry, registers every workspace project with its fixed include
  and setup files, and builds each face to its declared output.
- [`tests/src/core/Worker.test.ts`](../tests/src/core/Worker.test.ts) — the handler
  runs against a pooled resource; resources are reused across jobs and never exceed the
  pool max; the resource is released even when the handler throws (a later job reuses
  it); the lifecycle (`pause` / `resume` / `abort` / `stop` / `clear` / `destroy`)
  returns the queue's cleanup barriers; constructor options and every declared pool option are
  captured once (including inherited / non-enumerable structural options), only explicit
  `undefined` defaults, runtime `null` reaches the Queue/Pool diagnostic,
  the pool option type excludes `capacity`, `min` warms before work with Pool's `max` default,
  `restarts` bounds failed creates and loss of a previously used idle resource,
  `watch` receives each resource and an abort signal before disposal, conflicting `min`
  and `max` values refuse at construction with Pool's error,
  and invalid Queue concurrency wins before the pool option is read; strict concurrency
  rejects zero, negative, fractional, `NaN`, and infinite values instead of normalizing
  them; `destroy` keeps one
  promise identity across repeated and abort-event-reentrant calls, waits for serial queue
  then pool cleanup, destroys the worker emitter last, and preserves a sole pool failure;
  and durability passthrough — a `store` persists a job and `restore()` re-runs it against
  a fresh resource (delegated to the queue), a no-op without a store; and the `Worker`
  typed by `@orkestrel/queue`'s `QueueInterface`, its `emitter` and `on` hooks carrying
  `QueueEventMap`.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) —
  `isJobContext` over real `AbortSignal` values and hostile inputs; the total `isReply` predicate
  over valid success/failure envelopes, malformed or incomplete envelopes, non-records, hostile
  getters, and stray messages.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts) —
  `createWorker` returns a working `QueueInterface` end to end and honours its options +
  status surface.
- [`tests/src/browser/factories.test.ts`](../tests/src/browser/factories.test.ts) — Playwright Chromium execution of `createBrowserThread` (URL and factory), `createWebWorker` (`double`, factory script, zero-copy `ArrayBuffer` `transfer`, abort termination and recovery, single-evaluation `result` guard, and result-guard failure), and `BrowserJob` exact non-Error abort reason preservation; the `grace` matrix over the `graceful` and `stubborn` fixtures — a reply within `grace` keeping the worker alive and reused, an expired timer and a worker `error` while draining terminating it, `grace: 0` terminating a cooperative worker at once, an already-aborted dispatch leaving the worker alive, `createWebWorker` reusing the worker after a signal abort and after a timeout, replacing an uncooperative one, and refusing an out-of-range `grace`; `BrowserJob` accepting `input: undefined`; `BrowserThread`, `BrowserJob`, and `WebWorker` refusing a malformed options bag (a non-record bag, a non-string `name`, an undeclared key) with `ContractError`; and `BrowserThread.destroy` terminating the worker.
- [`tests/src/browser/helpers.test.ts`](../tests/src/browser/helpers.test.ts) — `isWebWorkerPort`, `supportsWebWorker`, and `supportsServiceWorker` in Chromium; `registerServiceWorker` rejecting an already-aborted signal with its exact non-Error reason and returning `ready` as a promise property over a real module Service Worker; `isServiceWorkerTarget` over structural scopes, the window, incomplete scopes, a throwing accessor, and a revoked proxy; `matchesStorableResponse` over a real dev-server response and `206`, opaque, redirected, constructed, `no-store`, and `Vary: *` responses; every `matchesServiceWorkerBypass` rule; `resolveServiceWorkerStrategy` defaults and routes; and `collectServiceWorkerAssets` origin filtering and its fallback for malformed, non-array, failed, and non-`ok` sources.
- [`tests/src/browser/handlers.test.ts`](../tests/src/browser/handlers.test.ts) — `serveWebWorker` run envelopes over `MessageChannel`, automatic `MessagePort.start()`, single-listener registration with abort cleanup across sequential jobs, and main-thread window no-op; `serveServiceWorker` over a recorder `ServiceWorkerTarget` and Chromium's real Cache Storage: option refusals and the window no-op, deduplicated same-origin precaching with `skipWaiting`, the malformed-source fallback, activation deleting only older versions of its own cache name with `clients.claim`, every bypass rule, cache hits and stored misses with unchanged headers, the `network`, `revalidate`, and `bypass` routes, and the offline fallback to the cached entry, the navigation shell, and a network error.
- [`tests/src/browser/BrowserJob.test.ts`](../tests/src/browser/BrowserJob.test.ts) — a `BrowserJob` over a real module Web Worker in Chromium: a reply that carries the job's own `id` but is not a well-formed envelope rejecting with the malformed-reply error and evicting its thread.
- [`tests/src/browser/BrowserThread.test.ts`](../tests/src/browser/BrowserThread.test.ts) — a `BrowserThread` over a real module Web Worker in Chromium: a given `name` reaching the `Worker` constructor, read back from inside the worker, and an empty options bag or an absent one leaving the worker name empty.
- [`tests/src/server/factories.test.ts`](../tests/src/server/factories.test.ts) —
  `createJSONQueueStore` over a real temp file: entries persist across store instances on
  the same path (a second store `load`s the first's work), a nested-object input survives
  the JSON round-trip, and a `remove` is reflected across a reopen; `createThread` resolving
  a live thread that clones its `workerData` across, spawning with that argument omitted, and
  latching the death of a script that comes online and then fails to resolve its module; plus a `createNodeWorker` round-trip smoke (a
  job over a real thread through the returned `QueueInterface`, then teardown), the `on`
  hooks wired at construction with a listener throw routed to `error`, and the option
  snapshot retained across jobs.
- [`tests/src/server/NodeWorker.test.ts`](../tests/src/server/NodeWorker.test.ts) —
  `createNodeWorker` and `NodeWorker` over real worker threads (no mocking): a round-trip and a
  batch over a small pool; the concurrency cap and the live-thread cap + idle reuse; a
  throwing handler rejecting with its error, and re-running under `retries`; explicit enqueue
  ids reaching the thread handler, retry attempts retaining one stable job id while using fresh
  correlation ids, and a real pre-populated `InMemoryQueueStore` restore retaining its stored id; a
  per-attempt `timeout` rejecting and terminating the uncooperative thread, with a later
  job served on a fresh thread; an in-flight signal abort and a thread crash each evicting their
  thread; `workerData` cloned through to the worker side (and a non-cloneable `workerData`
  surfacing a clear error, never a hang); a large array input + result round-trip; a broken
  worker script rejecting the job cleanly with the pool recovering across retries + a fresh
  worker; a matching-id malformed reply rejecting, evicting its tainted thread, and allowing a
  later job on a replacement; an already-aborted enqueue signal short-circuiting; a
  non-cloneable result rejecting without a hang and a later job on the same concurrency-1 worker
  succeeding; false and throwing `input` / `result` guards rejecting without wedging the worker;
  `destroy` with multiple threads mid-job terminating all; rapid enqueue/abort churn settling
  every job with no thread leak; and `destroy` terminating every thread so the process exits.
  The `grace` matrix through the pool: `createNodeWorker` reusing the thread after a signal
  abort and after a timeout answered within `grace`, replacing an uncooperative thread, and
  refusing an out-of-range `grace`; plus `NodeWorker` refusing a malformed options bag and
  building a working queue from a valid one.
- [`tests/src/server/Job.test.ts`](../tests/src/server/Job.test.ts) — one `Job` over a real
  worker thread: a dispatch onto a thread that already died rejecting from the latched death; a
  direct in-flight abort preserving the caller's exact reason object; a code-1 crash rejecting
  with the exact latched `NodeThread.death` and exit-code message. The `grace` matrix: a reply
  within `grace` keeping the thread alive and reused, an expired timer and a thread `exit` while
  draining terminating it, `grace: 0` terminating a cooperative thread at once, and an
  already-aborted dispatch leaving the thread alive. A consumer-supplied `NodeThread` whose job
  the abort rejects and whose `worker` it terminates while the implementer's own `alive` stays
  untouched; `messageerror` listener attachment and settlement cleanup; stray and foreign-id
  chatter ignored at the job's own id check while the correct reply still resolves; and option
  resolution — an `undefined` input carried through, a malformed options bag refused with
  `ContractError`, and an out-of-range `grace` refused with the `GRACE_LIMIT` text, whose
  named bounds `isQueueTimeout` accepts and refuses beyond.
- [`tests/src/server/Thread.test.ts`](../tests/src/server/Thread.test.ts) — `Thread` over a real
  worker thread: `ready` resolving the thread once it is online, `workerData` cloned from the
  options bag, an `undefined` `workerData` accepted, and a malformed options bag refused with
  `ContractError`.
- [`tests/src/server/handlers.test.ts`](../tests/src/server/handlers.test.ts) —
  `serveWorker` driven manually over a raw `node:worker_threads` thread (post a run/abort
  envelope, await the reply): reply correlation remaining distinct from the stable job id,
  missing / non-string job ids plus revoked proxies and throwing job getters invoking no handler
  and producing no reply, abort routing by correlation id when the stable job id differs, the
  success envelope, false and throwing input-guard
  rejection envelopes, a non-cloneable success falling back to a clone-safe error while a
  later job succeeds on the same thread, a handler-throw error envelope (a synchronous throw and an
  asynchronous rejection both reported as `{ ok: false }`), a `{ command: 'abort' }` firing the
  handler's signal, an abort for an unknown id
  being a no-op, an unknown message `command` and a malformed (no-`id`) message both
  ignored without crashing the thread, and object / array / null / boolean result shapes
  round-tripping through the `{ ok: true, value }` envelope; registration reading `input`
  then `handler` once across successive real jobs, failing before the handler read when the input
  getter throws, and the main-thread no-op reading neither option.
- The worker fixtures under
  [`tests/src/server/fixtures`](../tests/src/server/fixtures) (`double` / `fail` /
  `slow` / `bad-result` / `abortable` / `crash` / `identify` / `execution` / `identity` /
  `echo-data` / `sum` /
  `stray` / `malformed` / `throw-async` / `load-throw` / `echo` / `noncloneable-result` /
  `serve-options` / `graceful`) are
  real `.ts` worker scripts. The Vitest projects supply no type-stripping flag, so the
  `src:server` and `guides` suites load the fixtures through Node's unflagged type stripping
  and run on Node 22.18+ and Node 23.6+ — a narrower floor than the `>=22.12.0` engine range
  in `package.json`. Ordinary fixtures import `serveWorker` by
  relative-to-source path; `malformed` and `identity` speak the internal envelope protocol
  directly. `malformed` keeps a tainted thread alive after its invalid reply; `identity` observes
  the fresh correlation id and stable job id across a retry. Every fixture contains no diagnostic
  suppression and is included in the root TypeScript project while remaining outside test
  discovery (not a `*.test.ts`).

## See also

Read these guides next:

- [`queue.md`](queue.md) — the `Queue` engine a `Worker` composes (cooperative wake-park
  loop, retries, timeout, durability) — the `QueueStoreInterface` contract for
  `createJSONQueueStore` / the `store` option.
- [`pool.md`](pool.md) — the `Pool` engine a `Worker` composes (idle reuse, `max`
  backpressure, FIFO abort-able wait).
- [`contract.md`](contract.md) — the `Guard<T>` / shape vocabulary threaded through the
  structured-clone boundary (`input` / `result` on `createNodeWorker`).
- [`database.md`](database.md) — the storage layer `createJSONQueueStore` builds on.
- [`README.md`](README.md) — the guides index.
