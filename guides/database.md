# Database

> One typed database API for keyed rows, batches, fluent queries, cursors, and
> transactions, running unchanged over an in-memory map, a JSON file, SQLite, or
> IndexedDB.

A table is a contract. Declare a `tables` map of
[`ContractShape`](contract.md)s once, and the row type, write-time admission,
JSON-Schema introspection, and seed data all flow from that one
declaration — no separate schema, no annotations, no `as`.

The design stance is native first, under the rule Contract invariant 3 places. A backend
implements keyed read/write/insert/delete, each with a list overload that applies every row
or none, an ordered `scan`, and key listing, and declares through `plan` which part of each read its engine answers; the
core's engine runs only the residual. A backend without `plan` inherits the whole WHERE /
order / page / aggregate surface from that engine over `scan`.
So this is deliberately not an ORM and not a query abstraction layer: there is
no entity graph, no migration runner, and no raw-SQL escape hatch — only the
smallest cross-environment core that earns its keep.

Source: [`src/core`](../src/core), published through `@orkestrel/database`. The
persistent drivers ship alongside it: a trusted-mode SQLite driver in
[`src/server`](../src/server) (surfaced through `@orkestrel/database/server`)
with native querying, paging, counting, aggregation, transactions, and atomic migration,
and an IndexedDB driver in [`src/browser`](../src/browser)
(surfaced through `@orkestrel/database/browser`) whose plan answers one ranked access path
over the primary key or an index, with its order, page, and count — beside the I/O-free `InMemoryDriver` and the
file-persisted `JSONDriver`, whose reads the core answers over `scan`.

## Surface

Declare a `tables` shape map (keys are table names) once, and reach each
table — fully typed, no annotations — with `table(name)`.

### Create a database

Declares two tables, opens a memory-backed database over them, and runs a keyed write, a keyed read, and a fluent query:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(), // any DriverInterface — a persistent backend swaps in, same API
	tables: {
		users: { id: stringShape(), name: stringShape(), age: integerShape() },
		posts: { slug: stringShape(), title: stringShape() },
	},
	primary: { posts: 'slug' }, // non-`id` primary-key columns, per table
})

const users = db.table('users') // hold the handle; TableInterface<{ id; name; age }>

await users.set({ id: 'u1', name: 'Ada', age: 36 }) // admitted whole through the contract
await users.get('u1') // typed { id; name; age } | undefined — narrowed, never `as`
await users
	.query()
	.condition({ column: 'age', operator: 'from', values: [18], connector: 'and' })
	.order({ column: 'age', direction: 'descending' })
	.collect() // typed rows
```

Each `tables` value is a column map (a `column → shape` map) — a table row is
always an object, so the database wraps it in an `objectShape` for you; you
never write `objectShape` at the table level. The row type is `Infer` of
those columns, so `db.table('users')` is checked against the schema (a
typo'd column name or a wrong-typed write fails at compile time) and returns
a `TableInterface` typed by that row. That one declaration is the single
source of truth: it types the table, drives write admission,
produces the JSON Schema, and seeds fixtures.

### Factories

| Name                      | Kind     | Signature                                                                         | Summary                                                                                                                                |
| ------------------------- | -------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `createDatabase`          | function | `<const T extends TableMap>(options: DatabaseOptions<T>) => DatabaseInterface<T>` | Creates a database over a driver and a declared `tables` schema.                                                                       |
| `createInMemoryDriver`    | function | `() => DriverInterface`                                                           | Creates the in-memory reference `DriverInterface`.                                                                                     |
| `createJSONDriver`        | function | `(path: string) => DriverInterface`                                               | Creates a persistent JSON-file `DriverInterface` for a given path.                                                                     |
| `createSQLiteDriver`      | function | `(options: SQLiteDriverOptions) => SQLiteDriverInterface`                         | Creates a trusted-mode, server-native SQLite `SQLiteDriverInterface` for a database path, or for `:memory:` when explicitly requested. |
| `createIndexedDBDriver`   | function | `(name: string) => DriverInterface`                                               | Creates a persistent IndexedDB `DriverInterface` for a browser database name.                                                          |
| `createQuantileSketch`    | function | `(options?: QuantileSketchOptions) => QuantileSketchInterface`                    | Creates a bounded-memory DDSketch quantile estimator.                                                                                  |
| `createFrequencySketch`   | function | `(options?: FrequencySketchOptions) => FrequencySketchInterface`                  | Creates a bounded-capacity heavy-hitter frequency sketch with guaranteed error bounds.                                                 |
| `createCardinalitySketch` | function | `(options?: CardinalitySketchOptions) => CardinalitySketchInterface`              | Creates a HyperLogLog distinct-cardinality sketch with bounded byte register storage.                                                  |

### Classes

| Name                         | Kind  | Signature                                                                                                                                            | Summary                                                                                                                                                                           |
| ---------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Database`                   | class | `new <T extends TableMap = TableMap>(options: DatabaseOptions<T>) => DatabaseInterface<T>`                                                           | Exposes a typed view over one shared internal lifecycle and storage context.                                                                                                      |
| `DriverIterator`             | class | `new <T>(source: AsyncIterator<T>, guard: () => void) => AsyncIterableIterator<T>`                                                                   | Forms the internal continuation boundary for a root driver async iterator.                                                                                                        |
| `ScopedStorage`              | class | `new (source: StorageInterface, guard: () => void) => StorageInterface`                                                                              | Forms the lifetime boundary of a driver's scoped storage: each member runs the guard, then forwards to the storage it wraps.                                                      |
| `StorageJournal`             | class | `new (source: StorageInterface) => StorageJournalInterface`                                                                                          | Records the prior row of each key a scope writes or deletes, on its first touch, and restores those keys on request — the transaction floor for a driver without `transaction`.   |
| `InMemoryDriver`             | class | `new () => VersionedDriverInterface`                                                                                                                 | Implements the reference `VersionedDriverInterface` — nested maps, no I/O.                                                                                                        |
| `JSONDriver`                 | class | `new (path: string) => DriverInterface`                                                                                                              | Implements a persistent `DriverInterface` backed by a single JSON file — the reference `InMemoryDriver` plus file load / flush.                                                   |
| `SQLiteDriver`               | class | `new (options: SQLiteDriverOptions) => SQLiteDriverInterface`                                                                                        | Implements the `SQLiteDriverInterface` over SQLite — the server-native, trusted-mode backend built on the published `@orkestrel/sqlite` synchronous wrapper.                      |
| `IndexedDBDriver`            | class | `new (name: string) => DriverInterface`                                                                                                              | Implements the `DriverInterface` over IndexedDB — the persistent browser backend, built on the published `@orkestrel/indexeddb` wrapper.                                          |
| `IndexedDBBatchIterator`     | class | `new (read: (position: AccessPosition \| undefined, size: number) => Promise<AccessBatch>, limit?: number) => AsyncIterableIterator<readonly Row[]>` | Iterates the batches of one stream, each read by its own call, past the position the previous batch reports, up to a total row limit.                                             |
| `StreamPage`                 | class | `new (offset: number) => StreamPageInterface`                                                                                                        | Tracks the matching-row position of one streaming page.                                                                                                                           |
| `JSONTransaction`            | class | `new (memory: VersionedDriverInterface, options: JSONTransactionOptions) => JSONTransactionInterface`                                                | Owns the isolated memory store and schema of one JSON transaction.                                                                                                                |
| `SQLiteTransaction`          | class | `new (options: SQLiteTransactionOptions) => SQLiteTransactionInterface`                                                                              | Owns the candidate schema and table identities of one SQLite transaction.                                                                                                         |
| `SQLiteConnection`           | class | `new (database: SQLiteDatabaseInterface) => SQLiteConnectionInterface`                                                                               | Owns one open SQLite connection of the SQLite driver and the prepared statements it reuses, keyed by SQL text and bounded by `STATEMENT_LIMIT` with least-recently-used eviction. |
| `DatabaseContext`            | class | `new (options: DatabaseOptions) => DatabaseContextInterface`                                                                                         | Owns the internal shared state behind every typed view of one database.                                                                                                           |
| `DatabaseTransaction`        | class | `new <T extends TableMap = TableMap>(driver: StorageInterface, options: DatabaseTransactionOptions<T>) => DatabaseTransactionInterface<T>`           | Binds a table-only database view to one driver transaction scope.                                                                                                                 |
| `Table`                      | class | `new <T = Row>(options: TableHandleOptions<T>) => TableInterface<T>`                                                                                 | Exposes typed keyed CRUD plus fluent query and cursor access over a driver.                                                                                                       |
| `Query`                      | class | `new <T = Row>(table: TableInterface<T>, options: QueryOptions<T>) => QueryInterface<T>`                                                             | Builds a read against one table through a fluent chain.                                                                                                                           |
| `Cursor`                     | class | `new <T = Row>(keys: readonly Key[], options: CursorOptions<T>) => CursorInterface<T>`                                                               | Walks a table's rows forward for bulk in-place mutation.                                                                                                                          |
| `ScopedIterator`             | class | `new <T>(source: AsyncIterable<T>, options: ScopedIteratorOptions) => ScopedIteratorInterface<T>`                                                    | Forms the internal continuation admission boundary for one scoped async iterable.                                                                                                 |
| `TransactionScope`           | class | `new () => TransactionScopeInterface`                                                                                                                | Forms the internal lifetime boundary for one database transaction callback.                                                                                                       |
| `OrderedPage`                | class | `new (options: OrderedPageOptions) => OrderedPageInterface`                                                                                          | Keeps one ordered page as rows arrive, holding at most `offset + limit` rows.                                                                                                     |
| `StreamAggregate`            | class | `new (aggregate: Aggregate) => StreamAggregateInterface`                                                                                             | Folds one aggregate over rows as they arrive, holding no row.                                                                                                                     |
| `QuantileSketch`             | class | `new (options?: QuantileSketchOptions) => QuantileSketchInterface`                                                                                   | Estimates streaming quantiles with guaranteed relative accuracy over bounded memory.                                                                                              |
| `FrequencySketch`            | class | `new (options?: FrequencySketchOptions) => FrequencySketchInterface`                                                                                 | Tracks approximate top-k heavy hitters in bounded memory with exact additive error bounds.                                                                                        |
| `CardinalitySketch`          | class | `new (options?: CardinalitySketchOptions) => CardinalitySketchInterface`                                                                             | Estimates streaming distinct cardinality in bounded memory using HyperLogLog.                                                                                                     |
| `IndexedDBMigrationIterator` | class | `new (store: IndexedDBTransactionStoreInterface) => IndexedDBMigrationIteratorInterface`                                                             | Advances a migration-owned transaction cursor only when its next row is requested.                                                                                                |

### Server

| Name                     | Kind     | Signature                                                                             | Summary                                                                                                                                                                                                               |
| ------------------------ | -------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `METADATA_TABLE`         | const    | `"_metadata"`                                                                         | Names the reserved metadata table the `SQLiteDriver` creates on `open` to persist its stamped `DriverMetadata` (`version` + declared schema JSON) — the SQLite realization of the `metadata` / `stamp` driver hooks.  |
| `PRAGMA_NAMES`           | const    | `readonly string[]`                                                                   | Lists the PRAGMA names the `SQLiteDriver` admits in its `pragmas` option, each matched exactly; it refuses every other name, because one can change a read result the planner assumes.                                |
| `STATEMENT_LIMIT`        | const    | `256`                                                                                 | Bounds the prepared statements one `SQLiteConnection` keeps, evicting the least recently used past it.                                                                                                                |
| `validatePragmas`        | function | `(pragmas: Readonly<Record<string, string \| number>> \| undefined) => void`          | Validates the `pragmas` option of the SQLite driver: each name must pass `isPragmaName` and be one of `PRAGMA_NAMES`, matched exactly, and each value must pass `isPragmaValue`.                                      |
| `planSQLiteQuery`        | function | `(input: ReadInput, schema: TableSchema) => ReadPlan`                                 | Splits a read into the part SQLite answers natively and the residual the core runs — the SQLite driver's `plan`.                                                                                                      |
| `matchesSQLiteCondition` | function | `(condition: Condition, schema: TableSchema) => boolean`                              | Reports whether SQLite answers one `Condition` with the core engine's meaning.                                                                                                                                        |
| `matchesSQLitePrefilter` | function | `(condition: Condition, schema: TableSchema) => boolean`                              | Reports whether SQLite applies a superset form of one `Condition` that the core then rechecks: `equals`, `not`, `any`, or `none` on a nested path under a declared `json` head, with scalar operands.                 |
| `findSQLiteColumn`       | function | `(path: FieldPath, schema: TableSchema) => ColumnSchema \| undefined`                 | Resolves the declared column a field path names when SQLite answers it natively: a flat path to a declared `text`, `integer`, `real`, or `boolean` column.                                                            |
| `matchesPrimaryPin`      | function | `(conditions: readonly Condition[], schema: TableSchema) => boolean`                  | Reports whether a WHERE fold pins its column references: every connector is `and` and one condition is `any` on the primary key.                                                                                      |
| `computeSuccessor`       | function | `(prefix: string) => string \| undefined`                                             | Computes the least text above every text that starts with a prefix, in code-point order — the exclusive upper bound of the `starts` range.                                                                            |
| `matchesDeclaredStorage` | function | `(value: unknown, storage: ColumnStorage) => boolean`                                 | Reports whether an operand has the storage class a declared column stores, so a bound operand compares as the stored values do.                                                                                       |
| `extractValues`          | function | `(row: SQLiteRow, names: readonly string[], table: string) => readonly SQLiteValue[]` | Extracts a stored row's values in a declared positional order.                                                                                                                                                        |
| `deriveSQLiteIndexName`  | function | `(table: string, columns: readonly string[]) => string`                               | Builds a collision-free SQL index name for a table + column-group index — shared by the compiler module's `schemaToIndexes` and `stepToSQL`, so a plan-built index name always matches one `open` would have created. |

### SQL compilation

Pure, server-only functions that turn a core `QueryInput` / `TableSchema` into
parameterized SQL text — the native-query payoff for a SQLite-backed driver.
None of these import a SQLite package; they speak strings and values only.

| Name                    | Kind     | Signature                                                                                                                       | Summary                                                                                                                                                    |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inferValueStorage`     | function | `(value: unknown) => ColumnStorage`                                                                                             | Reads the storage type a nested (`json_extract`) operand encodes as from its runtime value, never as `json`.                                               |
| `inferSentinelType`     | function | `(storage: ColumnStorage \| undefined) => 'blob' \| 'text'`                                                                     | Reads the SQLite storage class of the sentinel a column that is both optional and nullable stores for explicit `null`.                                     |
| `compileJSONTypeSQL`    | function | `(path: readonly string[]) => string`                                                                                           | Compiles a nested `FieldPath` to the SQL expression that reads the JSON type at the path, through `compileJSONAccessSQL`.                                  |
| `compileConditionSQL`   | function | `(condition: Condition, schema: TableSchema, pinned?: boolean) => CompiledSQL`                                                  | Compiles one condition to its SQL fragment and the parameters it binds, with the core engine's meaning under SQL's three-valued `NULL` logic.              |
| `compileNestedSQL`      | function | `(condition: Condition) => CompiledSQL`                                                                                         | Compiles an `equals`, `not`, `any`, or `none` condition on a nested path to a form that tests the JSON type the path holds beside its value.               |
| `compileWhereSQL`       | function | `(conditions: readonly Condition[], schema: TableSchema) => CompiledSQL`                                                        | Folds the conditions into one WHERE clause, parenthesizing progressively left-to-right so the grouping matches the engine's `matchesQuery` fold.           |
| `compileOrderSQL`       | function | `(order: readonly Order[] \| undefined, schema: TableSchema, pinned?: boolean) => string`                                       | Compiles the ORDER BY clause from the order terms, ending with the primary key in the direction of the final term.                                         |
| `compilePageSQL`        | function | `(limit: number \| undefined, offset: number \| undefined) => CompiledSQL`                                                      | Compiles the LIMIT / OFFSET clause.                                                                                                                        |
| `compileQuerySQL`       | function | `(input: QueryInput \| undefined, schema: TableSchema) => CompiledSQL`                                                          | Compiles a `QueryInput` into the SQL clause that follows a table name, with its bound parameters in clause order.                                          |
| `compileInsertSQL`      | function | `(schema: TableSchema, replace: boolean) => string`                                                                             | Compiles the statement that inserts one row of a table, binding one parameter per declared column in schema order.                                         |
| `quoteIdentifier`       | function | `(identifier: string) => string`                                                                                                | Quotes a SQL identifier (a table or column name) so any characters are literal.                                                                            |
| `compileFieldSQL`       | function | `(path: FieldPath) => string`                                                                                                   | Compiles a `FieldPath` to the SQL expression that reads it.                                                                                                |
| `compileJSONPathSQL`    | function | `(keys: readonly string[]) => string`                                                                                           | Compiles the keys of a nested path to a SQL string literal holding its JSON path, each key a quoted label.                                                 |
| `compileJSONAccessSQL`  | function | `(path: readonly string[]) => string`                                                                                           | Compiles the arguments a JSON function reads a nested path through: the head column, read only when it holds text, and the path's quoted labels.           |
| `compileColumnSQL`      | function | `(storage: ColumnStorage) => string`                                                                                            | Maps a portable `ColumnStorage` to its SQLite column type.                                                                                                 |
| `compileAggregateSQL`   | function | `(operation: AggregateOperation, column: FieldPath) => string`                                                                  | Compiles an `AggregateOperation` over a `FieldPath`.                                                                                                       |
| `matchesSQLiteAffinity` | function | `(declared: unknown, storage: ColumnStorage) => boolean`                                                                        | Checks a declared SQLite type against a portable storage affinity.                                                                                         |
| `matchesAbsentPath`     | function | `(error: unknown) => boolean`                                                                                                   | Reports whether a caught filesystem error says that nothing is there to read.                                                                              |
| `encodeValue`           | function | `(value: unknown, column: ColumnSchema) => SQLiteValue`                                                                         | Encodes a JS value to its stored `SQLiteValue` for a declared column.                                                                                      |
| `decodeValue`           | function | `(value: SQLiteValue, column: ColumnSchema, context?: Readonly<Record<string, unknown>>) => unknown`                            | Decodes a stored `SQLiteValue` back to its JS value for a declared column — the exact inverse of `encodeValue`.                                            |
| `encodeRow`             | function | `(row: Row, schema: TableSchema) => SQLiteRow`                                                                                  | Encodes a whole `Row` to a `SQLiteRow` by its table's schema.                                                                                              |
| `decodeRow`             | function | `(row: SQLiteRow, schema: TableSchema) => Row`                                                                                  | Decodes a stored `SQLiteRow` back to a `Row` by its table's schema.                                                                                        |
| `schemaToTable`         | function | `(schema: TableSchema) => string`                                                                                               | Projects a `TableSchema` to its `CREATE TABLE IF NOT EXISTS` statement.                                                                                    |
| `schemaToIndexes`       | function | `(schema: TableSchema) => readonly string[]`                                                                                    | Projects a `TableSchema` to its declared SQLite indexes.                                                                                                   |
| `stepToSQL`             | function | `(step: MigrationStep) => readonly string[]`                                                                                    | Projects one `MigrationStep` to SQLite DDL.                                                                                                                |
| `compileBoundSQL`       | function | `(sql: string, values: readonly unknown[], nested: boolean, declared: ColumnSchema \| undefined) => CompiledSQL`                | Encodes condition operands for a SQL fragment using their declared or inferred storage.                                                                    |
| `compileListSQL`        | function | `(head: string, tail: string, values: readonly unknown[], nested: boolean, declared: ColumnSchema \| undefined) => CompiledSQL` | Compiles a membership list as one bound JSON parameter read through `json_each`, or as one parameter per operand when an encoded operand has no JSON form. |
| `compileGuardedSQL`     | function | `(fragment: string, guard: string) => string`                                                                                   | Parenthesizes a fragment when a guard term joins it, and leaves a bare fragment bare.                                                                      |
| `compileJoinedSQL`      | function | `(parts: readonly CompiledSQL[], connective: string, empty: string) => CompiledSQL`                                             | Joins SQL fragments with one connective, parenthesizing two or more, and returns a constant for none.                                                      |

### Browser

Pure functions behind the IndexedDB driver's planner: it ranks the access paths a read's
conditions admit, keeps the one it picks native with the order and page that path serves,
and leaves the rest to the core engine.

| Name                       | Kind     | Signature                                                                                                                                    | Summary                                                                                                                                                                                              |
| -------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conditionToRange`         | function | `(condition: Condition) => IDBKeyRange \| undefined`                                                                                         | Translates one `Condition` to the `IDBKeyRange` it maps to, when its operator is one of the exact key comparisons over scalar operands; otherwise returns `undefined`.                               |
| `planIndexedDBQuery`       | function | `(input: ReadInput, schema: TableSchema, available: readonly string[]) => ReadPlan`                                                          | Splits a read into the part IndexedDB answers natively and the residual the core runs — the IndexedDB driver's `plan`.                                                                               |
| `findAccessPlan`           | function | `(input: ReadInput, schema: TableSchema, available: readonly string[]) => AccessPlan`                                                        | Finds the one access path an IndexedDB read takes.                                                                                                                                                   |
| `deriveConditionPlan`      | function | `(condition: Condition, schema: TableSchema, available: readonly string[]) => AccessPlan \| undefined`                                       | Derives the access path one condition admits on the primary key or on a single-column index, or `undefined` when it admits none.                                                                     |
| `deriveCompoundPlan`       | function | `(conditions: readonly Condition[], index: readonly string[], schema: TableSchema, available: readonly string[]) => AccessPlan \| undefined` | Derives the access path a compound index admits for a read's conditions, or `undefined` when it admits none.                                                                                         |
| `deriveOrderPlan`          | function | `(order: readonly Order[] \| undefined, schema: TableSchema, available: readonly string[]) => AccessPlan \| undefined`                       | Derives the access path an order alone admits: the index whose columns are the order's columns, read in one direction, or `undefined` when no such index serves it.                                  |
| `rankAccessPlan`           | function | `(plan: AccessPlan) => number`                                                                                                               | Ranks an access path by the rule `findAccessPlan` reads: a lower rank wins.                                                                                                                          |
| `buildCompoundRange`       | function | `(values: readonly Key[], condition?: Condition) => IDBKeyRange \| undefined`                                                                | Builds the key range over a compound index's array keys that binds its leading columns to `values` and, when given, its next column to a range condition.                                            |
| `matchesAccessOrder`       | function | `(plan: AccessPlan, order: readonly Order[], primary: string) => boolean`                                                                    | Checks whether an access path reads its rows in an order, ties broken by primary key in the order's direction.                                                                                       |
| `matchesKeyList`           | function | `(plan: AccessPlan, order: readonly Order[] \| undefined, primary: string) => boolean`                                                       | Checks whether a read lists the primary keys of its access path and sorts them, rather than walking its source in order.                                                                             |
| `resolveCount`             | function | `(count: number \| undefined) => number \| undefined`                                                                                        | Resolves the count a native `getAll`, `getAllKeys`, or `advance` call takes for a row count.                                                                                                         |
| `narrowRange`              | function | `(range: IDBKeyRange \| undefined, key: IDBValidKey, direction: IDBCursorDirection, open: boolean) => IDBKeyRange \| undefined`              | Narrows a key range to the keys past one key in a cursor direction, for a stream that resumes after the final key of its last batch.                                                                 |
| `readIndexNames`           | function | `(database: IDBDatabase, stores: readonly string[]) => ReadonlyMap<string, readonly string[]>`                                               | Reads the index names each listed store of a connected database holds, in one readonly transaction.                                                                                                  |
| `INDEXABLE_STORAGE`        | const    | `readonly ColumnStorage[]`                                                                                                                   | Lists the declared `ColumnStorage`s that are valid, orderable IndexedDB keys.                                                                                                                        |
| `METADATA_STORE`           | const    | `"__metadata__"`                                                                                                                             | Names the reserved out-of-line store `__metadata__` the `IndexedDBDriver` stamps its `DriverMetadata` into.                                                                                          |
| `STREAM_BATCH_SIZE`        | const    | `500`                                                                                                                                        | Holds the number of rows the `IndexedDBDriver` reads per batch when it streams.                                                                                                                      |
| `COUNT_LIMIT`              | const    | `4294967295`                                                                                                                                 | Holds the largest count IndexedDB's `getAll`, `getAllKeys`, and cursor `advance` accept: the Web IDL `unsigned long` maximum, past which the engine refuses the call with a `TypeError`.             |
| `mapIndexedDBError`        | function | `(error: IndexedDBError) => DatabaseError`                                                                                                   | Maps a backend `IndexedDBError` to the portable `DatabaseError` taxonomy — the default mapping used everywhere except inside `migrate()`.                                                            |
| `mapMigrationError`        | function | `(error: IndexedDBError) => DatabaseError`                                                                                                   | Maps a backend `IndexedDBError` to the portable `DatabaseError` taxonomy for use inside `migrate()` — the one context where `UPGRADE` means the migration itself failed, not a generic driver fault. |
| `deriveIndexedDBIndexName` | function | `(columns: readonly string[]) => string`                                                                                                     | Derives an IndexedDB index name for a declared column group — a bare column name for a single-column index, a deterministic collision-free encoding for a compound one.                              |
| `schemaToStore`            | function | `(schema: TableSchema) => StoreDefinition`                                                                                                   | Projects a table schema into the IndexedDB wrapper's store definition.                                                                                                                               |

### Errors

| Name              | Kind     | Signature                                                                                                      | Summary                                               |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `DatabaseError`   | class    | `new (code: DatabaseErrorCode, message: string, context?: Readonly<Record<string, unknown>>) => DatabaseError` | Represents an error thrown by the database layer.     |
| `isDatabaseError` | function | `(value: unknown) => value is DatabaseError`                                                                   | Narrows an unknown caught value to a `DatabaseError`. |

The constructor installs an own, non-enumerable, non-writable
`Symbol.for('@orkestrel/database.DatabaseError')` property whose value is the
error itself. `isDatabaseError` accepts branded subclasses across package copies
and ESM/CJS entries without requiring an exact `name`. It validates the declared
code and optional context, and refuses unbranded look-alikes, transparent proxies,
and plain objects carrying only the brand. When the context carries a `faults`
member, as a `VALIDATION` refusal from `Table` does, the guard requires a list
whose every entry passes Contract's `isAuditFault` function.

### Query engine

The portable semantics every backend shares — pure, total functions the
driver never re-implements.

| Name                   | Kind     | Signature                                                                                                                                   | Summary                                                                                                                                                                |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compareValues`        | function | `(left: unknown, right: unknown) => number`                                                                                                 | Compares two arbitrary values under one total order — the comparator behind sorting and the range operators.                                                           |
| `matchesCondition`     | function | `(row: Row, condition: Condition, scalars?: ReadonlySet<unknown>) => boolean`                                                               | Evaluates one `Condition` against a row — the per-operator predicate.                                                                                                  |
| `matchesQuery`         | function | `(row: Row, conditions: readonly Condition[], scalars?: ReadonlyArray<ReadonlySet<unknown>>) => boolean`                                    | Folds a row through a list of conditions, joining each by its connector.                                                                                               |
| `extractOrderKeys`     | function | `(row: Row, order: readonly Order[]) => readonly unknown[]`                                                                                 | Extracts the values an ordering specification compares from one row, one per term.                                                                                     |
| `compareOrderKeys`     | function | `(left: readonly unknown[], right: readonly unknown[], order: readonly Order[]) => number`                                                  | Compares two rows' order keys under an ordering specification.                                                                                                         |
| `sortRows`             | function | `(rows: readonly Row[], order: readonly Order[]) => readonly Row[]`                                                                         | Sorts rows by an ordering specification, leaving the input untouched.                                                                                                  |
| `applyQuery`           | function | `(rows: readonly Row[], input?: QueryInput) => readonly Row[]`                                                                              | Applies a `QueryInput` to rows — filter, then sort, then page.                                                                                                         |
| `validatePage`         | function | `(input?: QueryInput) => void`                                                                                                              | Validates the paging fields of a portable query.                                                                                                                       |
| `buildBatch`           | function | `(keys: Key \| readonly Key[], rows: Row \| readonly Row[]) => ReadonlyArray<readonly [Key, Row]>`                                          | Assembles the entries of a storage write from its keys and rows, one row per key.                                                                                      |
| `computeRemoved`       | function | `(keys: readonly unknown[], existed: readonly boolean[]) => readonly boolean[]`                                                             | Computes what a batch delete reports per key: true for the first occurrence of a key that held a row, and false for a miss and for every repeat of a key.              |
| `computeFirstIndexes`  | function | `(keys: readonly unknown[]) => ReadonlyMap<unknown, number>`                                                                                | Computes the position of each key's first occurrence in a batch.                                                                                                       |
| `applyKeys`            | function | `(keys: Key \| readonly Key[], operation: (keys: readonly Key[]) => Promise<readonly boolean[]>) => Promise<boolean \| readonly boolean[]>` | Applies a keyed operation that takes a key list to a single key or a key list, and answers in the form the call took.                                                  |
| `computeAggregate`     | function | `(rows: readonly unknown[], operation: AggregateOperation, column: FieldPath) => number \| undefined`                                       | Computes an aggregate over a column across rows.                                                                                                                       |
| `extractKey`           | function | `(row: Row, column: string) => Key \| undefined`                                                                                            | Reads a row's primary key from a column, when it is a usable `Key`.                                                                                                    |
| `bindRowKey`           | function | `(row: Row, primary: string, key: Key) => Row`                                                                                              | Returns a fresh row whose primary column is authoritatively bound to its storage key.                                                                                  |
| `shapeToColumnSchema`  | function | `(name: string, shape: ContractShape) => ColumnSchema`                                                                                      | Projects one contract shape into a portable column schema.                                                                                                             |
| `findColumn`           | function | `(name: string, schema: TableSchema) => ColumnSchema \| undefined`                                                                          | Reads one flat column's declaration out of a table schema.                                                                                                             |
| `resolvePrimary`       | function | `(primary: PrimaryMap, name: string) => string`                                                                                             | Resolves the primary-key column one table keys its rows by.                                                                                                            |
| `requireColumns`       | function | `(<T extends TableMap, K extends keyof T & string>(tables: T, name: K) => T[K]) & ((tables: TableMap, name: string) => ColumnMap)`          | Requires one declared table's columns out of a table map.                                                                                                              |
| `shapeToColumnStorage` | function | `(shape: ContractShape) => ColumnStorage`                                                                                                   | Maps a column's `ContractShape` to its portable `ColumnStorage` — the value a `TableSchema` carries so a native backend can declare a real column.                     |
| `filterRows`           | function | `(rows: readonly Row[], conditions: readonly Condition[]) => readonly Row[]`                                                                | Filters rows by a list of conditions — the shared basis for a table's count and aggregate paths (no sort/page, unlike `applyQuery`).                                   |
| `equalsValue`          | function | `(left: unknown, right: unknown) => boolean`                                                                                                | Compares two values structurally by SameValueZero leaves — the comparator behind conformance checks and any test/fixture that needs "same data", not "same reference". |
| `collectScalars`       | function | `(values: readonly unknown[]) => ReadonlySet<unknown>`                                                                                      | Collects the scalar operands of a membership list into one set.                                                                                                        |
| `matchesListed`        | function | `(value: unknown, values: readonly unknown[], scalars?: ReadonlySet<unknown>) => boolean`                                                   | Checks whether a value equals one operand of a membership list.                                                                                                        |
| `prepareScalars`       | function | `(conditions: readonly Condition[]) => ReadonlyArray<ReadonlySet<unknown>>`                                                                 | Collects one scalar set per condition, by position — the `scalars` argument of `matchesQuery`.                                                                         |
| `normalizeReadInput`   | function | `(input: ReadInput) => ReadInput`                                                                                                           | Drops each clause a read does not hold, so an absent clause is an absent key.                                                                                          |
| `planRead`             | function | `(storage: StorageInterface, table: string, input: ReadInput) => ReadPlan`                                                                  | Asks a storage for its plan of a read, with the read normalized first.                                                                                                 |
| `streamPlannedRows`    | function | `(storage: StorageInterface, table: string, native: ReadInput, residual: ReadInput, step?: () => Promise<void>) => AsyncIterable<Row>`      | Streams the native side of a plan and applies residual conditions and a residual page, stopping at `offset + limit` matches — step 3 of the read procedure.            |

For `minimum` and `maximum`, `computeAggregate` compares each numeric value
with a scalar `Math.min` or `Math.max` call. The helper never passes a
row-sized argument list.

### Query door

Every read of a table passes this door before any driver call: the shape-derived guard of
`queryInputContract`, then a pass over the table's columns; see [The query door](#the-query-door)
for each refusal.

| Name                       | Kind     | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Summary                                                                                                                                                  |
| -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queryInputShape`          | const    | `import("@orkestrel/contract").ObjectShape<{ conditions: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").ObjectShape<{ column: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").StringShape, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>]>; operator: import("@orkestrel/contract").LiteralShape<readonly ["absent", "present"]>; values: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").RawShape>; connector: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").LiteralShape<readonly ["and", "or"]>>; }, boolean \| import("@orkestrel/contract").ContractShape>, import("@orkestrel/contract").ObjectShape<{ column: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").StringShape, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>]>; operator: import("@orkestrel/contract").LiteralShape<readonly ["equals", "not", "above", "below", "from", "to"]>; values: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").RawShape>; connector: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").LiteralShape<readonly ["and", "or"]>>; }, boolean \| import("@orkestrel/contract").ContractShape>, import("@orkestrel/contract").ObjectShape<{ column: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").StringShape, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>]>; operator: import("@orkestrel/contract").LiteralShape<readonly ["like", "glob", "starts", "ends"]>; values: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>; connector: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").LiteralShape<readonly ["and", "or"]>>; }, boolean \| import("@orkestrel/contract").ContractShape>, import("@orkestrel/contract").ObjectShape<{ column: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").StringShape, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>]>; operator: import("@orkestrel/contract").LiteralShape<readonly ["between"]>; values: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").RawShape>; connector: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").LiteralShape<readonly ["and", "or"]>>; }, boolean \| import("@orkestrel/contract").ContractShape>, import("@orkestrel/contract").ObjectShape<{ column: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").StringShape, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>]>; operator: import("@orkestrel/contract").LiteralShape<readonly ["any", "none"]>; values: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").RawShape>; connector: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").LiteralShape<readonly ["and", "or"]>>; }, boolean \| import("@orkestrel/contract").ContractShape>]>>>; order: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ column: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").StringShape, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>]>; direction: import("@orkestrel/contract").LiteralShape<readonly ["ascending", "descending"]>; }, boolean \| import("@orkestrel/contract").ContractShape>>>; limit: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; offset: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; }, false>` | Declares a portable read, `QueryInput`, as a closed contract shape.                                                                                      |
| `queryInputContract`       | const    | `ContractInterface<QueryInput>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Holds the compiled contract of a portable read, which a table admits every read through.                                                                 |
| `maskUndefinedOperands`    | function | `(input: unknown) => unknown`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Copies a read so that each `undefined` operand of `equals`, `not`, `any`, and `none` reads `null`, the form `queryInputShape` declares.                  |
| `restoreUndefinedOperands` | function | `(masked: QueryInput, source: unknown) => QueryInput`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Puts back the operands of a read whose masked form `maskUndefinedOperands` built and the query contract admitted.                                        |
| `matchesIllFormedText`     | function | `(value: unknown) => boolean`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Checks whether a value is a string holding a lone surrogate, which has no UTF-8 form.                                                                    |
| `extractColumnHead`        | function | `(column: unknown) => string \| undefined`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Extracts the leading column a column reference names: a column name, or the first key of a non-empty list of keys.                                       |
| `scanAggregateFaults`      | function | `(aggregate: unknown, columns: ReadonlyMap<string, ColumnSchema>) => readonly AuditFault[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Finds the faults of an aggregate: an operation outside `AGGREGATE_OPERATIONS`, and a column that is no column reference or that the table does not hold. |
| `cloneQueryInput`          | function | `(value: unknown) => unknown`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Copies a read a table is about to admit, so a change its caller makes after admission never reaches the read.                                            |
| `cloneQueryPart`           | function | `(value: unknown) => unknown`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Copies one condition or ordering term of a read, with its list of keys and its operand list, reading each member once.                                   |
| `scanQueryFaults`          | function | `(input: unknown, columns: ReadonlyMap<string, ColumnSchema>, refused?: readonly AuditFault[]) => readonly AuditFault[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Finds what a read asks of a table's columns that they do not hold — the schema facts a shape cannot state.                                               |
| `scanConditionFaults`      | function | `(condition: unknown, path: readonly string[], columns: ReadonlyMap<string, ColumnSchema>) => readonly AuditFault[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Finds what one condition asks of a table's columns that they do not hold, under the rules `scanQueryFaults` states.                                      |
| `scanColumnFaults`         | function | `(column: unknown, path: readonly string[], columns: ReadonlyMap<string, ColumnSchema>) => readonly AuditFault[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Finds the fault of a column reference: an undeclared leading column, or a nested path under a column that is not `json`.                                 |
| `scanOperandFaults`        | function | `(value: unknown, path: readonly string[], column: ColumnSchema \| undefined, nullish: boolean) => readonly AuditFault[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Finds the fault of one operand against its column's storage class.                                                                                       |
| `findIllFormedColumn`      | function | `(row: Row, columns: ReadonlyMap<string, ColumnSchema>) => string \| undefined`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Finds the first `text` column of a row whose string is not well-formed UTF-16.                                                                           |
| `collectColumns`           | function | `(columns: ColumnMap) => ReadonlyMap<string, ColumnSchema>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Collects a table's column map into each column's portable schema, by name, in declaration order.                                                         |

### Definition shapes

Contract shapes and the compiled contract for config-only `DatabaseDefinition` blueprints.

| Name                         | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Summary                                                                                                                                                        |
| ---------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `columnPrimitiveShape`       | const | `import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Describes a `ColumnPrimitive` literal — the leaf `columnSpecShape` wraps.                                                                                      |
| `columnSpecShape`            | const | `import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>, import("@orkestrel/contract").ObjectShape<{ primitive: import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>; optional: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>]>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Describes a `ColumnSpec` — a bare `columnPrimitiveShape`, or `{ primitive, optional }`.                                                                        |
| `tableSpecShape`             | const | `import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").ObjectShape<{ columns: import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>, import("@orkestrel/contract").ObjectShape<{ primitive: import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>; optional: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>]>>; }, false>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Describes a `TableSpec` — table name to `{ columns }`, each column a `columnSpecShape`.                                                                        |
| `primaryShape`               | const | `import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").StringShape>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Describes a `DatabaseDefinition`'s `primary` map — table name to its primary-key column.                                                                       |
| `indexesShape`               | const | `import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Describes a `DatabaseDefinition`'s `indexes` map — table name to its index column groups.                                                                      |
| `databaseDefinitionShape`    | const | `import("@orkestrel/contract").ObjectShape<{ id: import("@orkestrel/contract").StringShape; driver: import("@orkestrel/contract").StringShape; tables: import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").ObjectShape<{ columns: import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>, import("@orkestrel/contract").ObjectShape<{ primitive: import("@orkestrel/contract").LiteralShape<readonly ["string", "integer", "number", "boolean"]>; optional: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").BooleanShape>; }, false>]>>; }, false>>; primary: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").StringShape>>; indexes: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>>>>; version: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").NumberShape>; }, false>` | Describes a `DatabaseDefinition` exactly: an `id`, a `driver`, and a `tableSpecShape`, with optional `primary`, `indexes`, and `version` schema configuration. |
| `databaseDefinitionContract` | const | `ContractInterface<DatabaseDefinition>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Holds the compiled contract of a `DatabaseDefinition`, which validates config-only database definitions.                                                       |

### Recording

The rows-read instrument: a recorder wraps a real driver and counts the keys each storage call
addresses and the rows it returns or yields. A call log records calls; this counts rows too.

| Name                 | Kind     | Signature                                                                                                                     | Summary                                                                                                                                                                                         |
| -------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StorageRecorder`    | class    | `new (source: DriverInterface) => StorageRecorderInterface`                                                                   | Wraps a driver and records the keys each storage member addresses and the rows it returns or yields, inside a transaction scope too — the rows-read instrument of a native-first reading.       |
| `RecordedStorage`    | class    | `new (source: StorageInterface, record: (member: StorageMember, keys: number, rows: StreamPage) => void) => StorageInterface` | Forwards each required member of a storage in the form it received and reports each call when it is invoked: the member, the keys it addresses, and a counter of the rows it returns or yields. |
| `tallyCalls`         | function | `(calls: readonly StorageCall[], member: StorageMember) => StorageTally`                                                      | Totals the calls, addressed keys, and returned rows of one member across recorded calls.                                                                                                        |
| `streamRecordedRows` | function | `(source: AsyncIterable<Row>, rows: StreamPageInterface) => AsyncIterable<Row>`                                               | Yields a source's rows, counting each row on a counter as its consumer pulls it.                                                                                                                |

### Abort

| Name         | Kind     | Signature                                    | Summary                                                                                                                   |
| ------------ | -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `checkAbort` | function | `(signal: AbortSignal \| undefined) => void` | Throws when an `AbortSignal` has fired — the shared abort gate checked at operation boundaries and between streamed rows. |

### Migrations

Caller-driven schema migration — a pure structural diff plus a pure row
transform. Versioning drivers persist reconciliation metadata through the paired
`metadata` / `stamp` hooks.

| Name                     | Kind     | Signature                                                                                                       | Summary                                                                         |
| ------------------------ | -------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `planMigration`          | function | `(deployed: readonly TableSchema[], declared: readonly TableSchema[], from?: number, to?: number) => Migration` | Diffs a deployed and a declared table set structurally into a `Migration` plan. |
| `migrateRows`            | function | `(rows: readonly Row[], steps: readonly MigrationStep[]) => readonly Row[]`                                     | Applies one table's `MigrationStep`s to its rows — a pure row transform.        |
| `projectMigrationSchema` | function | `(schema: readonly TableSchema[], steps: readonly MigrationStep[]) => readonly TableSchema[]`                   | Projects migration steps sequentially over a canonical validated owned schema.  |
| `normalizeDriverSchema`  | function | `(value: unknown) => readonly TableSchema[]`                                                                    | Canonicalizes an unknown driver schema into a distinct deeply frozen snapshot.  |

### Conformance

| Name                   | Kind     | Signature                                                                                                                                              | Summary                                                                                                                                                                                                                                                             |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conformDriver`        | function | `(factory: () => DriverInterface) => Promise<void>`                                                                                                    | Runs the driver-conformance battery, throwing on the first violated invariant — the fail-fast entry point most callers (test setup, CI smoke checks) want.                                                                                                          |
| `scanDriver`           | function | `(factory: () => DriverInterface) => AsyncIterable<ConformanceFinding>`                                                                                | Walks the driver-conformance battery against a fresh `DriverInterface` per phase, yielding one `ConformanceFinding` per violated invariant — the shared invariant suite every backend (in-memory, SQLite, IndexedDB) must uphold to be a drop-in `DriverInterface`. |
| `buildFailureFinding`  | function | `(check: string, error: unknown) => ConformanceFinding`                                                                                                | Builds the finding a conformance phase yields when it throws, naming the phase.                                                                                                                                                                                     |
| `auditDriver`          | function | `(factory: () => DriverInterface) => Promise<readonly ConformanceFinding[]>`                                                                           | Runs the full driver-conformance battery and collects every violation — the audit entry point for a driver author who wants a complete report rather than a single fail-fast throw.                                                                                 |
| `findPlanFaults`       | function | `(input: ReadInput, plan: ReadPlan) => readonly string[]`                                                                                              | Lists the invariants a `ReadPlan` breaks for the read it splits.                                                                                                                                                                                                    |
| `readPlannedRows`      | function | `(storage: StorageInterface, table: string, input: QueryInput, step?: () => Promise<void>, accept?: (row: Row) => boolean) => Promise<readonly Row[]>` | Reads the rows of a read through a storage's plan — the read procedure `Table.records` runs and the conformance differential checks.                                                                                                                                |
| `readPlannedAggregate` | function | `(storage: StorageInterface, table: string, input: QueryInput, aggregate: Aggregate, step?: () => Promise<void>) => Promise<number \| undefined>`      | Computes an aggregate read through a storage's plan — the read procedure `Table.count` and `Table.aggregate` run and the conformance differential checks.                                                                                                           |
| `scanPlans`            | function | `(storage: StorageInterface, check: string) => AsyncIterable<ConformanceFinding>`                                                                      | Compares a storage's planned answer to every conformance read against the core engine's answer over its `scan`, and checks each plan's invariants.                                                                                                                  |

### Helpers & guards

Pure helpers behind the query engine's pattern matching.

| Name                          | Kind     | Signature                                                                                       | Summary                                                                                                                                                                                                                           |
| ----------------------------- | -------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloneDriverMetadata`         | function | `(value: unknown) => DriverMetadata`                                                            | Clones unknown driver metadata into a distinct deeply frozen snapshot.                                                                                                                                                            |
| `matchesWildcardPattern`      | function | `(value: string, pattern: string, any: string, single: string, fold: boolean) => boolean`       | Matches a value against a wildcard pattern in linear time — the shared, ReDoS-safe engine behind `matchesLikePattern` and `matchesGlobPattern`.                                                                                   |
| `matchesWildcardSegment`      | function | `(value: readonly string[], segment: readonly string[], at: number, single: string) => boolean` | Checks whether a fixed-length wildcard segment matches a value at an offset.                                                                                                                                                      |
| `matchesLikePattern`          | function | `(value: string, pattern: string) => boolean`                                                   | Matches a value against a SQL `LIKE` pattern, folding ASCII case.                                                                                                                                                                 |
| `matchesGlobPattern`          | function | `(value: string, pattern: string) => boolean`                                                   | Matches a value against a `GLOB` pattern, preserving case.                                                                                                                                                                        |
| `foldASCII`                   | function | `(text: string) => string`                                                                      | Folds the ASCII letters of a text to lower case, leaving every other character unchanged.                                                                                                                                         |
| `isDriverMetadata`            | function | `(value: unknown) => value is DriverMetadata`                                                   | Checks whether a value is persisted driver metadata.                                                                                                                                                                              |
| `isDriverSchema`              | function | `(value: unknown) => value is readonly TableSchema[]`                                           | Checks whether a value is a complete portable driver schema.                                                                                                                                                                      |
| `isColumnSchema`              | function | `(value: unknown) => value is ColumnSchema`                                                     | Checks whether a value is a portable column schema.                                                                                                                                                                               |
| `isTableSchema`               | function | `(value: unknown) => value is TableSchema`                                                      | Checks whether a value is a portable table schema.                                                                                                                                                                                |
| `isMigrationStep`             | function | `(value: unknown) => value is MigrationStep`                                                    | Checks whether a value is one ordered migration step.                                                                                                                                                                             |
| `isMigration`                 | function | `(value: unknown) => value is Migration`                                                        | Checks whether a value is an ordered migration plan.                                                                                                                                                                              |
| `isMigrationInput`            | function | `(value: unknown) => value is MigrationInput`                                                   | Checks whether a value is one atomic migration request.                                                                                                                                                                           |
| `isKey`                       | function | `(value: unknown) => value is Key`                                                              | Checks whether a value is a usable database key.                                                                                                                                                                                  |
| `isAggregate`                 | function | `(value: unknown) => value is Aggregate`                                                        | Checks whether a value is an `Aggregate`: one of `AGGREGATE_OPERATIONS` over a column name or a non-empty list of keys.                                                                                                           |
| `isAggregateOperation`        | const    | `Guard<AggregateOperation>`                                                                     | Checks whether a value is one of `AGGREGATE_OPERATIONS`.                                                                                                                                                                          |
| `isColumnPrimitive`           | const    | `Guard<ColumnPrimitive>`                                                                        | Checks whether a value is a `ColumnPrimitive`.                                                                                                                                                                                    |
| `isColumnSpec`                | const    | `Guard<ColumnSpec>`                                                                             | Checks whether a value is a `ColumnSpec` — a bare `ColumnPrimitive`, or exactly `{ primitive, optional? }`.                                                                                                                       |
| `isTableSpec`                 | function | `(value: unknown) => value is TableSpec`                                                        | Checks whether a value is a `TableSpec` — table name to exactly `{ columns }`, each column a valid `ColumnSpec`.                                                                                                                  |
| `isPrimaryMap`                | function | `(value: unknown) => value is PrimaryMap`                                                       | Checks whether a value is a `PrimaryMap` — table name to a nonempty primary-key column name.                                                                                                                                      |
| `isIndexMap`                  | function | `(value: unknown) => value is IndexMap`                                                         | Checks whether a value is an `IndexMap` — table name to its index groups, each group a nonempty list of nonempty column names.                                                                                                    |
| `isDatabaseDefinition`        | const    | `Guard<DatabaseDefinition>`                                                                     | Checks whether a value is a `DatabaseDefinition` — a non-empty `id` and `driver`, a `TableSpec`, plus optional `primary`, `indexes`, and positive safe-integer `version` (`>= 1`) schema configuration, refusing every other key. |
| `isScalar`                    | function | `(value: unknown) => value is Scalar`                                                           | Checks whether a value is a scalar: not an object and not a function.                                                                                                                                                             |
| `cloneDriverSchema`           | function | `(value: unknown) => readonly TableSchema[]`                                                    | Clones unknown driver schema into a distinct deeply frozen snapshot.                                                                                                                                                              |
| `cloneMigrationInput`         | function | `(value: unknown) => MigrationInput`                                                            | Clones unknown migration input into a distinct deeply frozen snapshot.                                                                                                                                                            |
| `captureFailure`              | function | `(operation: () => Promise<unknown>) => Promise<unknown>`                                       | Captures the exact rejection or synchronous throw from a driver conformance operation.                                                                                                                                            |
| `deriveOptionError`           | function | `(fault: OptionFault) => DatabaseError`                                                         | Derives the `VALIDATION` `DatabaseError` that a refused constructor option raises.                                                                                                                                                |
| `computeCardinalityAlpha`     | function | `(registerCount: number) => number`                                                             | Returns the HyperLogLog bias-correction constant `alpha_m` for register count `m = 2^precision`.                                                                                                                                  |
| `hashCardinalityValue`        | function | `(value: string, encoder: TextEncoder) => readonly [hi: number, lo: number]`                    | Computes a deterministic 64-bit hash pair `(hi, lo)` of unsigned 32-bit integers over UTF-8 bytes with Murmur3-32 style avalanche and zero heap allocation.                                                                       |
| `isCardinalitySketchSnapshot` | function | `(value: unknown) => value is CardinalitySketchSnapshot`                                        | Validates that a candidate object is a well-formed `CardinalitySketchSnapshot`.                                                                                                                                                   |

### Constants

| Name                            | Kind  | Signature                       | Summary                                                                                                                                                                                                                                        |
| ------------------------------- | ----- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEFAULT_PRIMARY`               | const | `"id"`                          | Supplies the primary-key column, `'id'`, assumed when `PrimaryMap` does not name one.                                                                                                                                                          |
| `DEFAULT_QUANTILE_ACCURACY`     | const | `0.01`                          | Supplies the default relative accuracy (`0.01`) for `QuantileSketch`.                                                                                                                                                                          |
| `DEFAULT_QUANTILE_BINS`         | const | `960`                           | Supplies the default per-store bin cap (`960`) for `QuantileSketch`, keeping each `Uint32Array` store under 4 KB while spanning more than eight orders of magnitude at `0.01`.                                                                 |
| `DEFAULT_FREQUENCY_CAPACITY`    | const | `64`                            | Supplies the default monitored key capacity (`64`) for `FrequencySketch`.                                                                                                                                                                      |
| `DEFAULT_CARDINALITY_PRECISION` | const | `12`                            | Supplies the default register exponent (`12`, `4,096` byte registers) for `CardinalitySketch`.                                                                                                                                                 |
| `MIN_CARDINALITY_PRECISION`     | const | `4`                             | Supplies the minimum supported register exponent (`4`, `16` registers) for `CardinalitySketch`.                                                                                                                                                |
| `MAX_CARDINALITY_PRECISION`     | const | `16`                            | Supplies the maximum supported register exponent (`16`, `65,536` registers) for `CardinalitySketch`.                                                                                                                                           |
| `NULLISH_OPERATORS`             | const | `readonly ConditionOperator[]`  | Lists the operators whose operand can be `null` on a nullable column and `undefined` on an optional one: `equals`, `not`, `any`, and `none`.                                                                                                   |
| `AGGREGATE_OPERATIONS`          | const | `readonly AggregateOperation[]` | Lists the aggregates a read can compute: `count`, `sum`, `average`, `minimum`, and `maximum`.                                                                                                                                                  |
| `PATTERN_OPERATORS`             | const | `readonly ConditionOperator[]`  | Lists the operators that match a string pattern, which read a `text` or `json` column: `like`, `glob`, `starts`, and `ends`.                                                                                                                   |
| `MAX_PATTERN_LENGTH`            | const | `1024`                          | Sets the longest `LIKE` / `GLOB` pattern the wildcard matcher accepts, 1024 characters, before rejecting it.                                                                                                                                   |
| `CONFORMANCE_USERS_SCHEMA`      | const | `TableSchema`                   | Describes the `users` table the driver-conformance battery opens — keyed by the default `id` primary column.                                                                                                                                   |
| `CONFORMANCE_POSTS_SCHEMA`      | const | `TableSchema`                   | Describes the `posts` table the driver-conformance battery opens — keyed by a non-`id` `slug` primary column.                                                                                                                                  |
| `CONFORMANCE_SCHEMA`            | const | `readonly TableSchema[]`        | Holds the fixed `users` and `posts` schema every driver-conformance phase opens.                                                                                                                                                               |
| `CONFORMANCE_ROWS`              | const | `readonly Row[]`                | Holds the `users` rows the conformance differential seeds: ties, an absent `age`, ASCII and non-ASCII case variants, a supplementary-plane character, an empty name, and a `[`.                                                                |
| `CONFORMANCE_READS`             | const | `readonly ReadInput[]`          | Holds the reads the conformance differential runs over `CONFORMANCE_ROWS`: every operator on a required text column and an optional integer column, `null` operands, `or` folds, a nested path, orders with ties, a page, and every aggregate. |

### Types

| Name                                  | Kind      | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Summary                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Key`                                 | type      | `string \| number`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Represents a primary key — the value identifying a row within its table.                                                                                                                                                                                                                                                 |
| `KeyFunction`                         | type      | `() => Key`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Represents a key-generating function.                                                                                                                                                                                                                                                                                    |
| `Row`                                 | type      | `Record<string, unknown>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Represents a table row — a plain record of column values keyed by column name.                                                                                                                                                                                                                                           |
| `Scalar`                              | type      | `null \| undefined \| boolean \| number \| bigint \| string \| symbol`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Represents a value that is not an object and not a function: `null` or a primitive.                                                                                                                                                                                                                                      |
| `ConditionOperator`                   | type      | `'equals' \| 'not' \| 'above' \| 'below' \| 'from' \| 'to' \| 'between' \| 'like' \| 'glob' \| 'starts' \| 'ends' \| 'any' \| 'none' \| 'absent' \| 'present'`                                                                                                                                                                                                                                                                                                                                                                               | Represents a WHERE operator — the comparison a single `Condition` applies.                                                                                                                                                                                                                                               |
| `ConditionConnector`                  | type      | `'and' \| 'or'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Names how a `Condition` joins to the running result of the conditions before it.                                                                                                                                                                                                                                         |
| `Condition`                           | interface | `{ column, operator, values, connector? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Represents one compiled WHERE condition.                                                                                                                                                                                                                                                                                 |
| `OrderDirection`                      | type      | `'ascending' \| 'descending'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Names a sort direction.                                                                                                                                                                                                                                                                                                  |
| `Order`                               | interface | `{ column, direction }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Represents one ordering term — a column (`FieldPath`, flat or nested) and its direction.                                                                                                                                                                                                                                 |
| `QueryInput`                          | interface | `{ conditions?, order?, limit?, offset? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Represents a serializable read specification — everything a backend needs to compile one read, free of JS callbacks so any backend can honor it.                                                                                                                                                                         |
| `Aggregate`                           | interface | `{ operation, column }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Represents one aggregate a read reduces its rows to.                                                                                                                                                                                                                                                                     |
| `ReadInput`                           | interface | `{ aggregate? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Represents a read as a driver plans it: a query, and the aggregate over its rows when the read computes one.                                                                                                                                                                                                             |
| `ReadPlan`                            | interface | `{ native, residual }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Represents the split of one read between the engine and the core.                                                                                                                                                                                                                                                        |
| `AggregateOperation`                  | type      | `'count' \| 'sum' \| 'average' \| 'minimum' \| 'maximum'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Names an aggregate computed over a numeric column.                                                                                                                                                                                                                                                                       |
| `OperationOptions`                    | interface | `{ signal? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Options for an abortable operation.                                                                                                                                                                                                                                                                                      |
| `DatabaseStatus`                      | type      | `'idle' \| 'open' \| 'closed'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Names the lifecycle state of a `DatabaseInterface`.                                                                                                                                                                                                                                                                      |
| `AdmissionInterface`                  | interface | `{ accepting, track() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Represents the admission boundary a scoped operation enters before it runs.                                                                                                                                                                                                                                              |
| `DatabaseErrorCode`                   | type      | `'CLOSED' \| 'NOT_FOUND' \| 'CONFLICT' \| 'VALIDATION' \| 'ABORTED' \| 'MIGRATION' \| 'CONFORMANCE' \| 'DRIVER'`                                                                                                                                                                                                                                                                                                                                                                                                                             | Names a machine-readable `DatabaseError` code.                                                                                                                                                                                                                                                                           |
| `ConformanceFinding`                  | interface | `{ check, message, context }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Represents one violated invariant from the driver-conformance battery.                                                                                                                                                                                                                                                   |
| `DatabaseEventMap`                    | type      | `{ readonly open: readonly []; readonly close: readonly []; readonly transaction: readonly []; readonly commit: readonly []; readonly rollback: readonly [error: unknown]; readonly migrate: readonly [migration: Migration]; }`                                                                                                                                                                                                                                                                                                             | Describes the push observation surface of a `DatabaseInterface` — the connection + transaction lifecycle a fire-and-forget observer (logging, metrics, tracing, cache invalidation) subscribes to.                                                                                                                       |
| `TableEventMap`                       | type      | `{ readonly write: readonly [key: Key]; readonly remove: readonly [key: Key]; readonly clear: readonly []; }`                                                                                                                                                                                                                                                                                                                                                                                                                                | Describes the push observation surface of a `TableInterface` — the per-row mutation moments a fire-and-forget observer (cache invalidation, sync, an audit log) subscribes to, alongside the database-level `DatabaseEventMap`.                                                                                          |
| `ColumnMap`                           | type      | `Readonly<Record<string, ContractShape>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Represents one table's columns — a map of column name to its value `ContractShape`.                                                                                                                                                                                                                                      |
| `TableMap`                            | type      | `Readonly<Record<string, ColumnMap>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents a database's table schema — a map of table name to its `ColumnMap`.                                                                                                                                                                                                                                           |
| `RowOf`                               | type      | `Infer<{ readonly category: 'object'; readonly properties: C; }>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Represents the row type a table's `ColumnMap` describe — `Infer` of the `objectShape` the database wraps them in.                                                                                                                                                                                                        |
| `PrimaryMap`                          | type      | `Readonly<Record<string, string>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Holds per-table primary-key column overrides — `{ [table]: column }`.                                                                                                                                                                                                                                                    |
| `IndexMap`                            | type      | `Readonly<Record<string, ReadonlyArray<readonly string[]>>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Holds per-table secondary indexes — `{ [table]: groups }`, each group one (possibly compound) index of column names.                                                                                                                                                                                                     |
| `ColumnPrimitive`                     | type      | `'string' \| 'integer' \| 'number' \| 'boolean'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Represents one column's declared primitive — a shorthand, or `integer` for a whole-number `number`.                                                                                                                                                                                                                      |
| `ColumnSpec`                          | type      | `ColumnPrimitive \| Readonly<{ readonly primitive: ColumnPrimitive; readonly optional?: boolean; }>`                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents one table column's spec — either a bare `ColumnPrimitive` shorthand, or `{ primitive, optional }` when the column may be absent from a row.                                                                                                                                                                   |
| `TableSpec`                           | type      | `Readonly<Record<string, Readonly<{ readonly columns: Readonly<Record<string, ColumnSpec>>; }>>>`                                                                                                                                                                                                                                                                                                                                                                                                                                            | Represents a database's table layout — one entry per table, each a flat map of column name to `ColumnSpec`.                                                                                                                                                                                                              |
| `DatabaseDefinition`                  | interface | `{ id, driver, tables, primary?, indexes?, version? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Represents one database's config-only definition — an `id`, a `driver`, and a `TableSpec`, with optional `primary`, `indexes`, and `version` schema configuration.                                                                                                                                                       |
| `ColumnStorage`                       | type      | `'text' \| 'integer' \| 'real' \| 'boolean' \| 'json' \| 'blob'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Names a portable storage type for a column — the backend maps it to its native type (SQLite affinity, an IndexedDB value). Derived from a column's `ContractShape` by `shapeToColumnStorage`; `json` covers object/array/union/raw values a backend stores as JSON text and can `json_extract` for nested-field queries. |
| `ColumnSchema`                        | interface | `{ name, storage, optional, nullable }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Represents one column of a `TableSchema` — its name, portable `ColumnStorage`, and whether it independently accepts absence (`optional`) and explicit `null` (`nullable`).                                                                                                                                               |
| `TableSchema`                         | interface | `{ name, primary, columns, indexes }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents a backend-agnostic description of one table — what `open` hands each driver so a native backend can create real tables and indexes.                                                                                                                                                                           |
| `MigrationStep`                       | type      | `{ readonly operation: 'table.add'; readonly table: TableSchema; } \| { readonly operation: 'table.remove'; readonly table: string; } \| { readonly operation: 'column.add'; readonly table: string; readonly column: ColumnSchema; } \| { readonly operation: 'column.remove'; readonly table: string; readonly column: string; } \| { readonly operation: 'index.add'; readonly table: string; readonly index: readonly string[]; } \| { readonly operation: 'index.remove'; readonly table: string; readonly index: readonly string[]; }` | Represents one step of a `Migration` plan — a single schema change applied to one table.                                                                                                                                                                                                                                 |
| `Migration`                           | interface | `{ from, to, steps }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents a schema migration plan — an ordered set of `MigrationStep`s moving a database from one schema version to another.                                                                                                                                                                                            |
| `MigrationInput`                      | interface | `{ plan, metadata? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents one atomic migration request.                                                                                                                                                                                                                                                                                 |
| `StorageInterface`                    | interface | `{ read(), write(), insert(), delete(), keys(), scan(), clear(), plan?(), records?(), aggregate?(), stream?(), migrate?(), metadata?(), stamp?() }`                                                                                                                                                                                                                                                                                                                                                                                          | Declares the storage operations available only inside a driver's transaction scope.                                                                                                                                                                                                                                      |
| `DriverMetadata`                      | interface | `{ version, schema }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents persisted schema metadata a versioning driver owns as an immutable snapshot.                                                                                                                                                                                                                                  |
| `StorageOperation`                    | type      | `{ readonly operation: 'write'; readonly table: string; readonly keys: readonly Key[]; readonly rows: readonly Row[]; } \| { readonly operation: 'insert'; readonly table: string; readonly keys: readonly Key[]; readonly rows: readonly Row[]; } \| { readonly operation: 'delete'; readonly table: string; readonly keys: readonly Key[]; } \| { readonly operation: 'clear'; readonly table: string; }`                                                                                                                                  | Describes one validated, key-bound storage mutation in a driver batch.                                                                                                                                                                                                                                                   |
| `DatabaseOperation`                   | type      | `{ readonly [K in keyof T & string]: { readonly operation: 'set'; readonly table: K; readonly rows: ReadonlyArray<RowOf<T[K]>>; } \| { readonly operation: 'add'; readonly table: K; readonly rows: ReadonlyArray<RowOf<T[K]>>; } \| { readonly operation: 'remove'; readonly table: K; readonly keys: readonly Key[]; } \| { readonly operation: 'clear'; readonly table: K; }; }[keyof T & string]`                                                                                                                                        | Describes one typed table mutation passed to `DatabaseInterface.batch`.                                                                                                                                                                                                                                                  |
| `DriverInterface`                     | interface | `{ open(), close(), transaction?(), batch?() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Declares the storage contract a backend implements: its engine's native operations first, and the core's engine only for the residual its plan returns.                                                                                                                                                                  |
| `StorageMember`                       | type      | `'read' \| 'write' \| 'insert' \| 'delete' \| 'keys' \| 'scan' \| 'clear' \| 'batch' \| 'plan' \| 'records' \| 'stream' \| 'aggregate'`                                                                                                                                                                                                                                                                                                                                                                                                      | Names a `StorageInterface` or `DriverInterface.batch` member a `StorageRecorder` observes.                                                                                                                                                                                                                               |
| `StorageCall`                         | interface | `{ member, keys, rows, scoped }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Represents one storage call a `StorageRecorder` observed: the member, the keys it addressed, the rows it returned or yielded, and whether a transaction scope made it.                                                                                                                                                   |
| `StorageTally`                        | interface | `{ calls, keys, rows }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Represents the calls, addressed keys, and returned rows of one member across recorded calls.                                                                                                                                                                                                                             |
| `StorageResult`                       | interface | `{ value, calls }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Represents one measured operation's value and the storage calls it made.                                                                                                                                                                                                                                                 |
| `StreamPageInterface`                 | interface | `{ count, next() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Represents the matching-row position of one streaming page: `next` advances past one matching row and `count` reads the rows past the page's offset.                                                                                                                                                                     |
| `StorageJournalInterface`             | interface | `{ restore() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Records the prior row of each key a scope writes or deletes, on its first touch, and restores those keys on request.                                                                                                                                                                                                     |
| `DatabaseOptions`                     | interface | `{ on?, error?, driver, tables, primary?, indexes?, name?, generator?, version? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Options for `createDatabase`.                                                                                                                                                                                                                                                                                            |
| `CompiledSQL`                         | interface | `{ sql, parameters }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents a parameterized SQL fragment or statement plus its bind values. The `@orkestrel/database/server` entry point exports this type.                                                                                                                                                                               |
| `SQLiteDriverOptions`                 | interface | `{ path, readonly?, timeout?, references?, pragmas? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Configures `createSQLiteDriver`. The `@orkestrel/database/server` entry point exports this type.                                                                                                                                                                                                                         |
| `SQLiteDriverInterface`               | interface | `{ pragma() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Represents the SQLite driver: the storage contract plus a read of one connection pragma.                                                                                                                                                                                                                                 |
| `AccessPlan`                          | interface | `{ conditions, columns, prefix, index?, range?, keys? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Represents the one access path an IndexedDB read takes: the conditions it answers, the primary store or the index it reads, and the key range or key list it reads there.                                                                                                                                                |
| `AccessBatch`                         | interface | `{ rows, position? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents one batch a stream reads in one transaction: its rows, and the position of its final entry, which the next batch reads past.                                                                                                                                                                                  |
| `AccessPosition`                      | interface | `{ key, primary }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Represents the position of one entry in an access path: its key in the path's source and its primary key, which are the same key on the primary store.                                                                                                                                                                   |
| `TableDefinition`                     | interface | `{ primary, columns, schema }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Represents one table's portable definition, produced by `export` — the unit of schema / migration exchange across environments.                                                                                                                                                                                          |
| `DatabaseStorageInterface`            | interface | `{ table() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Represents a table-only database view.                                                                                                                                                                                                                                                                                   |
| `DatabaseTableOptions`                | interface | `{ on?, error? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Options for one table handle that `table` returns.                                                                                                                                                                                                                                                                       |
| `DatabaseInterface`                   | interface | `{ emitter, name, status, import(), export(), open(), close(), transaction(), batch(), migrate() }`                                                                                                                                                                                                                                                                                                                                                                                                                                          | Represents a database — the ergonomic entry point that owns the driver and its tables.                                                                                                                                                                                                                                   |
| `TableInterface`                      | interface | `{ emitter, name, primary, contract, get(), resolve(), has(), keys(), records(), count(), aggregate(), scan(), set(), add(), update(), remove(), clear(), query(), cursor() }`                                                                                                                                                                                                                                                                                                                                                               | Exposes typed keyed CRUD plus fluent query and cursor access.                                                                                                                                                                                                                                                            |
| `QueryInterface`                      | interface | `{ condition(), order(), filter(), limit(), offset(), collect(), find(), count(), stream(), aggregate() }`                                                                                                                                                                                                                                                                                                                                                                                                                                   | Builds a read through a fluent chain.                                                                                                                                                                                                                                                                                    |
| `CursorInterface`                     | interface | `{ value, index, done, next(), update(), remove(), close() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Walks a table's rows forward for bulk in-place mutation.                                                                                                                                                                                                                                                                 |
| `TransactionScopeInterface`           | interface | `{ check(), stream(), stop(), drain() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Represents the lifetime boundary of one database transaction callback.                                                                                                                                                                                                                                                   |
| `ScopedIteratorInterface`             | interface | `{ next(), return(), throw() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Represents one async iterable scoped to an `AdmissionInterface`: each continuation enters the admission ledger independently, so an idle iterator never delays a settlement or a close.                                                                                                                                  |
| `ScopedIteratorOptions`               | interface | `{ admission, ready }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Options for one scoped async iterable.                                                                                                                                                                                                                                                                                   |
| `VersionedDriverInterface`            | interface | `{ migrate(), metadata(), stamp() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents a `DriverInterface` that declares its versioning hooks: `migrate`, `metadata`, and `stamp` are required instead of optional.                                                                                                                                                                                  |
| `OrderedPageInterface`                | interface | `{ count, rows, add() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Represents one ordered page held as rows arrive: at most `offset + limit` rows, answering what a sort then a slice answer over the same rows in arrival order.                                                                                                                                                           |
| `OrderedPageOptions`                  | interface | `{ order, offset, limit }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Options for one ordered page.                                                                                                                                                                                                                                                                                            |
| `StreamAggregateInterface`            | interface | `{ value, add() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Represents one aggregate folded over rows as they arrive, holding no row.                                                                                                                                                                                                                                                |
| `QuantileSketchOptions`               | interface | `{ relativeAccuracy?, bins? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Configures a bounded-memory DDSketch quantile estimator.                                                                                                                                                                                                                                                                 |
| `QuantileSketchSnapshot`              | interface | `{ relativeAccuracy, bins, count, zero, min, max, positiveOffset, positive, negativeOffset, negative }`                                                                                                                                                                                                                                                                                                                                                                                                                                      | Captures the portable state of a `QuantileSketchInterface` for associative merges.                                                                                                                                                                                                                                       |
| `QuantileSketchInterface`             | interface | `{ count, min, max, bytes, add(), quantile(), merge(), clear(), snapshot() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Estimates streaming quantiles with guaranteed relative accuracy over bounded memory.                                                                                                                                                                                                                                     |
| `FrequencySketchOptions`              | interface | `{ capacity? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Configures a bounded-capacity heavy-hitter frequency sketch.                                                                                                                                                                                                                                                             |
| `FrequencyEntry`                      | interface | `{ key, count, error }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Describes one monitored key inside a `FrequencySketchInterface`.                                                                                                                                                                                                                                                         |
| `FrequencySketchInterface`            | interface | `{ capacity, count, size, add(), top(), merge(), clear() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Tracks approximate top-k heavy hitters in bounded memory with exact additive error bounds.                                                                                                                                                                                                                               |
| `CardinalitySketchOptions`            | interface | `{ precision?, snapshot? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Configures a HyperLogLog distinct-cardinality sketch.                                                                                                                                                                                                                                                                    |
| `CardinalitySketchSnapshot`           | interface | `{ precision, count, registers }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Captures the portable state of a `CardinalitySketchInterface` for persistence and merges.                                                                                                                                                                                                                                |
| `CardinalitySketchInterface`          | interface | `{ precision, count, bytes, add(), estimate(), merge(), clear(), snapshot() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Estimates streaming distinct cardinality in bounded memory using HyperLogLog.                                                                                                                                                                                                                                            |
| `StorageRecorderInterface`            | interface | `{ driver, source, calls, measure() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Represents a driver wrapper that records the keys each storage member addresses and the rows it returns or yields.                                                                                                                                                                                                       |
| `DatabaseTransactionInterface`        | interface | `{}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents a table-only database view bound to one driver transaction scope.                                                                                                                                                                                                                                             |
| `DatabaseTransactionOptions`          | interface | `{ contract, columns, primary, generator?, error?, scope }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Options for one transaction-scoped database view.                                                                                                                                                                                                                                                                        |
| `DatabaseContextInterface`            | interface | `{ driver, emitter, error, name, status, version, register(), open(), close(), connect(), transaction(), batch(), migrate() }`                                                                                                                                                                                                                                                                                                                                                                                                               | Represents the shared state behind every typed view of one database: its driver, merged physical schema, lifecycle, observation, migration, and single transaction admission.                                                                                                                                            |
| `TableHandleOptions`                  | interface | `{ ready, driver, name, primary, contract, columns, generator?, admission }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Options for constructing one table handle.                                                                                                                                                                                                                                                                               |
| `QueryOptions`                        | interface | `{ admit, aggregate, select }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Options for one fluent query over a table.                                                                                                                                                                                                                                                                               |
| `CursorOptions`                       | interface | `{ read, update, remove, track, initial? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Options for one cursor over a table's rows.                                                                                                                                                                                                                                                                              |
| `IndexedDBMigrationIteratorInterface` | interface | `{ next() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Represents a migration-owned transaction cursor walk that advances only when its next row is requested.                                                                                                                                                                                                                  |
| `SQLiteConnectionInterface`           | interface | `{ database, prepare() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Represents one open SQLite connection of the SQLite driver and the prepared statements it reuses.                                                                                                                                                                                                                        |
| `SQLiteTransactionInterface`          | interface | `{ schema, identities, project() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Represents the candidate schema and table identities of one SQLite transaction.                                                                                                                                                                                                                                          |
| `SQLiteTransactionOptions`            | interface | `{ schema, identities }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Options for one SQLite transaction.                                                                                                                                                                                                                                                                                      |
| `JSONTransactionInterface`            | interface | `{ memory, schema, identities, project(), stop() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Represents the isolated memory store and schema of one JSON transaction.                                                                                                                                                                                                                                                 |
| `JSONTransactionOptions`              | interface | `{ schema, identities }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Options for one JSON transaction.                                                                                                                                                                                                                                                                                        |

### Operation state

`StreamPage(offset)` owns one stream's matching-row position. `next()` advances
that position and returns whether it exceeds the offset; `count` reports the
number of matching rows after the offset.

The server transaction entities hold each transaction's candidate schema and
table identities. `SQLiteTransaction({ schema, identities })` copies the initial
maps; `project(schema, identities)` replaces the candidate state.
`JSONTransaction(memory, { schema, identities })` owns the candidate memory driver, a
`VersionedDriverInterface`; its `project` replaces the schema and identities, and `stop()`
invalidates the `memory` getter with `CONFLICT`. Their `schema` and `identities` getters expose
readonly views. Drivers retain these entities in transaction registries until
settlement.

```ts
import { captureFailure, InMemoryDriver, StreamPage } from '@orkestrel/database'
import { compileBoundSQL, JSONTransaction, SQLiteTransaction } from '@orkestrel/database/server'

const page = new StreamPage(1)
page.next() // false
page.next() // true
page.count // 1

const sqlite = new SQLiteTransaction({ schema: new Map(), identities: new Map() })
sqlite.project([], new Map())
sqlite.schema.size // 0

const json = new JSONTransaction(new InMemoryDriver(), { schema: [], identities: new Map() })
json.project([], new Map())
json.stop()
await captureFailure(async () => json.memory) // DatabaseError with code CONFLICT

compileBoundSQL('"age" > ?', [18], false, undefined)
// { sql: '"age" > ?', parameters: ['18'] }
```

## Methods

The public methods of each behavioral interface — one table per type, keyed
by its backticked name, every call-signature member listed (its `readonly`
data members, for example `emitter` / `name` / `status` / `primary` / `contract` /
`value` / `index` / `done`, stay in the preceding Surface rows — `emitter` is the
typed push observation surface, see [Observing](#observing)). The database and
driver classes in `### Classes` implement their interfaces exactly, so this
doubles as the per-instance method surface; `DriverIterator` is the internal
continuation boundary and implements none of these interfaces (see
`.claude/rules/documentation.md` § Parity).

#### `StorageInterface`

The storage capability a native driver passes into one transaction scope.
It exposes work, not settlement: the driver commits when the callback fulfills,
rolls back when it rejects, and invalidates the capability afterward. Every
method below runs inside that scope, and each carries the same contract its
`DriverInterface` twin carries against the whole backend, so the
`StorageInterface` and `DriverInterface` tables share one description per
method.

| Method      | Returns                                | Summary                                                                                                                                           |
| ----------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`      | `Promise<Row \| undefined>` (or array) | Reads one row by key, or one row per key for a list — `undefined` for each miss.                                                                  |
| `write`     | `Promise<void>`                        | Writes one row at a key, or each listed row at the key of the same position, applying every row or none.                                          |
| `insert`    | `Promise<void>`                        | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists. |
| `delete`    | `Promise<boolean>` (or array)          | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                   |
| `keys`      | `Promise<readonly Key[]>`              | Lists a table's keys.                                                                                                                             |
| `scan`      | `AsyncIterable<Row>`                   | Iterates a table's rows in ascending key order.                                                                                                   |
| `clear`     | `Promise<void>`                        | Empties a table.                                                                                                                                  |
| `plan`      | `ReadPlan`                             | Splits a read into the part the engine answers natively and the residual the core runs — an optional hook.                                        |
| `records`   | `Promise<readonly Row[]>`              | Reads the rows matching the native side of a plan — an optional hook.                                                                             |
| `aggregate` | `Promise<number \| undefined>`         | Computes an aggregate over the rows matching the native side of a plan — an optional hook.                                                        |
| `stream`    | `AsyncIterable<Row>`                   | Iterates the rows matching the native side of a plan lazily — an optional hook.                                                                   |
| `migrate`   | `Promise<void>`                        | Applies one atomic `MigrationInput` — an optional hook.                                                                                           |
| `metadata`  | `Promise<DriverMetadata \| undefined>` | Reads the persisted `DriverMetadata` as a deeply frozen copy — an optional hook.                                                                  |
| `stamp`     | `Promise<void>`                        | Writes the persisted `DriverMetadata`, snapshot at entry — an optional hook.                                                                      |

#### `DriverInterface`

The complete backend extends `StorageInterface` with lifecycle and an optional native
transaction callback. The inherited
storage/query/migration/metadata methods carry the same contract they carry on
`StorageInterface`, addressed against the whole backend rather than one
transaction scope. `open` receives the derived `TableSchema` list: a native
backend builds real tables and indexes from it, a scan-only backend reads
`name` alone. Each keyed member takes one key, or a list that one call applies whole: a
list `write` or `insert` pairs `keys[i]` with `rows[i]` and applies every row or none, and
a list `delete` reports, per key, whether the call removed its row: it is the storage contract,
not a manager verb, and `Table.remove` emits `remove` for each removed key before it folds the
list into one answer. A driver without
`plan` answers nothing natively — the core runs the whole read over `scan` — and a driver
without `transaction` runs a scope on the core's journal (see
[Transactions](#transactions)).

| Method        | Returns                                      | Summary                                                                                                                                                          |
| ------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`        | `Promise<void>`                              | Readies the tables from a derived `TableSchema` list.                                                                                                            |
| `close`       | `Promise<void>`                              | Releases the backend.                                                                                                                                            |
| `read`        | `Promise<Row \| undefined>` (or array)       | Reads one row by key, or one row per key for a list — `undefined` for each miss.                                                                                 |
| `write`       | `Promise<void>`                              | Writes one row at a key, or each listed row at the key of the same position, applying every row or none.                                                         |
| `insert`      | `Promise<void>`                              | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists.                |
| `delete`      | `Promise<boolean>` (or array)                | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                                  |
| `keys`        | `Promise<readonly Key[]>`                    | Lists a table's keys.                                                                                                                                            |
| `scan`        | `AsyncIterable<Row>`                         | Iterates a table's rows in ascending key order.                                                                                                                  |
| `clear`       | `Promise<void>`                              | Empties a table.                                                                                                                                                 |
| `plan`        | `ReadPlan`                                   | Splits a read into the part the engine answers natively and the residual the core runs — an optional hook.                                                       |
| `records`     | `Promise<readonly Row[]>`                    | Reads the rows matching the native side of a plan — an optional hook.                                                                                            |
| `aggregate`   | `Promise<number \| undefined>`               | Computes an aggregate over the rows matching the native side of a plan — an optional hook.                                                                       |
| `stream`      | `AsyncIterable<Row>`                         | Iterates the rows matching the native side of a plan lazily — an optional hook.                                                                                  |
| `migrate`     | `Promise<void>`                              | Applies one atomic `MigrationInput` — an optional hook.                                                                                                          |
| `metadata`    | `Promise<DriverMetadata \| undefined>`       | Reads the persisted `DriverMetadata` as a deeply frozen copy — an optional hook.                                                                                 |
| `stamp`       | `Promise<void>`                              | Writes the persisted `DriverMetadata`, snapshot at entry — an optional hook.                                                                                     |
| `transaction` | `Promise<R>`                                 | Opens a native transaction scope — an optional driver hook. The driver owns acquisition, commit or rollback, release, and invalidation of the scoped capability. |
| `batch`       | `Promise<ReadonlyArray<readonly boolean[]>>` | Executes a pre-validated list of storage mutations atomically in one native transaction.                                                                         |

#### `StorageJournalInterface`

`StorageJournalInterface` extends `StorageInterface`. Each inherited member forwards to the
storage the journal wraps, and a write, insert, delete, or clear first records the prior rows
it would change.

| Method      | Returns                                | Summary                                                                                                                                           |
| ----------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`      | `Promise<Row \| undefined>` (or array) | Reads one row by key, or one row per key for a list — `undefined` for each miss.                                                                  |
| `write`     | `Promise<void>`                        | Writes one row at a key, or each listed row at the key of the same position, applying every row or none.                                          |
| `insert`    | `Promise<void>`                        | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists. |
| `delete`    | `Promise<boolean>` (or array)          | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                   |
| `keys`      | `Promise<readonly Key[]>`              | Lists a table's keys.                                                                                                                             |
| `scan`      | `AsyncIterable<Row>`                   | Iterates a table's rows in ascending key order.                                                                                                   |
| `clear`     | `Promise<void>`                        | Empties a table.                                                                                                                                  |
| `plan`      | `ReadPlan`                             | Splits a read into the part the engine answers natively and the residual the core runs — an optional hook.                                        |
| `records`   | `Promise<readonly Row[]>`              | Reads the rows matching the native side of a plan — an optional hook.                                                                             |
| `aggregate` | `Promise<number \| undefined>`         | Computes an aggregate over the rows matching the native side of a plan — an optional hook.                                                        |
| `stream`    | `AsyncIterable<Row>`                   | Iterates the rows matching the native side of a plan lazily — an optional hook.                                                                   |
| `migrate`   | `Promise<void>`                        | Applies one atomic `MigrationInput` — an optional hook.                                                                                           |
| `metadata`  | `Promise<DriverMetadata \| undefined>` | Reads the persisted `DriverMetadata` as a deeply frozen copy — an optional hook.                                                                  |
| `stamp`     | `Promise<void>`                        | Writes the persisted `DriverMetadata`, snapshot at entry — an optional hook.                                                                      |
| `restore`   | `Promise<void>`                        | Restores every key and table the journal recorded to its prior rows.                                                                              |

#### `StreamPageInterface`

The matching-row position of one streaming page; its `count` data member stays in the Surface
row.

| Method | Returns   | Summary                         |
| ------ | --------- | ------------------------------- |
| `next` | `boolean` | Advances past one matching row. |

#### `QuantileSketchInterface`

| Method     | Returns                  | Summary                                                                     |
| ---------- | ------------------------ | --------------------------------------------------------------------------- |
| `add`      | `void`                   | Records one finite numeric observation into the sketch.                     |
| `quantile` | `number \| undefined`    | Estimates the value at quantile `q` in `[0, 1]`, or `undefined` when empty. |
| `merge`    | `void`                   | Folds all observations from `other` into this sketch associatively.         |
| `clear`    | `void`                   | Clears every bin, bucket, count, and extremum in this sketch.               |
| `snapshot` | `QuantileSketchSnapshot` | Returns an immutable portable snapshot of this sketch's stores and extrema. |

#### `FrequencySketchInterface`

| Method  | Returns                     | Summary                                                                         |
| ------- | --------------------------- | ------------------------------------------------------------------------------- |
| `add`   | `void`                      | Records `weight` occurrences (default `1`) of `key`.                            |
| `top`   | `readonly FrequencyEntry[]` | Returns up to `limit` monitored entries ordered by descending `count`.          |
| `merge` | `void`                      | Merges another frequency sketch into this sketch while preserving error bounds. |
| `clear` | `void`                      | Clears every monitored entry and resets `count` to zero.                        |

#### `CardinalitySketchInterface`

| Method     | Returns                     | Summary                                                                                 |
| ---------- | --------------------------- | --------------------------------------------------------------------------------------- |
| `add`      | `void`                      | Records one string observation into the HyperLogLog register table.                     |
| `estimate` | `number`                    | Estimates the number of distinct values observed so far.                                |
| `merge`    | `void`                      | Folds all registers and observation counts from `other` into this sketch associatively. |
| `clear`    | `void`                      | Clears every register and resets `count` to zero.                                       |
| `snapshot` | `CardinalitySketchSnapshot` | Returns an immutable JSON-portable snapshot of this sketch's registers and count.       |

#### `SQLiteDriverInterface`

`SQLiteDriverInterface` extends `DriverInterface`, and `createSQLiteDriver` returns it. Each
inherited member carries its `DriverInterface` contract. `pragma` is a root member: the scoped
capability a transaction passes does not declare it, and a call while a transaction is active
raises `CONFLICT`.

| Method        | Returns                                      | Summary                                                                                                                                                          |
| ------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`        | `Promise<void>`                              | Readies the tables from a derived `TableSchema` list.                                                                                                            |
| `close`       | `Promise<void>`                              | Releases the backend.                                                                                                                                            |
| `read`        | `Promise<Row \| undefined>` (or array)       | Reads one row by key, or one row per key for a list — `undefined` for each miss.                                                                                 |
| `write`       | `Promise<void>`                              | Writes one row at a key, or each listed row at the key of the same position, applying every row or none.                                                         |
| `insert`      | `Promise<void>`                              | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists.                |
| `delete`      | `Promise<boolean>` (or array)                | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                                  |
| `keys`        | `Promise<readonly Key[]>`                    | Lists a table's keys.                                                                                                                                            |
| `scan`        | `AsyncIterable<Row>`                         | Iterates a table's rows in ascending key order.                                                                                                                  |
| `clear`       | `Promise<void>`                              | Empties a table.                                                                                                                                                 |
| `plan`        | `ReadPlan`                                   | Splits a read into the part the engine answers natively and the residual the core runs — an optional hook.                                                       |
| `records`     | `Promise<readonly Row[]>`                    | Reads the rows matching the native side of a plan — an optional hook.                                                                                            |
| `aggregate`   | `Promise<number \| undefined>`               | Computes an aggregate over the rows matching the native side of a plan — an optional hook.                                                                       |
| `stream`      | `AsyncIterable<Row>`                         | Iterates the rows matching the native side of a plan lazily — an optional hook.                                                                                  |
| `migrate`     | `Promise<void>`                              | Applies one atomic `MigrationInput` — an optional hook.                                                                                                          |
| `metadata`    | `Promise<DriverMetadata \| undefined>`       | Reads the persisted `DriverMetadata` as a deeply frozen copy — an optional hook.                                                                                 |
| `stamp`       | `Promise<void>`                              | Writes the persisted `DriverMetadata`, snapshot at entry — an optional hook.                                                                                     |
| `transaction` | `Promise<R>`                                 | Opens a native transaction scope — an optional driver hook. The driver owns acquisition, commit or rollback, release, and invalidation of the scoped capability. |
| `batch`       | `Promise<ReadonlyArray<readonly boolean[]>>` | Executes a pre-validated list of storage mutations atomically in one native transaction.                                                                         |
| `pragma`      | `SQLiteValue \| undefined`                   | Runs `PRAGMA name` with no value and returns the first value the engine answers.                                                                                 |

#### `DatabaseInterface`

`DatabaseInterface` extends `DatabaseStorageInterface` and inherits its `table` method.
The database is accepted wherever table-only storage is accepted.

`transaction` and `migrate` each take an optional `OperationOptions`, whose
`signal` is checked once, at entry.

| Method        | Returns                                      | Summary                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `table`       | `TableInterface<RowOf<T[K]>>`                | Returns the typed handle for a declared table.                                                                                                                                                                                                |
| `import`      | `DatabaseInterface<U>`                       | Defines a further shape map of tables as a typed view over the same driver and storage.                                                                                                                                                       |
| `export`      | `Readonly<Record<string, TableDefinition>>`  | Returns one portable `TableDefinition` per declared table.                                                                                                                                                                                    |
| `open`        | `Promise<void>`                              | Connects the driver eagerly, ahead of the lazy connect on first use.                                                                                                                                                                          |
| `close`       | `Promise<void>`                              | Closes the database and releases its driver.                                                                                                                                                                                                  |
| `transaction` | `Promise<R>`                                 | Runs a scope over a `DatabaseTransactionInterface`, committing when the callback fulfills and rolling back when it rejects.                                                                                                                   |
| `batch`       | `Promise<ReadonlyArray<readonly boolean[]>>` | Validates all operations synchronously before opening storage and commits them atomically in one driver batch or transaction.                                                                                                                 |
| `migrate`     | `Promise<Migration>`                         | Diffs a caller-supplied deployed schema against this database's declared schema (its `tables`, as configured) through `planMigration`, applies the resulting plan through the driver's optional `migrate` hook, and returns the applied plan. |

#### `DatabaseStorageInterface`

A root database presents this table-only view for its lifetime. A transaction
scope presents a view that cannot open, close, import, migrate, or nest a
transaction. The scoped view and every table taken from it throw `CONFLICT`
for work started after the transaction settles.

| Method  | Returns                       | Summary                                        |
| ------- | ----------------------------- | ---------------------------------------------- |
| `table` | `TableInterface<RowOf<T[K]>>` | Returns the typed handle for a declared table. |

`table(name, options)` takes `DatabaseTableOptions`: `on` registers initial `TableEventMap` listeners
on the handle's emitter, and `error` routes their throws instead of the database's `error` option.
A handle has no lifecycle verb: its emitter ends with the handle, and after the database closes
no operation runs, so no handle emits.

#### `AdmissionInterface`

The admission boundary the root database context and a transaction scope both
expose; its `accepting` data member stays in the Surface row above.

| Method  | Returns      | Summary                                                                                                             |
| ------- | ------------ | ------------------------------------------------------------------------------------------------------------------- |
| `track` | `Promise<R>` | Enters one operation into the boundary's ledger so whoever stops the boundary contains everything already accepted. |

#### `TableInterface`

The keyed methods batch by overload (one in → one out; array in → array
out) — a single verb, never `getMany` / `setAll`. `get()`, `records()`, and `scan()`
narrow every returned row through the table's contract guard, and a stored row that fails
it raises `DRIVER` with `table`, `key`, and the contract's `faults`. `count()` is
`aggregate('count')`, which reads the stored set `records()` reads while ignoring paging,
so the two agree. `records`,
`count`, `aggregate`, `scan`, `set`, `add`, `update`, and `remove` each take an
optional `OperationOptions`: its `signal` reaches every backend commit point. A list form
is one driver call that admits every row first and applies every row or none; `update`
of a list is one list `read` and one list `write`.

| Method      | Returns                              | Summary                                                                                   |
| ----------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `get`       | `Promise<T \| undefined>` (or array) | Reads one row by key, or one row per key for a list — `undefined` for each miss.          |
| `resolve`   | `Promise<T>` (or array)              | Reads one row by key, or one row per key for a list, throwing `NOT_FOUND` on a miss.      |
| `has`       | `Promise<boolean>` (or array)        | Reports whether one key exists, or one result per key for a list.                         |
| `keys`      | `Promise<readonly Key[]>`            | Lists every primary key in order.                                                         |
| `records`   | `Promise<readonly T[]>`              | Reads the rows matching an optional `QueryInput`.                                         |
| `count`     | `Promise<number>`                    | Counts the stored rows matching `input`'s conditions.                                     |
| `aggregate` | `Promise<number \| undefined>`       | Computes an aggregate over `column` across the stored rows matching `input`'s conditions. |
| `scan`      | `AsyncIterable<T>`                   | Iterates the table's rows lazily with filtering.                                          |
| `set`       | `Promise<Key>` (or array)            | Upserts one or more rows.                                                                 |
| `add`       | `Promise<Key>` (or array)            | Inserts one or more rows, throwing `CONFLICT` on a duplicate key.                         |
| `update`    | `Promise<boolean>` (or array)        | Applies a partial change to one or more rows.                                             |
| `remove`    | `Promise<boolean>`                   | Deletes one or more rows.                                                                 |
| `clear`     | `Promise<void>`                      | Empties the table.                                                                        |
| `query`     | `QueryInterface<T>`                  | Opens a fluent query builder over the table.                                              |
| `cursor`    | `Promise<CursorInterface<T>>`        | Opens a forward row cursor for bulk mutation.                                             |

#### `QueryInterface`

Each modifier mutates and returns the same builder. `condition` accepts the
portable condition directly, `order` accepts one portable order, and the
terminal methods execute the accumulated `QueryInput`. `stream` takes an
optional `OperationOptions` and ignores `order`, because rows are evaluated one
at a time.

| Method      | Returns                        | Summary                                                                          |
| ----------- | ------------------------------ | -------------------------------------------------------------------------------- |
| `condition` | `QueryInterface<T>`            | Adds one portable condition, including its explicit connector.                   |
| `order`     | `QueryInterface<T>`            | Adds one portable ordering term — a column and a direction.                      |
| `filter`    | `QueryInterface<T>`            | Adds a post-fetch JavaScript predicate.                                          |
| `limit`     | `QueryInterface<T>`            | Caps the result count.                                                           |
| `offset`    | `QueryInterface<T>`            | Skips the leading rows.                                                          |
| `collect`   | `Promise<readonly T[]>`        | Executes the accumulated read and collects every matching row.                   |
| `find`      | `Promise<T \| undefined>`      | Executes the accumulated read and returns the first match, or `undefined`.       |
| `count`     | `Promise<number>`              | Executes the accumulated read and returns the match count.                       |
| `stream`    | `AsyncIterable<T>`             | Evaluates this query's conditions / filters / offset / limit lazily, row by row. |
| `aggregate` | `Promise<number \| undefined>` | Executes a named aggregate over one column.                                      |

#### `CursorInterface`

| Method   | Returns         | Summary                                                            |
| -------- | --------------- | ------------------------------------------------------------------ |
| `next`   | `Promise<void>` | Advances to the next present row.                                  |
| `update` | `Promise<void>` | Merges changes into the row at the current position.               |
| `remove` | `Promise<void>` | Deletes the row at the current position.                           |
| `close`  | `void`          | Closes the cursor terminally, so every later operation is a no-op. |

#### `TransactionScopeInterface`

`TransactionScopeInterface` extends `AdmissionInterface`. A database transaction callback runs inside
one scope: `stop` closes admission and `drain` settles what the scope already accepted.

| Method   | Returns            | Summary                                                                                                             |
| -------- | ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `track`  | `Promise<R>`       | Enters one operation into the boundary's ledger so whoever stops the boundary contains everything already accepted. |
| `check`  | `void`             | Throws `CONFLICT` when the scope no longer admits work.                                                             |
| `stream` | `AsyncIterable<T>` | Returns an iterable whose every continuation enters the scope's ledger independently.                               |
| `stop`   | `void`             | Closes admission permanently; work already accepted continues.                                                      |
| `drain`  | `Promise<void>`    | Settles every operation already accepted, then rethrows the first failure one recorded.                             |

#### `ScopedIteratorInterface`

| Method   | Returns                      | Summary                                                      |
| -------- | ---------------------------- | ------------------------------------------------------------ |
| `next`   | `Promise<IteratorResult<T>>` | Advances the source inside the admission ledger.             |
| `return` | `Promise<IteratorResult<T>>` | Ends the source early inside the admission ledger.           |
| `throw`  | `Promise<IteratorResult<T>>` | Throws an error into the source inside the admission ledger. |

#### `VersionedDriverInterface`

`VersionedDriverInterface` extends `DriverInterface` and makes `migrate`, `metadata`, and `stamp`
required. `InMemoryDriver` implements it, and the JSON driver holds its candidate stores as this type.

| Method        | Returns                                      | Summary                                                                                                                                                          |
| ------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`        | `Promise<void>`                              | Readies the tables from a derived `TableSchema` list.                                                                                                            |
| `close`       | `Promise<void>`                              | Releases the backend.                                                                                                                                            |
| `read`        | `Promise<Row \| undefined>` (or array)       | Reads one row by key, or one row per key for a list — `undefined` for each miss.                                                                                 |
| `write`       | `Promise<void>`                              | Writes one row at a key, or each listed row at the key of the same position, applying every row or none.                                                         |
| `insert`      | `Promise<void>`                              | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists.                |
| `delete`      | `Promise<boolean>` (or array)                | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                                  |
| `keys`        | `Promise<readonly Key[]>`                    | Lists a table's keys.                                                                                                                                            |
| `scan`        | `AsyncIterable<Row>`                         | Iterates a table's rows in ascending key order.                                                                                                                  |
| `clear`       | `Promise<void>`                              | Empties a table.                                                                                                                                                 |
| `plan`        | `ReadPlan`                                   | Splits a read into the part the engine answers natively and the residual the core runs — an optional hook.                                                       |
| `records`     | `Promise<readonly Row[]>`                    | Reads the rows matching the native side of a plan — an optional hook.                                                                                            |
| `aggregate`   | `Promise<number \| undefined>`               | Computes an aggregate over the rows matching the native side of a plan — an optional hook.                                                                       |
| `stream`      | `AsyncIterable<Row>`                         | Iterates the rows matching the native side of a plan lazily — an optional hook.                                                                                  |
| `migrate`     | `Promise<void>`                              | Applies one atomic `MigrationInput`.                                                                                                                             |
| `metadata`    | `Promise<DriverMetadata \| undefined>`       | Reads the persisted `DriverMetadata` as a deeply frozen copy.                                                                                                    |
| `stamp`       | `Promise<void>`                              | Writes the persisted `DriverMetadata`, snapshot at entry.                                                                                                        |
| `transaction` | `Promise<R>`                                 | Opens a native transaction scope — an optional driver hook. The driver owns acquisition, commit or rollback, release, and invalidation of the scoped capability. |
| `batch`       | `Promise<ReadonlyArray<readonly boolean[]>>` | Executes a pre-validated list of storage mutations atomically in one native transaction.                                                                         |

#### `OrderedPageInterface`

| Method | Returns | Summary                     |
| ------ | ------- | --------------------------- |
| `add`  | `void`  | Offers one row to the page. |

#### `StreamAggregateInterface`

| Method | Returns | Summary                             |
| ------ | ------- | ----------------------------------- |
| `add`  | `void`  | Folds one value into the aggregate. |

#### `StorageRecorderInterface`

| Method    | Returns                     | Summary                                                                               |
| --------- | --------------------------- | ------------------------------------------------------------------------------------- |
| `measure` | `Promise<StorageResult<R>>` | Runs one operation and returns its value with the storage calls invoked while it ran. |

#### `DatabaseTransactionInterface`

`DatabaseTransactionInterface` extends `DatabaseStorageInterface` and adds no member: it names the
view a `transaction` callback receives.

| Method  | Returns                       | Summary                                        |
| ------- | ----------------------------- | ---------------------------------------------- |
| `table` | `TableInterface<RowOf<T[K]>>` | Returns the typed handle for a declared table. |

#### `DatabaseContextInterface`

| Method        | Returns                                      | Summary                                                                                                                                                                         |
| ------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `track`       | `Promise<R>`                                 | Enters one operation into the boundary's ledger so whoever stops the boundary contains everything already accepted.                                                             |
| `register`    | `void`                                       | Merges tables into the physical schema before the driver opens.                                                                                                                 |
| `open`        | `Promise<void>`                              | Connects the driver, refused while a transaction is active.                                                                                                                     |
| `close`       | `Promise<void>`                              | Closes the database and releases its driver, refused while a transaction is active.                                                                                             |
| `connect`     | `Promise<void>`                              | Connects the driver once and reconciles its stored version.                                                                                                                     |
| `transaction` | `Promise<R>`                                 | Runs a scope over a driver transaction, committing when the scope returns a success outcome and rolling back when it returns a failure.                                         |
| `batch`       | `Promise<ReadonlyArray<readonly boolean[]>>` | Executes pre-validated storage mutations atomically through `driver.batch` when present, else `driver.transaction`, refusing with `CONFORMANCE` when the driver offers neither. |
| `migrate`     | `Promise<Migration>`                         | Applies a caller-supplied deployed schema before the database opens.                                                                                                            |

#### `IndexedDBMigrationIteratorInterface`

| Method | Returns                                             | Summary                                                                               |
| ------ | --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `next` | `Promise<IteratorResult<IndexedDBCursorInterface>>` | Reads the store's first cursor on the first call, then continues the cursor it holds. |

#### `SQLiteConnectionInterface`

| Method    | Returns                    | Summary                                                                          |
| --------- | -------------------------- | -------------------------------------------------------------------------------- |
| `prepare` | `SQLiteStatementInterface` | Returns the cached statement for a SQL text, preparing and caching it on a miss. |

#### `SQLiteTransactionInterface`

| Method    | Returns | Summary                                                                              |
| --------- | ------- | ------------------------------------------------------------------------------------ |
| `project` | `void`  | Replaces the candidate schema and identities with the transaction's projected state. |

#### `JSONTransactionInterface`

| Method    | Returns | Summary                                                                              |
| --------- | ------- | ------------------------------------------------------------------------------------ |
| `project` | `void`  | Replaces the candidate schema and identities with the transaction's projected state. |
| `stop`    | `void`  | Settles the transaction and releases its memory store.                               |

#### `InMemoryDriver`

`InMemoryDriver` implements `VersionedDriverInterface`, so every `DriverInterface` member below
carries its `DriverInterface` contract.

| Method     | Returns                                      | Summary                                                                                                                                                     |
| ---------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`     | `Promise<void>`                              | Readies one empty store for each table of the schema, keeping the stores it already holds.                                                                  |
| `close`    | `Promise<void>`                              | Releases the backend; the in-memory driver holds no resource, so it does nothing.                                                                           |
| `read`     | `Promise<Row \| undefined>` (or array)       | Reads one deep-copied row by key, or one per key for a list — `undefined` for each miss.                                                                    |
| `write`    | `Promise<void>`                              | Writes one row at a key, or each listed row at the key of the same position, applying every row or none.                                                    |
| `insert`   | `Promise<void>`                              | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists.           |
| `delete`   | `Promise<boolean>` (or array)                | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                             |
| `keys`     | `Promise<readonly Key[]>`                    | Lists a table's keys in ascending key order.                                                                                                                |
| `scan`     | `AsyncIterable<Row>`                         | Iterates a table's rows in ascending key order, each a deep copy.                                                                                           |
| `clear`    | `Promise<void>`                              | Empties a table.                                                                                                                                            |
| `batch`    | `Promise<ReadonlyArray<readonly boolean[]>>` | Executes a pre-validated list of storage mutations atomically against cloned store maps and publishes the updated maps only after every operation succeeds. |
| `migrate`  | `Promise<void>`                              | Applies a `Migration` plan's steps against the in-memory store.                                                                                             |
| `metadata` | `Promise<DriverMetadata \| undefined>`       | Returns the persisted `DriverMetadata`, or `undefined` when the store has never been stamped.                                                               |
| `stamp`    | `Promise<void>`                              | Persists an owned snapshot for a later `metadata()` to return.                                                                                              |

#### `JSONDriver`

| Method        | Returns                                | Summary                                                                                                                                                                   |
| ------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`        | `Promise<void>`                        | Loads the JSON file when it exists and readies each table of the schema from it.                                                                                          |
| `close`       | `Promise<void>`                        | Settles every queued write, then releases the memory store.                                                                                                               |
| `read`        | `Promise<Row \| undefined>` (or array) | Reads one row by key, or one row per key for a list — `undefined` for each miss.                                                                                          |
| `write`       | `Promise<void>`                        | Writes one row at a key, or each listed row at the key of the same position, applying every row or none, then persists the file.                                          |
| `insert`      | `Promise<void>`                        | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists, then persists the file. |
| `delete`      | `Promise<boolean>` (or array)          | Deletes one row by key, or each listed row, reporting whether each row existed, then persists the file.                                                                   |
| `keys`        | `Promise<readonly Key[]>`              | Lists a table's keys in ascending key order.                                                                                                                              |
| `scan`        | `AsyncIterable<Row>`                   | Iterates a table's rows in ascending key order.                                                                                                                           |
| `clear`       | `Promise<void>`                        | Empties a table, then persists the file.                                                                                                                                  |
| `migrate`     | `Promise<void>`                        | Applies one atomic `MigrationInput` through an isolated candidate.                                                                                                        |
| `metadata`    | `Promise<DriverMetadata \| undefined>` | Returns the persisted `DriverMetadata` as a distinct deeply frozen copy, or `undefined` when none was stamped.                                                            |
| `stamp`       | `Promise<void>`                        | Persists an owned metadata snapshot for a later `metadata()` to copy out.                                                                                                 |
| `transaction` | `Promise<R>`                           | Runs an isolated native transaction callback over a candidate memory store.                                                                                               |

#### `IndexedDBDriver`

| Method      | Returns                                      | Summary                                                                                                                                           |
| ----------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`      | `Promise<void>`                              | Opens the IndexedDB database with one object store per table of the schema.                                                                       |
| `close`     | `Promise<void>`                              | Closes the IndexedDB database.                                                                                                                    |
| `read`      | `Promise<Row \| undefined>` (or array)       | Reads one row by key, or one row per key for a list in one call — `undefined` for each miss.                                                      |
| `write`     | `Promise<void>`                              | Writes one row at a key, or each listed row at the key of the same position, applying every row or none in one transaction.                       |
| `insert`    | `Promise<void>`                              | Inserts one row at a key, or each listed row at the key of the same position, rejecting `CONFLICT` with no row applied when a key already exists. |
| `delete`    | `Promise<boolean>` (or array)                | Deletes one row by key, or each listed row, reporting whether each row existed.                                                                   |
| `keys`      | `Promise<readonly Key[]>`                    | Lists a table's keys in ascending key order.                                                                                                      |
| `scan`      | `AsyncIterable<Row>`                         | Iterates a table's rows in ascending key order, read in batches.                                                                                  |
| `clear`     | `Promise<void>`                              | Empties a table.                                                                                                                                  |
| `batch`     | `Promise<ReadonlyArray<readonly boolean[]>>` | Executes a pre-validated list of storage mutations atomically inside one multi-store `readwrite` IndexedDB transaction.                           |
| `plan`      | `ReadPlan`                                   | Splits a read into the access path the engine answers and the residual the core runs.                                                             |
| `records`   | `Promise<readonly Row[]>`                    | Reads the rows matching the native side of a plan along the access path it picks.                                                                 |
| `aggregate` | `Promise<number \| undefined>`               | Computes an aggregate over the rows matching the native side of a plan.                                                                           |
| `stream`    | `AsyncIterable<Row>`                         | Iterates the rows matching the native side of a plan lazily, read in batches.                                                                     |
| `migrate`   | `Promise<void>`                              | Applies a `Migration` plan by reconnecting at a bumped version and running the plan's steps inside the wrapper's `upgrade` hook.                  |
| `metadata`  | `Promise<DriverMetadata \| undefined>`       | Returns the persisted `DriverMetadata`, or `undefined` when the store has never been stamped.                                                     |
| `stamp`     | `Promise<void>`                              | Persists an owned metadata snapshot for a later `metadata()` to return.                                                                           |

#### `DriverIterator`

| Method   | Returns                      | Summary                                                                                      |
| -------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| `next`   | `Promise<IteratorResult<T>>` | Advances the source, running the guard before and after, and ends terminal on a failure.     |
| `return` | `Promise<IteratorResult<T>>` | Ends the source early, attempting its cleanup once, and leaves the iterator terminal.        |
| `throw`  | `Promise<IteratorResult<T>>` | Throws an error into the source, or discards it and rethrows when the source has no `throw`. |

#### `IndexedDBBatchIterator`

| Method | Returns                                   | Summary                                                                                                                                        |
| ------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `next` | `Promise<IteratorResult<readonly Row[]>>` | Reads the next batch past the position the previous batch reports, finishing after a batch with no position, an empty batch, or the row limit. |

#### `RecordedStorage`

| Method   | Returns                                | Summary                                                                                                     |
| -------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `read`   | `Promise<Row \| undefined>` (or array) | Reads one row by key, or one row per key for a list, reporting the keys and the rows returned.              |
| `write`  | `Promise<void>`                        | Writes one row at a key, or each listed row at the key of the same position, reporting the keys addressed.  |
| `insert` | `Promise<void>`                        | Inserts one row at a key, or each listed row at the key of the same position, reporting the keys addressed. |
| `delete` | `Promise<boolean>` (or array)          | Deletes one row by key, or each listed row, reporting the keys addressed.                                   |
| `keys`   | `Promise<readonly Key[]>`              | Lists a table's keys, reporting the rows counted as the keys returned.                                      |
| `scan`   | `AsyncIterable<Row>`                   | Iterates a table's rows, reporting each row the consumer pulls.                                             |
| `clear`  | `Promise<void>`                        | Empties a table, reporting the call.                                                                        |

#### `ScopedStorage`

| Method   | Returns                                | Summary                                                                                                        |
| -------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `read`   | `Promise<Row \| undefined>` (or array) | Reads one row by key, or one row per key for a list, after the guard admits the call.                          |
| `write`  | `Promise<void>`                        | Writes one row at a key, or each listed row at the key of the same position, after the guard admits the call.  |
| `insert` | `Promise<void>`                        | Inserts one row at a key, or each listed row at the key of the same position, after the guard admits the call. |
| `delete` | `Promise<boolean>` (or array)          | Deletes one row by key, or each listed row, after the guard admits the call.                                   |
| `keys`   | `Promise<readonly Key[]>`              | Lists a table's keys after the guard admits the call.                                                          |
| `scan`   | `AsyncIterable<Row>`                   | Iterates a table's rows, running the guard before each continuation.                                           |
| `clear`  | `Promise<void>`                        | Empties a table after the guard admits the call.                                                               |

## Contract

These invariants hold across the core database source tree ↔ this guide:

1. **Doc ↔ public entry bijection.** Every `function` / `const` / `class` /
   `interface` / `type` row in the `## Surface` tables is reachable from the
   `src/core`, `src/server`, or `src/browser` entry barrel, and every reachable
   public export appears as a Surface row — compiler-resolved and exhaustive in
   both directions (see `.claude/rules/documentation.md` § Parity). Every class
   is exported from its entry barrel beside the `*Interface` it implements.
2. **A table is a contract.** Every write is admitted whole through the
   table's compiled contract — `set` / `add` / `update` run the row through
   Contract's `admitValue`, which enforces types and constraints such as
   `min` / `pattern` and repairs nothing. A row that carries an undeclared
   top-level column, omits a required column, or holds a mistyped value such
   as `'36'` for an integer column throws `VALIDATION`; the table never
   removes a column to admit the rest. A caller that wants a lossless repair
   runs `repairValue(table.contract, row)` before the write. A
   `rawShape` column admits any defined value, so the nested keys of a JSON
   column never refuse. Reads are narrowed back to the table's row type
   through the guard — never an `as` (see `AGENTS.md` § Non-negotiable
   rules). The row type is the shape's `Infer`, so a `tables` map types every
   table from one declaration. A refusal's context carries `table` and
   `faults`, the `AuditFault` list `admitValue` returned, and its message
   names the table and every fault through Contract's `describeFaults`
   function, bounded by `FAULT_TEXT_LIMIT`. A fault's `received` member and the message carry Contract's
   JSON-encoded, length-capped rendering of the received value; the rejected
   row and the parser cause never enter the message, context, serialized
   error, or table events.
3. **Native first.** A driver answers every part of a read or a write with its engine's
   native operation wherever the engine has one, and the core runs its own engine only over
   the residual a driver's plan returns. The rule's home is the `DriverInterface` doc block,
   which also states the plan invariants; this guide states it nowhere else. `open` hands the
   driver a derived `TableSchema[]` (each table's `columns`, their portable `ColumnStorage`
   through `shapeToColumnStorage`, the `primary` key, and declared `indexes`) so a native
   backend can build real tables and indexes; a scan-only backend reads only `name`. A
   driver declares its native coverage per read through `plan`, which returns a `ReadPlan`;
   `Table` calls `records`, `stream`, and `aggregate` with `plan.native` only, and runs the
   residual through `matchesQuery`, `compareOrderKeys`, and `sortRows`, folding a residual
   aggregate as its rows stream. A read
   is wholly native when `residual` equals `{}`. `scanDriver` checks every plan's invariants,
   the transaction capability's mirror of the native members, and a differential of each
   planned driver against the core engine over `scan`. The following table rules where
   each clause runs in this release:

   | Clause                                                                  | `SQLiteDriver`                                                                                                                                                                                                                                                                        | `IndexedDBDriver`                                                                                                                                                                                                                                                                                                                                                                                                   | `InMemoryDriver`, `JSONDriver`                                          |
   | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
   | Every operator on a flat `text`, `integer`, `real`, or `boolean` column | Native under every flag combination, with the null forms chosen from the column's flags (`below` and `to` on a required column compile to a bare `<` or `<=`, so a range bounds its index at both ends); `starts` is an index range and `any` / `none` bind one `json_each` parameter | One access path when every connector is `and`, ranked by rule: primary-key `equals` or `any`; a compound index matched on two or more columns; a single-column index with `equals` or `any`, or a compound index whose leading column alone an `equals` binds; then a range or `starts` on the primary key or an index. `below` and `to` read an index only on a required column. The other conditions are residual | Residual over `scan`                                                    |
   | A nested path; a `json` or `blob` column                                | A prefilter for `equals`, `not`, `any`, and `none` with scalar operands on a nested path under a `json` head, which the core rechecks; residual otherwise                                                                                                                             | Residual                                                                                                                                                                                                                                                                                                                                                                                                            | Residual over `scan`                                                    |
   | An `or` fold                                                            | Native when every condition is; otherwise wholly residual                                                                                                                                                                                                                             | Residual                                                                                                                                                                                                                                                                                                                                                                                                            | Residual over `scan`                                                    |
   | Order                                                                   | Native on a flat column; a column that is both optional and nullable sorts behind a rank of absence, `null`, then its values                                                                                                                                                          | Native on the primary key, on a point of an index, and on the access path's index when the order is its unbound required columns in one direction; otherwise residual                                                                                                                                                                                                                                               | Residual over `scan`                                                    |
   | Page                                                                    | `LIMIT` and `OFFSET` when the residual holds no condition and no order                                                                                                                                                                                                                | `records(range, limit)`, or a cursor with `advance(offset)`, when the residual holds no condition and no order; otherwise residual, stopping the stream at `offset + limit` matches                                                                                                                                                                                                                                 | Residual over `scan`                                                    |
   | `count`                                                                 | `COUNT(*)` when the residual holds no condition                                                                                                                                                                                                                                       | `count(range)`, a sum of counts for `any`, when the residual holds no condition                                                                                                                                                                                                                                                                                                                                     | Residual over `scan`                                                    |
   | `sum`, `average`, `minimum`, `maximum`                                  | Native on an `integer` or `real` column that is not both optional and nullable; `sum` is `TOTAL`, `NULL` over no value                                                                                                                                                                | `minimum` and `maximum`: the first entry of the column's index on a required `integer` or `real` column, when the residual holds no condition; `sum` and `average`: residual                                                                                                                                                                                                                                        | Residual over `scan`                                                    |
   | Transaction                                                             | `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`; the scoped capability declares `plan`, `records`, `stream`, and `aggregate`                                                                                                                                                                | The core's before-image journal                                                                                                                                                                                                                                                                                                                                                                                     | `JSONDriver`: native; `InMemoryDriver`: the core's before-image journal |

   The rule fixes these semantics on every driver: text order and text ranges are the
   engine's binary order, so SQLite orders by code point where the core orders by UTF-16
   code unit, and the two differ only between a supplementary-plane character and one in
   U+E000 to U+FFFF; `like` folds ASCII letters only, and `_` and `?` match one code point;
   ties resolve by primary key in the direction of the final order term; `sum` and
   `average` on a numeric column are the engine's arithmetic, and SQLite's `sum` is its
   floating-point `TOTAL`, which an integer sum past 2^53 reads as without raising. Every write is admitted
   through the contract, so every stored row conforms; a returned stored row that fails the
   contract raises `DRIVER`, and SQLite raises `DRIVER` for a stored value that does not
   match its column's declaration. `InMemoryDriver` lacks a native `transaction?`, so the
   core's journal carries its transactions; `JSONDriver` does implement
   `transaction?` — it clones the committed memory/schema/metadata into an
   isolated candidate, passes only that candidate's capability to the callback,
   and publishes it with one atomic file replacement only when the callback
   fulfills. Rejection or persistence failure discards the candidate, leaving
   committed memory, metadata, and file bytes exact; nesting and root operations
   while active throw `CONFLICT`. Root `scan` / `stream` iterators created
   before a JSON or SQLite transaction guard every continuation before and
   after the underlying read. Resuming one while the transaction is active
   throws `CONFLICT`, discards any concurrently produced row, cleans the source
   exactly once, and terminalizes the iterator; the transaction and driver
   remain usable. Memory and IndexedDB need no equivalent root wrapper because
   neither exposes a callback transaction. `Database.transaction` over a `JSONDriver`
   therefore prefers this native path over the journal. Both reference drivers also
   implement the paired `metadata?` / `stamp?` — `InMemoryDriver` in-process only
   (the owned `DriverMetadata` snapshot lives in instance memory), `JSONDriver` persisted:
   the file is `{ metadata?: DriverMetadata, tables }`, with `metadata` present only
   once the store has been `stamp`ed at least once (an old, pre-versioning
   file — bare `{ tables }` — reads back as unstamped, that is, `metadata()`
   resolves `undefined`; a bare `{ tables }` document is therefore unstamped). A `JSONDriver` write-path
   fault (`mkdir` / `writeFile` / `rename` failing during `#serialize`)
   surfaces as a `DatabaseError` `DRIVER` after temporary-file cleanup; its
   context carries `path` and the native `cause`. If that cleanup also fails,
   the top-level `DRIVER` context is exactly the persistence evidence
   `{ path, temp, cause, cleanup }`; a precommit abort remains an `ABORTED`
   `DatabaseError` nested at `cause`, while cleanup failure determines the
   top-level code. Durable reads fail closed: only a proven absent JSON path or
   absent native metadata record is fresh. A fresh SQLite/IndexedDB store may create
   missing declared tables/stores while retaining unrelated physical objects. Once
   metadata exists, every table/store in its persisted schema must already exist
   physically: SQLite throws
   `DatabaseError('DRIVER', 'Stored SQLite table is missing')` before any DDL in its
   open transaction, and IndexedDB throws
   `DatabaseError('DRIVER', 'Stored IndexedDB store is missing')` before its final
   open. Extra tables and stores remain allowed, apart from an IndexedDB index the deployed
   schema does not declare, which open drops; SQLite may reconstruct a missing declared index
   because the table and its records still exist, and a writable SQLite open also drops each
   created index of a deployed table that the deployed schema no longer declares. IndexedDB
   captures the bootstrap connection's exact stores and version in the same
   lifetime, then pins the persisted final open to that version, or to the next one when
   it drops an undeclared index; a concurrent versionchange makes the stale open reject
   instead of silently bumping and recreating storage. Existing unreadable, malformed, structurally incompatible,
   or physically incomplete state throws `DRIVER` without publishing a handle or
   attempting table/store repair; after external repair, the same driver instance
   may retry `open`.
   `SQLiteDriver` and
   `IndexedDBDriver` each implement `migrate?` natively and treat `MigrationInput` as one commit unit:
   `SQLiteDriver` applies schema, rows, and optional metadata inside one native
   SQLite transaction (`stepToSQL` projects each step's DDL), while a migration
   invoked inside an existing callback transaction uses one fixed internal
   savepoint SQL literal. The published `@orkestrel/sqlite` wrapper
   intentionally exposes raw `execute` but no savepoint manager; the savepoint
   contains a caught inner migration so it cannot leak partial DDL and the
   outer transaction remains active for unrelated work.
   `IndexedDBDriver` performs a non-empty plan in one versionchange transaction,
   writing `metadata` in that same upgrade; a metadata-only input uses one ordinary
   `__metadata__` readwrite transaction. A `column.remove` step that meets a stored
   value which is not a record fails the migration closed with `MIGRATION` and
   nothing is rewritten. Both implement the paired `metadata?` /
   `stamp?` into a reserved store name a user table must avoid:
   `SQLiteDriver` uses a single-row `_metadata` table (`METADATA_TABLE`), and
   `IndexedDBDriver` uses an out-of-line `__metadata__` store (`METADATA_STORE`), which no
   table reaches. `SQLiteDriver` implements
   `transaction?` as a callback-scoped real `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`;
   the capability performs reads, writes, migration, and metadata work inside
   that one native transaction, then becomes invalid. `IndexedDBDriver`
   deliberately omits `transaction?`: an `IDBTransaction` can auto-commit when
   control yields to a non-IDB `await`, so arbitrary callback awaits cannot
   truthfully remain inside one native transaction. It also omits `aggregate?`, so every
   aggregate it plans stays residual.

4. **Total query helpers; the equality family is structural, not ranked.**
   `compareValues`, `matchesCondition`, and `matchesQuery` never throw — a
   type mismatch is a non-match there, which invariant 15 keeps from any read of a table,
   and the comparator is a total order (it
   never returns `NaN`), mirroring the contracts guards' totality (see
   `.claude/rules/patterns.md` § Validation and contracts). The range
   operators (`above` / `below` / `from` / `to` /
   `between`) still rank through `compareValues`'s total order (which
   collapses every object/array to one rank-5 bucket). The equality-family
   operators (`equals` / `not` / `any` / `none`) instead compare through
   `equalsValue` — structural equality by SameValueZero leaves, so `equals` on
   an object/array compares field-by-field rather than by reference or rank,
   and `NaN` equals `NaN` under `equals` / `any` (it never matched anything
   under the old rank-based comparison).
5. **Scoped transactions, with explicit admission and drain.**
   `transaction(scope, options?)` checks `options?.signal` once at entry, then
   gives `scope` a `DatabaseStorageInterface`: a table-only view backed by a
   scoped `StorageInterface`. Every operation accepted while the callback
   is active is tracked, and settlement waits for that whole accepted operation
   graph to drain — not only the promise the callback returns. A rejected
   accepted operation aborts the transaction even when caller code catches that
   rejection. If the callback itself throws synchronously or rejects
   asynchronously, that exact reason wins over a drain error; otherwise the
   first tracked failure becomes the transaction error.
   Admission closes when the callback returns, so later work conflicts rather
   than escaping settlement. Each `scan` / `stream` continuation is tracked
   independently: an in-flight `next()` drains, but an idle iterator does not pin
   commit, and a continuation requested after settlement throws `CONFLICT`.
   Root tables (including imported views), `open`, `close`, `migrate`, and
   nesting throw `CONFLICT` while the scope is active; the scoped view, its
   tables, queries, cursors, and streams also throw `CONFLICT` after settlement.
   When the driver implements `transaction?(scope)`, the driver owns
   acquisition, commit on fulfillment, rollback on rejection, release, and
   invalidation. Otherwise the core's before-image journal records the prior row of each
   key the scope writes or deletes, on its first touch, and restores those keys on
   rejection; a `clear` journals its table alone, and reads go to the driver, so a native
   read sees the scope's writes. It gives rollback on rejection and no crash atomicity. Either path emits the identical `transaction` / `commit`
   lifecycle; `rollback(error)` is emitted only when rollback completed and the
   original scope/drain error remains the propagated rejection, never when
   cleanup itself replaced that error.
6. **Observation is a pure side-channel.** The core `Database` owns a
   typed `emitter` (`DatabaseEventMap` — `open` / `close` / `transaction` /
   `commit` / `rollback` / `migrate`) and each `Table` owns one (`TableEventMap` —
   `write` / `remove` / `clear`, key only, no value payload to avoid heavy
   fan-out / leaking row data). Every event is emitted directly (the
   `.claude/rules/patterns.md` § Listener isolation convention: the emitter
   isolates a listener throw, routing it to its
   own `error` handler — the `error` option, surfaced as `(error, event)`,
   not a domain event — itself re-entrancy-guarded) strictly after the
   relevant transition — `commit` only after a scope succeeds, `rollback`
   only after restoration succeeds and the observed error is the same rejection
   that propagates (a cleanup failure is not mislabeled as a rollback), a
   `write` / `remove` / `clear` only after the driver op
   completes. So a buggy observer can never corrupt a write or a
   transaction: the committed state stays intact, the rollback still
   restores, and the original transaction error still propagates (proven by
   the emit-safety tests). Reads / queries / counts are not emitted (a
   reader does not mutate, and those paths are too hot). The observation
   lives in the core layer; the drivers stay storage primitives. `close`
   destroys the database emitter last, after its `close` event and even when
   the driver refuses to close, so a listener registered before `close`
   receives nothing after it. `table(name, options)` takes `DatabaseTableOptions`:
   `on` registers initial listeners on that handle's emitter, and `error`
   routes their throws instead of the database's `error` option. A handle has no
   lifecycle verb: its emitter ends with the handle, and after the database closes
   no operation runs, so no handle emits.
7. **Views share a driver.** A database is a typed view over a set of tables
   on one driver. `import(tables)` returns a new view of only those tables
   over the **same** driver (sharing storage and transactions); `export()`
   emits a portable `TableDefinition` per table — `schema` is the universally
   portable JSON Schema, `columns` re-imports losslessly through `import` within
   a TypeScript environment.
8. **Doc ↔ source method bijection.** Every behavioral interface's
   `## Methods` table lists exactly its public methods (call-signature
   members) — exhaustive, both directions — and each implementing class
   (`Database` / `InMemoryDriver` / `JSONDriver` / `SQLiteDriver` /
   `IndexedDBDriver` / `Table` / `Query`) implements
   every required method and adds none beyond the interface (optional members
   like `records?` / `aggregate?` / `transaction?` / `stream?` /
   `migrate?` / `metadata?` / `stamp?` may be omitted). `InMemoryDriver` and
   `JSONDriver` both omit `records?` / `aggregate?`, and both
   implement `stream?` / `migrate?` / `metadata?` / `stamp?`; `InMemoryDriver` still
   omits `transaction?` (the core's journal carries its scopes) while `JSONDriver`
   implements `transaction?` too (isolated candidate state plus one atomic
   publish on callback fulfillment). `SQLiteDriver` implements every optional hook — `records?` /
   `aggregate?` / `transaction?` / `stream?` / `migrate?` / `metadata?`
   / `stamp?` — the fully-native backend. `IndexedDBDriver` implements
   `records?` / `aggregate?` / `stream?` / `migrate?` / `metadata?` / `stamp?` but
   omits `transaction?` by IndexedDB's nature, not by
   choice (see `.claude/rules/documentation.md` § Parity). A renamed / added /
   removed method breaks the gate
   until the table is reconciled.
9. **Abort is a shared gate, not per-method reinvention.**
   `checkAbort(signal)` is the one place `ABORTED` is thrown — a no-op for
   `undefined` or a live signal. `records` / `count` / `aggregate` check it
   at entry; `TableInterface.scan` and `QueryInterface.stream` check it
   before each yield (so an abort mid-iteration stops promptly) and ignore
   `order` (streaming yields driver key-order; sorted output stays
   `records()`'s job). Breaking out of a stream early (`break`) closes the
   underlying source. Each call to `scan` / `stream` returns a fresh
   iterable — reusing a `QueryInterface` across calls never leaks state
   between them. `set` / `update` route through `write`, `add` through the
   required atomic `insert`, and `remove` through `delete`; all carry the same
   `OperationOptions` to the real backend commit point. An abort while the shared lazy open is pending
   rejects that mutation promptly; the open may finish for other waiters, but
   the rejected mutation never dispatches later. Memory and SQLite re-check
   immediately before their synchronous mutation. IndexedDB runs each point
   mutation in one explicit readwrite transaction and aborts that transaction
   only while it is active. JSON queues each nontransactional point mutation
   through preimage capture, staging, atomic rename, and success or restoration;
   queued aborts never start, active precommit aborts restore memory and clean
   the temp file before rejection, and reads wait behind that unit. Once an
   commit point that cannot be aborted (`SQLite` call entry, IndexedDB transaction
   completion, JSON `rename` dispatch) has won, the operation awaits and reports its real
   result; a late signal cannot convert success to `ABORTED`. A batch is one driver call,
   so an abort ahead of its commit point applies no row of it.
10. **Key generation is host-neutral and overridable.** When an optional
    primary column is omitted, a table uses global `crypto.randomUUID()`.
    `DatabaseOptions.generator` (a `KeyFunction`) authoritatively replaces
    that default, which is required for numeric generated primaries. An
    explicit primary value always wins and never invokes the generator.
11. **Atomic migration input, plus opt-in versioned reconciliation.**
    `planMigration(deployed, declared, from?, to?)` structurally diffs two
    `TableSchema[]` into an ordered `Migration` plan (`table.add` /
    `table.remove`, then each shared table's `column.add` / `column.remove`
    / `index.add` / `index.remove`). A driver receives
    `driver.migrate?.({ plan, metadata? })`: one `MigrationInput` whose schema
    changes and optional target metadata publish atomically. A step
    referencing an unknown table throws
    `DatabaseError('MIGRATION')`; so does a `column.add` / `column.remove`-adjacent
    shared column whose declared `storage`, `optional`, or `nullable` differs between
    `deployed` and `declared` (an in-place storage/optionality/nullability change is not
    auto-migrated — the JSDoc on `planMigration` documents the manual path:
    add a new column, copy/convert the data, then remove the old one).
    A `column.add` that is required and non-null is rejected before DDL because
    existing rows cannot satisfy it without an explicit data backfill; add an
    optional or nullable column first, populate it, then tighten the schema
    through an explicit application-managed migration.
    `Database.migrate(deployed, options?)`
    is the explicit pre-open migration path. It diffs `deployed` against the
    database's own declared `tables`, applies the resulting plan through the
    driver's `migrate?` hook (throwing `MIGRATION` when the driver lacks
    one), emits the `migrate` event on success, and returns the applied
    plan — `options?.signal` is checked once, at entry, throwing `ABORTED`
    on an already-fired signal. The explicit path opens the caller-declared
    deployed physical schema, applies the migration (including target metadata
    when `version` is configured), and publishes `open` as one readiness
    transition. It is an alternative admission path, so the same handle does
    not run a second automatic reconciliation. A failed explicit apply remains
    the exact readiness failure for ordinary table/open work until another
    explicit `migrate` succeeds; `close` remains available. `migrateRows` is the pure per-table row
    transform (`column.remove` drops the field from a fresh copy of each
    row; the other operations act on storage shape, not row shape, so they
    are no-ops here) — a driver's own `migrate` decides how to apply it to
    stored rows. This caller-driven path remains the way to migrate against
    an unversioned driver (one that implements neither `metadata` nor `stamp`),
    which still owns knowing what is deployed. A driver that does
    implement both `metadata` and `stamp` can instead opt into automatic
    reconciliation by passing `DatabaseOptions.version`. A versioning driver's
    `open()` first discovers persisted `DriverMetadata.schema` and opens that
    deployed physical schema; it must not pre-create the target schema before
    reconciliation. `Database.open()` then compares deployed metadata with the
    declared version inside the same lazy-connect chain. A fresh store
    (`metadata()` is `undefined`) stamps `{ version, schema }` for next time. A
    stored version below the declared one computes the plan from the persisted
    schema and passes `{ plan, metadata: { version, schema } }` to `migrate`, so
    schema, rows, and new metadata commit or roll back together. A stored
    version above the declared one throws `MIGRATION`. At an equal version,
    the persisted and declared schemas must still match; drift throws
    `MIGRATION`, while an exact match is a no-op with no metadata rewrite.
    Comparison canonicalizes table order, column order, and the outer index-list
    order, while preserving each compound index's inner column order because
    `['city', 'age']` and `['age', 'city']` are different indexes.
    `version` left unset, or set against a non-versioning driver, leaves
    `open()` unchanged — versioning is opt-in per driver and per database.
    Versioning drivers own the migration input's atomicity even when they do
    not expose a general callback `transaction` hook. On a fresh handle, call
    either `open()` for metadata-driven reconciliation or `migrate(deployed)`
    for caller-driven reconciliation. Both converge on the same declared schema
    and publish readiness once.
12. **Driver conformance.** `conformDriver(factory)` is a framework-agnostic
    battery (no test-runner import) any new `DriverInterface` backend can run
    against itself — a smoke script, a unit test, or a new driver's own
    README all call it the same way. It opens the fixed `users` and `posts`
    schema per phase (calling `factory()` fresh each time so failures stay
    isolated) and verifies the required surface's invariants (copy-in/copy-out
    isolation, upsert-overwrite, key-ordered `keys`/`scan`, the batch invariants (a list
    read in key order, a list write that applies every row, a list insert with a conflicting
    final member and a mismatched batch that apply none, a list delete that reports each key
    once), the journal's round trip of prior rows, a non-`id` primary key, structural round-tripping through `equalsValue`), then
    presence-gates the optional `migrate?` / `stream?` / `transaction?`
    hooks when the driver implements them. Its `insert-atomic` phase requires two simultaneous
    same-key inserts to produce one commit and one `CONFLICT` whose `context.duplicate` is
    `true`, and, when `transaction` exists, a `CONFLICT` from an insert into a settled scope to
    carry no `context.duplicate`. The battery's `write-read` phase
    is deepened with nested-field checks (a written row's nested object/array
    fields must copy-in/copy-out isolated, not only its top-level fields),
    and the journal phase asserts the same nested isolation for a list read whose rows the
    journal restores — a driver that shallow-copies anywhere in its write/read/scan
    boundary fails conformance (`InMemoryDriver` passes by deep-copying through
    `structuredClone` at every one of those boundaries). The first violated
    invariant throws a `CONFORMANCE` `DatabaseError` naming the failed check.
13. **Backend faults surface as `DatabaseError`, never raw.** No native
    wrapper error (a SQLite fault, an IndexedDB `DOMException`) crosses a
    `DriverInterface` implementation — `SQLiteDriver` and `IndexedDBDriver`
    each map every backend fault to a `DatabaseError` at the boundary
    (`#guard` internally on the SQLite side; `mapIndexedDBError` /
    `mapMigrationError` on the IndexedDB side), preserving the original
    error as `context.cause`. Every driver marks a duplicate-key `CONFLICT` with
    `context.duplicate` set to `true`, and no other `CONFLICT` carries the field: a `CONFLICT`
    from an active transaction, a settled scope, or an open that has already started reads
    without it, so a caller tells a duplicate key from a scope refusal by `context.duplicate`
    rather than by the message. `SQLiteDriver`: a constraint violation maps to
    `CONFLICT`, marked `duplicate` only for the extended codes `SQLITE_CONSTRAINT_PRIMARYKEY`
    (1555) and `SQLITE_CONSTRAINT_UNIQUE` (2067), so a `NOT NULL` failure (1299) reads
    `CONFLICT` without the field; a closed-connection fault to `CLOSED`, a busy database (`SQLITE_BUSY`, another
    connection's lock) to `DRIVER` with a `retryable` context flag, and anything else to
    `DRIVER`, `SQLITE_LOCKED` included: a lock the same connection holds, such as an open
    stream under a `migrate` that drops an index, carries no `retryable` flag, and its
    `context.cause.context.errcode` is 6.
    Public `close()` crosses that same boundary, and a zero-timeout exclusive lock rejects a
    write as retryable `DRIVER` with `context.code === 'BUSY'`, retaining the actual
    `SQLiteError` only at `context.cause`.
    `IndexedDBDriver`: a constraint violation maps to `CONFLICT` with `context.duplicate`
    `true`; a closed/not-open/invalid-state fault to `CLOSED`; a quota fault to
    `DRIVER` with `code: 'QUOTA'`; `migrate`'s versionchange path remaps an
    upgrade fault to `MIGRATION`; anything else to `DRIVER`. A blocked open
    or versionchange is nonterminal and remains pending until the competing
    connection closes, rather than surfacing as an error.
14. **The reserved metadata table/store is a hard guard, not a naming
    convention.** `SQLiteDriver.open` throws `DatabaseError('VALIDATION')`
    when the declared tables include one literally named `_metadata`
    (`METADATA_TABLE`); `IndexedDBDriver.open` does the same for `__metadata__`
    (`METADATA_STORE`) — a collision is caught at `open`, not discovered later
    as corrupted metadata. Because both drivers derive their index names from
    a length-prefixed scheme (`deriveSQLiteIndexName` for SQLite,
    `deriveIndexedDBIndexName` for IndexedDB) to stay collision-free across
    compound indexes. A writable SQLite open drops every created index of a deployed table
    whose name its deployed schema does not derive, an old-named index included; an IndexedDB
    store created under an older naming scheme leaves its old-named indexes orphaned
    (unreferenced, harmless) on reopen — they are never queried and never collide, but a
    storage audit may notice them.

15. **Every read passes the query door.** `records`, `count`, `aggregate`, `scan`, and each
    `query()` terminal, a filtered `aggregate` included, admit a copy of their read after the
    driver is ready and before any driver call, and read only that copy, so a change the
    caller makes afterward never reaches the read. Only an absent read (`undefined`) skips
    the door; `null` refuses. The shape-derived guard of `queryInputContract` holds the
    structure: each condition is a union keyed on `operator` that fixes the arity of
    `values`, `like`, `glob`, `starts`, and `ends` take a string operand, a column is a name
    or a non-empty list of strings, `connector` and `direction` are their literals, `limit`
    and `offset` are nonnegative integers, and every object refuses an undeclared key. A pass
    over the table's columns holds the schema facts: the leading column of a condition, an
    ordering term, and the aggregate column is declared; a nested path descends only a
    `json` column; an operand matches its column's storage class (a string for `text`, a
    number for `integer` and `real`, a boolean for `boolean`, any value on `json`); `null`
    stands only on a nullable column and `undefined` only on an optional one, each for
    `equals`, `not`, `any`, and `none`, never under a range operator; `like`, `glob`,
    `starts`, and `ends` read a `text` or `json` column; the aggregate operation is one of
    `AGGREGATE_OPERATIONS`; and every string operand is well-formed UTF-16, on a `json`
    column and under a nested path too. The pass reads no refinement: integer-ness, bounds,
    patterns, and literal membership stay the contract's. A literal whose members span more
    than one class is `json` storage, as a union is. A refusal is `VALIDATION` whose context
    carries `table` and `faults`: the guard's `admitValue` faults, computed only after the
    guard refuses, then the faults of the column pass, which also runs when the guard refuses
    and skips each condition and ordering term a guard fault names, so one refusal names every
    fault once. The message is a header and the contract's `describeFaults` rendering, bounded
    by `FAULT_TEXT_LIMIT`. When the column pass reports, the header and the context add the
    `column` its first fault names, and the `operator` when the guard admitted the read, and
    the header lists the declared columns. An aggregate is admitted as a copy with its read, and
    the table computes from that copy. A lone surrogate in a written `text` value or in a key
    is `VALIDATION` with `table` and `column` on every driver, because SQLite stores it as
    U+FFFD and reads back a changed value; a `json` cell holding one round-trips, because
    `JSON.stringify` escapes it.

What ships is the **core in-between** (schema-aware: `open` receives a
derived `TableSchema[]`, with `shapeToColumnStorage` mapping each column's shape), its
reference `InMemoryDriver`, and the persistent `JSONDriver`, `SQLiteDriver`, and
`IndexedDBDriver` backends. `JSONDriver` in `src/server` is a decorator over
`InMemoryDriver` that loads/flushes a single JSON file — every primitive
delegates to the inner memory driver, so querying, key-order `scan` / `keys`,
and the all-or-nothing batches are inherited unchanged; `JSONDriver.migrate`
additionally persists the migrated state, and every flush is atomic — written
to a sibling temp file and `rename`d onto the target path, so a crash mid-flush
can never truncate or corrupt the previous good file. Outside a `transaction`,
`JSONDriver` still flushes once per mutation (`write` / `insert` / `delete` /
`clear`); its native `transaction?(scope)` clones committed rows, schema, and
metadata into an isolated candidate. The callback can observe only that
candidate; fulfillment serializes it once and publishes memory only after the
atomic file replacement, while rejection or persistence failure discards it
without changing committed state. Nested transactions, root operations while
active, and a captured capability used after settlement throw `CONFLICT`.
`SQLiteDriver`, also in `src/server`, is the
fully-native, **trusted-mode** backend on the published `@orkestrel/sqlite`
wrapper — real typed `CREATE TABLE` / `CREATE INDEX` DDL, native
`records?` / `aggregate?` / `stream?` compiled straight to SQL,
real `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` transactions, atomic DDL migration
(`stepToSQL`; a root input uses one native transaction, while an input inside
an existing callback transaction uses the guarded fixed internal savepoint
literal for caught-inner-failure containment while the outer transaction stays
active),
and a reserved
`_metadata` table (`METADATA_TABLE`) for `metadata?` / `stamp?` versioning — every
optional `DriverInterface` hook, none skipped. `IndexedDBDriver` in
`src/browser`, on the published `@orkestrel/indexeddb` wrapper, is the
persistent browser backend — `planIndexedDBQuery` keeps native the one access path
`findAccessPlan` ranks first, with the order, page, `count`, `minimum`, and `maximum` that
path serves, and leaves the rest of the read residual for the core engine; `migrate?` applies a non-empty plan
and its metadata in one versionchange transaction, and `metadata?` / `stamp?`
persist into a reserved
`__metadata__` store (`METADATA_STORE`) — it omits `transaction?` because arbitrary
callback awaits outlive an auto-committing `IDBTransaction`. The core
`Database` / `Table` are also **observable** — each owns a typed `emitter`
(`DatabaseEventMap` / `TableEventMap`) carrying the transaction +
per-row lifecycle (see [Observing](#observing)); a driver stays a storage
primitive (the observation lives in the core layer above it).

## Patterns

### Declaring tables in options

Declares two tables with per-column contracts, a non-default primary key, and a secondary index, then reads back each table's resolved primary column:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, literalShape, optionalShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	name: 'app',
	tables: {
		// Each table's value is its columns — wrapped in an `objectShape` for you.
		users: {
			id: stringShape(),
			name: stringShape({ min: 1 }),
			age: integerShape({ min: 0 }),
			role: literalShape(['admin', 'member', 'guest']),
			bio: optionalShape(stringShape()), // nested object columns still use objectShape
		},
		posts: { slug: stringShape(), title: stringShape() },
	},
	primary: { posts: 'slug' }, // default primary column is 'id'
	indexes: { posts: [['title']] }, // secondary indexes — contracts don't express them
})

const users = db.table('users') // hold the handle; reuse it
const posts = db.table('posts')

users.primary // 'id' — the default primary column
posts.primary // 'slug' — the declared override
```

Each `indexes` entry is one (possibly compound) index of column names; they
flow into each table's derived `TableSchema`. Neither driver here declares a
native index, so both ignore them; SQLite and IndexedDB build a native index from each
supported declaration, and IndexedDB drops at open an index the declaration no longer names.

### Swapping the driver

The `tables` declaration and every call against the database are identical
across backends — only the `driver` changes, so the same code runs in tests
and in production. Pick the driver per environment and pass it to
`createDatabase`:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database' // tests / ephemeral — no I/O
import { createJSONDriver } from '@orkestrel/database/server' // node — persisted to a file
import { integerShape, stringShape } from '@orkestrel/contract'

const driver =
	process.env.NODE_ENV === 'test' ? createInMemoryDriver() : createJSONDriver('data/app.json')
const db = createDatabase({
	driver,
	tables: { users: { id: stringShape(), age: integerShape() } },
	indexes: { users: [['age']] },
})
void db
```

`InMemoryDriver` implements no `plan`, `records`, `stream`, or `aggregate` hook,
so the core engine answers every query over `scan` — keeping `InMemoryDriver`
scan-only by design (reach for `SQLiteDriver` with `path: ':memory:'` when an
in-memory workload needs native secondary indexes). It is I/O-free, making it the
storage behind tests, ephemeral caches, and any code that wants the database API
without a persistent backend. Its row boundary continues to use native
`structuredClone`, retaining supported non-JSON values such as `Blob` and
`Uint8Array`; only `DriverMetadata` crosses the stricter exact-JSON
`cloneDriverMetadata` boundary. `JSONDriver` adds file persistence on top of the
same in-memory engine — persisting the single-file JSON envelope
`{ metadata?: DriverMetadata, tables: { [name]: rows } }` (omitting `metadata`
until the store is stamped and recovering each row's key on load through
`extractKey`); both return identical query results, so the choice is purely
about where the bytes live, never about behavior.

### Keyed CRUD

Runs every keyed operation — `set`, `add`, `update`, `get`, `resolve`, `has`, `remove`, and `clear` — against one table:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, optionalShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: {
			id: stringShape(),
			name: stringShape(),
			age: integerShape(),
			role: stringShape(),
			bio: optionalShape(stringShape()),
		},
	},
}).table('users')

await users.set({ id: 'u1', name: 'Ada', age: 36, role: 'admin' }) // upsert → key
await users.add({ id: 'u1', name: 'Ada', age: 36, role: 'admin' }) // throws CONFLICT (exists)
await users.update('u1', { age: 37 }) // merge + re-validate → boolean
await users.get('u1') // row or undefined (typed)
await users.resolve('u1') // row or throw NOT_FOUND
await users.has('u1') // boolean
await users.remove('u1') // boolean
await users.clear() // empty the table

// A missing primary uses global crypto.randomUUID(), or DatabaseOptions.generator when supplied.
```

`add` is a storage-level claim, not `read` followed by `write`: `Table.add`
calls the required `DriverInterface.insert`, and each backend rejects a
duplicate at its own atomic insertion boundary. Two concurrent adds for the
same key therefore cannot both succeed; exactly one wins and the other rejects
with `CONFLICT`.

### Filtered records, count, and aggregate

`records` / `count` / `aggregate` take an optional `QueryInput` directly —
`query()` compiles one for you, but a caller with a pre-built `QueryInput` can
call these directly:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: { id: stringShape(), age: integerShape() } },
}).table('users')

await users.records({
	conditions: [{ column: 'age', operator: 'from', values: [18], connector: 'and' }],
}) // every row aged 18 or over
await users.count() // every row, unfiltered
await users.aggregate('average', 'age') // number | undefined
```

### The query door

A table admits each read before any driver call, so a malformed read raises in place of an
empty or a whole-table answer. The refusal names the table, and the key path and expected class
of each fault; when the column pass reports, it also names the column and operator of its first
fault and lists the declared columns:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, optionalShape, stringShape } from '@orkestrel/contract'

const items = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		items: { id: stringShape(), rank: integerShape(), note: optionalShape(stringShape()) },
	},
}).table('items')
await items.set([
	{ id: 'a', rank: 5 },
	{ id: 'b', rank: 7, note: 'kept' },
])

await items.count({
	conditions: [{ column: 'note', operator: 'equals', values: [undefined], connector: 'and' }],
}) // 1 — `undefined` stands on an optional column
await items
	.count({ conditions: [{ column: 'rank', operator: 'equals', values: ['5'], connector: 'and' }] })
	.catch((error: unknown) => error)
// DatabaseError VALIDATION, context { table: 'items', column: 'rank', operator: 'equals', faults: [
//   { reason: 'type', path: ['conditions', '0', 'values', '0'], expected: 'number', received: '"5"' }] }
await items
	.records({ conditions: [{ column: 'rnk', operator: 'absent', values: [], connector: 'and' }] })
	.catch((error: unknown) => error)
// DatabaseError VALIDATION; the message lists the declared columns: id text, rank integer, note text optional
await items.get('a\uD800').catch((error: unknown) => error)
// DatabaseError VALIDATION, context { table: 'items', column: 'id' } — a lone surrogate in a key
```

`queryInputContract` is the same door for a caller that admits a read before it reaches a
table, such as a server that takes a read from a client.

### Streaming with early exit

`scan` (on a table) and `stream` (on a query) are lazy — rows are yielded one
at a time rather than collected up front. `conditions` / `offset` / `limit`
are honored as rows stream; `order` is ignored (sorted output is `records()`
/ `collect()`'s job — streaming yields driver key-order). Breaking out early
closes the underlying source, and each call returns a fresh iterable:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: {
			id: stringShape(),
			name: stringShape(),
			age: integerShape(),
			role: stringShape(),
		},
	},
}).table('users')

// Table.scan — lazy filtered iteration, no upfront collection.
for await (const user of users.scan({
	conditions: [{ column: 'age', operator: 'from', values: [18], connector: 'and' }],
})) {
	if (user.name === 'Ada') break // closes the source immediately — no more rows read
}

// Query.stream — the fluent builder's lazy terminal (filters/offset/limit apply, order is ignored).
for await (const user of users
	.query()
	.condition({ column: 'role', operator: 'equals', values: ['member'], connector: 'and' })
	.stream()) {
	console.log(user.name)
}
```

### Abort

Reads, iterations, and point mutations take an optional
`OperationOptions.signal`. An already-fired signal throws `ABORTED`; `scan` /
`stream` re-check it before each yield, while mutations carry it through the
driver to the backend commit point:

```ts
import {
	checkAbort,
	createDatabase,
	createInMemoryDriver,
	isDatabaseError,
} from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: { id: stringShape(), name: stringShape(), age: integerShape(), role: stringShape() },
	},
}).table('users')

// A time-boxed read — abort after 50ms.
try {
	await users.records(undefined, { signal: AbortSignal.timeout(50) })
} catch (error) {
	if (isDatabaseError(error) && error.code === 'ABORTED') console.log('too slow', error.context)
}

// A time-boxed scan — checked before each yielded row.
const controller = new AbortController()
for await (const user of users.scan(undefined, { signal: controller.signal })) {
	if (user.id === 'stop-here') controller.abort('caller aborted')
}

// Every point-mutation primitive carries the signal to its backend commit point.
await users.set({ id: 'u2', name: 'Bo', age: 41, role: 'member' }, { signal: controller.signal })
await users.add({ id: 'u3', name: 'Cy', age: 29, role: 'member' }, { signal: controller.signal })
await users.remove('u2', { signal: controller.signal })

// The shared gate every abortable boundary calls internally:
checkAbort(controller.signal) // throws DatabaseError('ABORTED', …) once aborted
```

Abort is precommit, not a `Promise.race` over an active commit that cannot be aborted
write. Memory and SQLite check immediately before their synchronous mutation;
IndexedDB aborts its explicit readwrite transaction while active; JSON aborts
staging, cleans its temp file, and restores the preimage before rejecting. If
the native commit has already been dispatched, the method ignores a late abort
and awaits the real success or failure. A batch is one driver call with one commit point,
so an abort applies every row of it or none.

### Batch operations

The keyed methods batch by overload (see `.claude/rules/patterns.md`
§ Batch operations) — one key/row in, one
result; an array in, an array of results in the same order. The verb never
changes (no `getMany` / `setAll`):

```ts
import type { RowOf } from '@orkestrel/database'
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const columns = {
	id: stringShape(),
	name: stringShape(),
	age: integerShape(),
	role: stringShape(),
}
const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: columns },
}).table('users')
const row1: RowOf<typeof columns> = { id: 'u1', name: 'Ada', age: 36, role: 'admin' }
const row2: RowOf<typeof columns> = { id: 'u2', name: 'Bo', age: 41, role: 'member' }
const row3: RowOf<typeof columns> = { id: 'u3', name: 'Cy', age: 29, role: 'member' }

await users.set([row1, row2, row3]) // → readonly Key[]
await users.add([row1, row2]) // → readonly Key[] (CONFLICT rejects the batch)
await users.get(['u1', 'u2']) // → readonly (Row | undefined)[]
await users.resolve(['u1', 'u2']) // → readonly Row[] (NOT_FOUND on any miss)
await users.has(['u1', 'u2']) // → readonly boolean[]
await users.update(['u1', 'u2'], { role: 'member' }) // same changes to each → readonly boolean[]
await users.remove(['u1', 'u2']) // → boolean, true only when every distinct listed key held a row and was removed
```

A batch is one driver call that applies every row or none. The table admits every row through
the contract ahead of that call, so a refused row applies none of the batch, and a conflicting
`add` member does the same. SQLite runs the batch as one transaction, or as one savepoint
inside a scope; IndexedDB runs it in one `database.write` scope; `InMemoryDriver` and
`JSONDriver` check every row ahead of the first change. `get`, `resolve`, and `has` of a key
list are one list `read`, and `update` of a key list is one list `read` and one list
`write`.

### Admission through the contract

Repairs a numeric string through the table's contract before the write, stores the number, and refuses the bare write and an undeclared column:

```ts
import { createDatabase, createInMemoryDriver, isDatabaseError } from '@orkestrel/database'
import type { DatabaseInterface } from '@orkestrel/database'
import { integerShape, repairValue, stringShape } from '@orkestrel/contract'

// A DatabaseInterface hands out untyped rows, as a boundary that holds loose data needs.
const db: DatabaseInterface = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: { id: stringShape(), name: stringShape(), age: integerShape(), role: stringShape() },
	},
})
const users = db.table('users')

// A numeric string is a lossless repair, so repairValue admits it as the number before the write.
const loose = { id: 'u2', name: 'Bo', age: '41', role: 'member' }
const repaired = repairValue(users.contract, loose)
if (!repaired.success) throw new Error('Expected the row to repair')
await users.set(repaired.value.value)
;(await users.get('u2'))?.age // 41 (a number)

// The bare write refuses the same row with DatabaseError('VALIDATION') and the type fault.
const bare = await users.set({ ...loose, id: 'u4' }).catch((error: unknown) => error)
if (isDatabaseError(bare)) bare.message // contains 'age: type; expected integer; received "41"'

// An undeclared column refuses with DatabaseError('VALIDATION') and the contract's faults.
const imported = { id: 'u3', name: 'Cy', age: 29, role: 'member', nickname: 'Cy' }
const refused = await users.set(imported).catch((error: unknown) => error)
if (isDatabaseError(refused)) refused.context?.faults // [{ reason: 'extra', path: ['nickname'] }]
```

### Fluent queries

Chains conditions, an order, and a limit through the query builder and collects the matching rows:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: { id: stringShape(), name: stringShape(), age: integerShape(), role: stringShape() },
	},
}).table('users')

await users
	.query()
	.condition({ column: 'age', operator: 'from', values: [18], connector: 'and' })
	.condition({ column: 'role', operator: 'not', values: ['guest'], connector: 'and' })
	.order({ column: 'age', direction: 'descending' })
	.limit(10)
	.collect() // the first ten non-guest adults, oldest first

await users
	.query()
	.condition({ column: 'name', operator: 'starts', values: ['A'], connector: 'and' })
	.find() // first match or undefined
await users
	.query()
	.condition({ column: 'role', operator: 'equals', values: ['admin'], connector: 'and' })
	.count() // number
await users
	.query()
	.condition({ column: 'role', operator: 'equals', values: ['member'], connector: 'and' })
	.aggregate('average', 'age') // number | undefined
await users
	.query()
	.filter((user) => user.name.includes('a'))
	.collect() // post-fetch JavaScript predicate

// Ordering, paging, and named aggregation:
await users.query().order({ column: 'name', direction: 'ascending' }).offset(10).limit(5).collect() // page 3 of 5, alphabetical
await users
	.query()
	.condition({ column: 'age', operator: 'above', values: [18], connector: 'and' })
	.aggregate('sum', 'age')
```

Every condition operator uses the same `condition` method and explicit,
serializable input:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, optionalShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: {
			id: stringShape(),
			name: stringShape(),
			age: integerShape(),
			role: stringShape(),
			bio: optionalShape(stringShape()),
		},
	},
}).table('users')

await users
	.query()
	.condition({ column: 'age', operator: 'equals', values: [36], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'age', operator: 'not', values: [36], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'age', operator: 'above', values: [18], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'age', operator: 'below', values: [65], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'age', operator: 'from', values: [18], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'age', operator: 'to', values: [65], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'age', operator: 'between', values: [18, 65], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'name', operator: 'like', values: ['A%'], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'name', operator: 'glob', values: ['A*'], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'name', operator: 'starts', values: ['A'], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'name', operator: 'ends', values: ['a'], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'role', operator: 'any', values: ['admin', 'member'], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'role', operator: 'none', values: ['guest'], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'bio', operator: 'absent', values: [], connector: 'and' })
	.collect()
await users
	.query()
	.condition({ column: 'bio', operator: 'present', values: [], connector: 'and' })
	.collect()
```

The condition operators map to familiar SQL operators. The core engine evaluates each one
over a residual; SQLite answers each natively on a flat declared column, and IndexedDB
answers the conditions of one access path with a key range or a key list, under these same
semantics:

| Operator  | SQL           |
| --------- | ------------- |
| `equals`  | `=`           |
| `not`     | `!=`          |
| `above`   | `>`           |
| `below`   | `<`           |
| `from`    | `>=`          |
| `to`      | `<=`          |
| `between` | `BETWEEN`     |
| `like`    | `LIKE`        |
| `glob`    | `GLOB`        |
| `starts`  | `LIKE 'p%'`   |
| `ends`    | `LIKE '%s'`   |
| `any`     | `IN`          |
| `none`    | `NOT IN`      |
| `absent`  | `IS NULL`     |
| `present` | `IS NOT NULL` |

### Nested fields

Every column — in a condition, order, or aggregate — is a
[`FieldPath`](contract.md): a **single string is one
column** (never split on `.`), while an **array descends** into a nested
(object / `json`) value. The _shape_ of the argument says how to read it; the
string's _value_ is never parsed — there are no magic strings here.

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { numberShape, objectShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		events: {
			id: stringShape(),
			payload: objectShape({
				user: objectShape({ id: stringShape() }),
				at: stringShape(),
			}),
			'payload.id': stringShape(),
		},
		orders: {
			id: stringShape(),
			totals: objectShape({ amount: numberShape() }),
		},
	},
})

await db
	.table('events')
	.query()
	.condition({
		column: ['payload', 'user', 'id'],
		operator: 'equals',
		values: ['u1'],
		connector: 'and',
	})
	.collect()
await db
	.table('events')
	.query()
	.order({ column: ['payload', 'at'], direction: 'descending' })
	.limit(20)
	.collect()
await db.table('orders').query().aggregate('sum', ['totals', 'amount'])

// A dotted string is a column literally named 'payload.id', not a path:
await db
	.table('events')
	.query()
	.condition({ column: 'payload.id', operator: 'present', values: [], connector: 'and' })
	.collect()
```

### Boundaries and pages

The classes behind a database are public beside the interface each implements, so a driver
test or a custom host can build one directly. `TransactionScope` is a transaction's lifetime
boundary, `ScopedIterator` applies a boundary to each continuation of an async iterable,
`DatabaseContext` owns the shared lifecycle every typed view sits on, and `OrderedPage` and
`StreamAggregate` hold a page or an aggregate while rows stream past.

```ts
import {
	createInMemoryDriver,
	DatabaseContext,
	OrderedPage,
	ScopedIterator,
	StreamAggregate,
	TransactionScope,
} from '@orkestrel/database'

const scope = new TransactionScope()
await scope.track(async () => 42) // 42
scope.check() // admitted: does not throw
const source = (async function* () {
	yield 1
	yield 2
})()
const iterator = new ScopedIterator(source, { admission: scope, ready: () => Promise.resolve() })
await iterator.next() // { done: false, value: 1 }
await iterator.return() // { done: true, value: undefined }
scope.stop()
await scope.drain()

const context = new DatabaseContext({ driver: createInMemoryDriver(), tables: {} })
context.register([])
await context.connect()
context.status // 'open'

const page = new OrderedPage({
	order: [{ column: 'age', direction: 'descending' }],
	offset: 0,
	limit: 1,
})
for (const age of [36, 17, 41]) page.add({ age })
page.rows // [{ age: 41 }]

const total = new StreamAggregate({ operation: 'sum', column: 'age' })
for (const age of [36, 17, 41]) total.add({ age })
total.value // 94
```

### Streaming sketches

`QuantileSketch`, `FrequencySketch`, and `CardinalitySketch` summarize unbounded streams inside
fixed memory budgets and merge associatively across shards.

```ts
import {
	CardinalitySketch,
	computeCardinalityAlpha,
	createCardinalitySketch,
	createFrequencySketch,
	createQuantileSketch,
	FrequencySketch,
	hashCardinalityValue,
	isCardinalitySketchSnapshot,
	QuantileSketch,
} from '@orkestrel/database'

const quantiles = createQuantileSketch({ relativeAccuracy: 0.01 })
const extraQuantiles = new QuantileSketch({ relativeAccuracy: 0.01 })
for (const latency of [12, 24, 48, 96]) quantiles.add(latency)
extraQuantiles.add(120)
quantiles.merge(extraQuantiles)
const p95 = quantiles.quantile(0.95)
const snap = quantiles.snapshot()
quantiles.clear()

const frequency = createFrequencySketch({ capacity: 16 })
const extraFrequency = new FrequencySketch({ capacity: 16 })
frequency.add('alpha', 2)
extraFrequency.add('beta')
frequency.merge(extraFrequency)
const topEntries = frequency.top(2)
frequency.clear()

const cardinality = createCardinalitySketch({ precision: 12 })
const extraCardinality = new CardinalitySketch({ precision: 12 })
cardinality.add('row-1')
extraCardinality.add('row-2')
cardinality.merge(extraCardinality)
const distinctEstimate = cardinality.estimate()
const cardinalitySnap = cardinality.snapshot()
const alpha = computeCardinalityAlpha(2 ** cardinality.precision)
const [hashHi, hashLo] = hashCardinalityValue('row-1', new TextEncoder())
const validCardinalitySnap = isCardinalitySketchSnapshot(cardinalitySnap)
cardinality.clear()
void [
	p95,
	snap,
	topEntries,
	distinctEstimate,
	cardinalitySnap,
	alpha,
	hashHi,
	hashLo,
	validCardinalitySnap,
]
```

### Cursors

Consumers receive the public `CursorInterface`, which `Cursor` implements and whose promise operations execute serially in invocation
order. Every call is admitted through its owning transaction ledger before
closed-cursor no-op behavior is considered, so a retained cursor still rejects
with `CONFLICT` after its transaction settles. One rejected operation does not
poison later admitted work.

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: { id: stringShape(), age: integerShape(), role: stringShape() },
	},
}).table('users')

const cursor = await users.cursor()
while (!cursor.done) {
	if (cursor.value && cursor.value.age < 18) await cursor.remove()
	else await cursor.update({ role: 'member' })
	await cursor.next()
}
cursor.close()
```

`close()` is the sole synchronous cursor operation. It is terminal and clears
`value` immediately. Work queued but not yet dispatched becomes a no-op; a
backend mutation already dispatched may settle, but no await continuation can
publish cursor state or restore `value` after close.

### Transactions

`DatabaseInterface` extends `DatabaseStorageInterface`, so a root database and
a transaction callback's storage both satisfy the table-only contract. The root
presents that view for its lifetime. The transaction supplies a scoped view
that cannot open, close, import, migrate, or nest a transaction; the view and
every table captured from it throw `CONFLICT` after the scope settles.

Runs a scoped callback across two tables that commits on success and rolls every table back when the scope throws:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: {
		users: {
			id: stringShape(),
			name: stringShape(),
			age: integerShape(),
			role: stringShape(),
		},
		posts: { slug: stringShape(), title: stringShape() },
	},
	primary: { posts: 'slug' },
})
const somethingWrong = false

// Commits on success; rolls every table back if the scope throws.
await db.transaction(async (transaction) => {
	await transaction.table('users').set({ id: 'u3', name: 'Cy', age: 29, role: 'member' })
	await transaction.table('posts').add({ slug: 'intro', title: 'Intro' })
	if (somethingWrong) throw new Error('abort') // → both writes undone
})

// Every accepted operation drains before settlement, including work not
// returned by the callback. Catching an accepted rejection does not rescue
// the transaction: the tracker still rolls it back.
await db.transaction(async (transaction) => {
	void transaction.table('users').set({ id: 'u4', name: 'Dee', age: 31, role: 'member' })
	try {
		await transaction.table('posts').add({ slug: 'intro', title: 'duplicate' })
	} catch {
		// The duplicate remains a tracked transaction failure.
	}
}) // rejects CONFLICT and rolls back u4

// Iterator continuations are the tracked unit. An in-flight next() drains;
// merely creating or pausing an iterator does not hold the transaction open.
await db.transaction(async (transaction) => {
	const rows = transaction.table('users').scan()[Symbol.asyncIterator]()
	await rows.next()
	// A rows.next() requested after this callback settles throws CONFLICT.
})

// A pre-aborted signal is checked once at entry, before anything transactional runs:
await db.transaction(async () => {}, { signal: AbortSignal.timeout(0) }) // throws ABORTED
```

While the scope is active, root/imported tables, `open`, `close`, `migrate`,
and nested transactions reject with `CONFLICT`. The transaction view and every
table/query/cursor/stream derived from it are invalid after settlement. When
both the callback and a tracked operation reject, the callback rejection takes
precedence; otherwise the first tracked rejection becomes the transaction
error. `rollback(error)` reports only a completed rollback whose original
scope/drain error is still being propagated — a cleanup failure is never
reported as a successful rollback.

On a driver without `transaction?` (`InMemoryDriver`, `IndexedDBDriver`, a custom backend), the
core runs the scope through its before-image journal, `StorageJournal`: each write, insert,
or delete reads the prior rows of its untouched keys in one list `read` ahead of the write,
and a `clear` reads its table's keys and rows ahead of emptying it. On rejection the journal
writes back each cleared table and each recorded row and deletes each recorded key that held
no row, so the cost of a scope follows the keys it touched rather than the store's size.
Reads go to the driver, so a native read inside the scope sees the scope's writes. The
journal gives rollback on rejection and no crash atomicity:

```ts
import { createInMemoryDriver, StorageJournal } from '@orkestrel/database'

const driver = createInMemoryDriver()
await driver.open([
	{
		name: 'users',
		primary: 'id',
		columns: [{ name: 'id', storage: 'text', optional: false, nullable: false }],
		indexes: [],
	},
])
await driver.write('users', 'u1', { id: 'u1', name: 'Ada' })
const journal = new StorageJournal(driver)
await journal.write('users', 'u1', { id: 'u1', name: 'Grace' })
await journal.insert('users', 'u2', { id: 'u2', name: 'Alan' })
await journal.restore()
await driver.read('users', ['u1', 'u2']) // [{ id: 'u1', name: 'Ada' }, undefined]
```

Root promise operations enter the shared admission ledger synchronously, before
their first `await`. `transaction()` closes root admission before it drains that
ledger, so work accepted immediately before the transaction is included and work
attempted immediately after the boundary conflicts; there is no unobserved gap where a
root write can escape into the transaction. If rollback cleanup fails, the
operation rejects `DatabaseError('DRIVER')` with exact evidence
`{ cause: rollbackFailure, transaction: originalFailure }` and emits no
`rollback` event.

`AdmissionInterface` is that ledger's published contract — the one shape the
root context and a transaction scope both present. `DatabaseContext` and
`TransactionScope` implement it, so read it as the boundary shape a
scoped operation is entered into:

```ts
import type { AdmissionInterface } from '@orkestrel/database'

const boundary: AdmissionInterface = {
	accepting: true,
	track: (operation) => operation(),
}
boundary.accepting // true
await boundary.track(async () => 42) // 42
```

### Native transactions

`transaction` uses a driver's optional native `transaction?(scope)` hook
instead of the core's journal. The driver passes a `StorageInterface`
capability to the callback, commits when it fulfills, rolls back when it
rejects, and invalidates the capability after settlement. The database-level
`transaction` / `commit` / `rollback` events fire the same either way:

```ts
import type { TableSchema } from '@orkestrel/database'
import { createSQLiteDriver } from '@orkestrel/database/server'

const driver = createSQLiteDriver({ path: ':memory:' })
const schema: readonly TableSchema[] = [
	{
		name: 'users',
		primary: 'id',
		columns: [
			{ name: 'id', storage: 'text', optional: false, nullable: false },
			{ name: 'name', storage: 'text', optional: false, nullable: false },
		],
		indexes: [],
	},
]
await driver.open(schema)
if (driver.transaction) {
	await driver.transaction(async (transaction) => {
		await transaction.write('users', 'u1', { id: 'u1', name: 'Ada' })
		const row = await transaction.read('users', 'u1')
		if (row === undefined) throw new Error('missing scoped row')
	})
}
```

A `scope` throw rolls back and preserves the original rejection unless backend
cleanup itself fails. A commit failure rejects the callback operation and never
publishes candidate state in backends such as `JSONDriver`.

### Migrations

Migrations are caller-driven — `planMigration` structurally diffs a
deployed and a declared `TableSchema[]` into an ordered `Migration`, which
the caller packages as `MigrationInput` for a driver's optional native
`migrate?`. The input's schema changes and optional target `metadata`
commit or roll back together. `migrateRows` is the pure per-table row transform
a driver's `migrate` can lean on. Calling `planMigration` + `driver.migrate?`
directly is still the low-level path
(useful outside a `Database`, for example against a bare driver):

```ts
import type { TableSchema } from '@orkestrel/database'
import { createInMemoryDriver, migrateRows, planMigration } from '@orkestrel/database'

const deployed: readonly TableSchema[] = [
	{
		name: 'users',
		primary: 'id',
		columns: [{ name: 'id', storage: 'text', optional: false, nullable: false }],
		indexes: [],
	},
]
const declared: readonly TableSchema[] = [
	{
		name: 'users',
		primary: 'id',
		columns: [
			{ name: 'id', storage: 'text', optional: false, nullable: false },
			{ name: 'age', storage: 'integer', optional: true, nullable: true },
		],
		indexes: [],
	},
]
const plan = planMigration(deployed, declared) // { from: 0, to: 1, steps: [...] }
const driver = createInMemoryDriver()
await driver.open(deployed) // open the physical schema that is actually deployed
await driver.migrate?.({ plan }) // atomic schema + row migration

// The pure row-shape transform a driver's own `migrate` can apply:
const rows = [{ id: 'a', name: 'Ada', legacy: true }]
migrateRows(rows, [{ operation: 'column.remove', table: 'users', column: 'legacy' }])
// => [{ id: 'a', name: 'Ada' }]
```

`Database.migrate(deployed, options?)` wraps that same diff-then-apply
orchestration against the database's own declared `tables`, so the caller
only has to track what is deployed:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: { id: stringShape(), name: stringShape(), age: integerShape() } },
})
const deployed: readonly import('@orkestrel/database').TableSchema[] = [
	{
		name: 'users',
		primary: 'id',
		columns: [{ name: 'id', storage: 'text', optional: false, nullable: false }],
		indexes: [],
	},
]
const plan = await db.migrate(deployed) // diffs deployed vs. declared, applies it, emits 'migrate'
plan.steps // the applied Migration steps

db.emitter.on('migrate', (applied) => console.log('migrated to', applied.to))
```

### Versioned auto-migrate on open

A driver that implements the paired `metadata` / `stamp` can skip the
caller-driven `Database.migrate` call entirely: pass
`DatabaseOptions.version`, and `open()` reconciles the driver's persisted
schema against the declared one for you, migrating and re-stamping as needed.

A partial capability is deliberately inert: when only `metadata` or only `stamp`
exists, `open()` calls neither hook and performs no migration, stamping, or
`migrate` event emission. Reconciliation requires `version`, `metadata`, and
`stamp` together.

```ts
import { createDatabase } from '@orkestrel/database'
import { createJSONDriver } from '@orkestrel/database/server'
import { integerShape, optionalShape, stringShape } from '@orkestrel/contract'

const path = 'data/versioned.json'
const db = createDatabase({
	driver: createJSONDriver(path),
	tables: { users: { id: stringShape(), name: stringShape(), age: integerShape() } },
	version: 2, // the declared schema version
})

await db.open() // fresh store → stamps { version: 2, schema } for next time
await db.open() // idempotent while this handle remains open
db.emitter.on('migrate', (applied) => console.log('auto-migrated to', applied.to))
await db.close()

// close() is terminal for this handle and every imported view. A persistent
// reopen uses a fresh driver/database handle over the same store.
const same = createDatabase({
	driver: createJSONDriver(path),
	tables: { users: { id: stringShape(), name: stringShape(), age: integerShape() } },
	version: 2,
})
await same.open() // same version + canonical schema → no migration or metadata rewrite
await same.close()

// Reopen the same store with a higher version and a changed declaration.
// The backend first opens DriverMetadata.schema as the deployed physical schema;
// Database then diffs deployed → declared and submits one atomic
// { plan, metadata: { version, schema } } migration input.
const upgraded = createDatabase({
	driver: createJSONDriver(path),
	tables: {
		users: {
			id: stringShape(),
			name: stringShape(),
			age: integerShape(),
			visits: optionalShape(integerShape()),
		},
	},
	version: 3,
})
await upgraded.open() // schema + rows + version-3 metadata publish together
```

### Owning driver metadata

`DriverMetadata` is exact JSON and crosses one public ownership boundary. A driver
snapshots it at every `stamp` / migration ingress and returns a fresh deeply
frozen copy from `metadata()`, so neither later mutation of the caller's input nor
mutation attempts against a returned value can alter stored version state.
`cloneDriverMetadata` provides that boundary to every driver:

```ts
import { cloneDriverMetadata } from '@orkestrel/database'

const source = {
	version: 3,
	schema: [
		{
			name: 'users',
			primary: 'id',
			columns: [{ name: 'id', storage: 'text', optional: false, nullable: false }],
			indexes: [],
		},
	],
}
const metadata = cloneDriverMetadata(source)

Object.isFrozen(metadata) // true
Object.isFrozen(metadata.schema[0]) // true
metadata !== source // true
```

The total guards inspect untrusted input without throwing, while the cloners
establish owned, deeply frozen boundaries for the complete schema or migration.
The browser projection consumes the same portable table schema:

```ts
import {
	cloneDriverSchema,
	cloneMigrationInput,
	isColumnSchema,
	isDriverMetadata,
	isDriverSchema,
	isMigration,
	isMigrationInput,
	isMigrationStep,
	isTableSchema,
	bindRowKey,
	normalizeDriverSchema,
	projectMigrationSchema,
	shapeToColumnSchema,
	type TableSchema,
} from '@orkestrel/database'
import { schemaToStore } from '@orkestrel/database/browser'
import { optionalShape, stringShape } from '@orkestrel/contract'

const table: TableSchema = {
	name: 'users',
	primary: 'id',
	columns: [{ name: 'id', storage: 'text', optional: false, nullable: false }],
	indexes: [],
}
const plan = { from: 1, to: 2, steps: [{ operation: 'table.add', table }] }
const input = { plan, metadata: { version: 2, schema: [table] } }

isColumnSchema(table.columns[0])
isTableSchema(table)
isDriverSchema([table])
isMigrationStep(plan.steps[0])
isMigration(plan)
isDriverMetadata(input.metadata)
isMigrationInput(input)
cloneDriverSchema([table])
cloneMigrationInput(input)
bindRowKey({ name: 'Ada' }, 'id', 'u1')
normalizeDriverSchema([table])
shapeToColumnSchema('nickname', optionalShape(stringShape()))
projectMigrationSchema([], cloneMigrationInput(input).plan.steps)
schemaToStore(table)
```

The helper delegates exact JSON ownership to Contract 0.0.9's
`cloneJSONRecord`, then validates the owned output as `DriverMetadata`. A malformed
shape, cycle, function, accessor, or throwing/revoked proxy throws
`DatabaseError('VALIDATION')` with `context.path === 'metadata'`; clone/traversal
failures are retained only as `context.cause`, so no raw Contract or caller
error crosses the Database surface. Untrusted values are never stringified or
embedded in the diagnostic.

`JSONDriver` applies that ownership rule at every file-backed seam: valid parsed
metadata is cloned, while a present malformed metadata value fails the whole
open with a payload-safe `DRIVER` error. Root `stamp` / `migrate`
and their scoped candidate equivalents clone metadata synchronously before
queue admission or another await can yield to caller mutation. Candidate/root
publication, serialization, and every `metadata()` copy-out clone again, so the
serialized value is an owned validated snapshot and each returned value is
distinct and deeply frozen. General rows retain `InMemoryDriver`'s native
structured-clone behavior and are not forced through the JSON metadata cloner.

`SQLiteDriver` applies the same boundary at persisted-row ingress, every
root/scoped `stamp` and `migrate` ingress, and every `metadata()` copy-out.
Root lifecycle and scoped token gates run before untrusted metadata traversal;
valid migration metadata is cloned before its first DDL statement. Malformed
stored metadata fails closed with `DRIVER`, while valid copy-outs are distinct
and deeply frozen. General SQLite rows continue through
their declared codecs and native `SQLiteValue`s, never the JSON metadata cloner.

### Driver conformance

`conformDriver(factory)` runs the same invariant battery every backend must
uphold — call it from a new driver's own test suite (or a smoke script) to
prove it is a drop-in `DriverInterface`:

```ts
import { conformDriver, createInMemoryDriver } from '@orkestrel/database'

await conformDriver(() => createInMemoryDriver()) // resolves once every phase passes
// A driver that violates an invariant rejects with DatabaseError('CONFORMANCE', ...)
```

### Auditing a custom driver

`auditDriver(factory)` drains the full battery instead of failing fast,
collecting every violation — useful when developing a new backend and
wanting the complete picture in one run rather than fixing one invariant at
a time:

```ts
import { auditDriver, createInMemoryDriver } from '@orkestrel/database'

const findings = await auditDriver(() => createInMemoryDriver())
// [] — a fully conformant driver
for (const finding of findings) console.log(`${finding.check}: ${finding.message}`)

// The lower-level generator these two build on — one phase per yield, lazy:
import { scanDriver } from '@orkestrel/database'
for await (const finding of scanDriver(() => createInMemoryDriver())) {
	console.log(finding.check, finding.context)
}
```

### Key factories

When the primary column is optional and a write omits it, the table uses
global `crypto.randomUUID()` by default. `DatabaseOptions.generator` is an
authoritative override; numeric primary columns require one because the
default generator returns a string. Explicit primary values never invoke it.
Browser consumers relying on the default require a secure context that exposes
`crypto.randomUUID()`; otherwise supply a generator or an explicit primary.

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, optionalShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: { posts: { id: optionalShape(stringShape()), title: stringShape() } },
})
await db.table('posts').set({ title: 'Hello' }) // a fresh UUID

const numbered = createDatabase({
	driver: createInMemoryDriver(),
	tables: { events: { id: optionalShape(integerShape()), name: stringShape() } },
	generator: () => 42,
})
await numbered.table('events').set({ name: 'opened' }) // 42
```

### Observing

Both the `Database` and each `Table` expose a typed `emitter` (see
`.claude/rules/patterns.md` § Stateful emitters)
carrying its lifecycle for fire-and-forget observers — logging, metrics,
**cache invalidation, a sync layer**. The vocabulary is split by audience:
the **database** carries the connection + transaction moments, each **table**
the per-row mutations (key only — no value payload, to keep fan-out lean; a
consumer that needs the value re-reads it). Subscribe through
`entity.emitter.on(...)`, or wire initial listeners through the reserved
`on?` option. **Emitting is observation-only**: every event fires strictly
after the relevant transition, so a listener can never change what a write
or a transaction does.

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: { id: stringShape(), name: stringShape() } },
	on: { commit: () => console.log('transaction committed') },
})

const users = db.table('users', {
	on: { write: (key) => console.log('invalidate users', key) },
}) // hold the handle (the documented practice) and observe it
users.emitter.on('remove', (key) => console.log('invalidate users', key))
db.emitter.on('rollback', (error) => console.warn('transaction rolled back', error))
```

The event vocabulary:

| Entity     | Event map          | Events                                                                                          |
| ---------- | ------------------ | ----------------------------------------------------------------------------------------------- |
| `Database` | `DatabaseEventMap` | `open()` · `close()` · `transaction()` · `commit()` · `rollback(error)` · `migrate(migration)`  |
| `Table`    | `TableEventMap`    | `write(key)` · `remove(key)` · `clear()` (key only — `set` / `add` / `update` all emit `write`) |

`open` fires once when the handle's driver connects (an explicit `open()`, or
the lazy first-use connect); `close`
when the driver is released; `transaction` when a scope begins after its
native boundary is acquired or its journal is created; `commit` only after a scope
succeeds; `rollback` only after a throwing scope's tables are all restored;
`migrate` after a migration commits. A `Table` fires `write` after any
row put (set / add / update — re-read by key if you need the new value),
`remove` after a row is deleted (a delete of an absent key emits nothing),
and `clear` after the table is emptied. Reads / queries / counts are **not**
emitted — a reader does not mutate, and those paths are too hot. Each
`db.table(name)` returns a fresh handle with its own emitter, so subscribe
on the handle you hold and operate on that same handle, or pass initial
listeners through the handle's `on` option. `close` destroys the database
emitter after its `close` event, so a database listener receives nothing after
`close`. A table handle has no lifecycle verb: its emitter ends with the handle, and
after `close` every table operation refuses with `CLOSED`, so a table listener
receives nothing after it either.

**Listener isolation.** A listener throw never escapes
into the engine: the emitter isolates it and routes it to
its own `error` handler (the `error` option, surfaced as `(error, event)`),
not to a domain event — so a buggy observer is isolated yet not silently
lost. The `error` handler runs in its own try/catch, so even a throwing
handler can't recurse or escape; with no handler, the throw is swallowed
silently. Every throwing listener surfaces (not only the first). Because
every emit sits after its transition and is isolated, a buggy observer
**cannot corrupt a write or a transaction**: a throwing `commit` observer
leaves the committed state intact, a throwing `rollback` observer cannot
suppress the propagated transaction error (the original throw still
propagates, the tables still roll back), and a throwing `write` observer
leaves the written row intact — proven by the per-entity emit-safety tests.
(A `Table` reached through the `Database` receives the same `error` handler
the `DatabaseOptions.error` option supplies, so a `Table` listener throw
routes there unless the handle's own `DatabaseTableOptions.error` option supplies one;
with no `error` handler configured, the throw is swallowed silently.)

### Importing and exporting schemas

`import` defines more than one table at once from a shape map (keys are
names) and returns a typed view of those tables over the **same** driver.
`export` emits a portable definition per table — useful for moving a schema
between databases or environments and for diffing migrations.

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { integerShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: { id: stringShape(), name: stringShape() } },
})

// Define more tables at runtime; the returned view is typed and shares storage.
// Compose every imported view before the first open/use; every view shares one lifecycle context.
const audit = db.import(
	{
		logs: { id: stringShape(), message: stringShape(), at: integerShape() },
		sessions: { id: stringShape(), user: stringShape() },
	},
	{ sessions: 'id' },
)
await audit.table('logs').set({ id: 'l1', message: 'started', at: 1 })

// Export a portable schema (JSON Schema is environment-agnostic).
const portable = db.export()
const exported = portable.users
if (exported === undefined) throw new Error('Expected the users definition')
exported.schema // a JSON Schema document
exported.columns // the source column map (re-imports through `import` in a TS environment)
exported.primary // 'id'
```

### Introspection & seeding

Reads a table's contract schema, generates a reproducible seed row, and guards an unknown value against it:

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { stringShape } from '@orkestrel/contract'

const users = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: { id: stringShape(), name: stringShape() } },
}).table('users')
const value: unknown = { id: 'u1', name: 'Ada' }

users.contract.schema // the table's JSON Schema (from the shape)
users.contract.generate() // a valid seed row — reproducible with a seeded RandomFunction
users.contract.is(value) // the row guard
```

### Connecting eagerly

The driver connects lazily on first table use; call `open` to connect
eagerly instead (useful to fail fast at startup, before the first request):

```ts
import { createDatabase, createInMemoryDriver } from '@orkestrel/database'
import { stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createInMemoryDriver(),
	tables: { users: { id: stringShape() } },
})
await db.open() // connects immediately — table() calls after this never wait on it
```

Concurrent eager and lazy callers share one readiness attempt. A physical
driver-open failure clears that attempt, so a later `open()` or table operation
retries instead of inheriting a permanently rejected promise. When physical
open succeeds and version reconciliation then fails, `status` remains `open`
and the single `open` event records that physical transition. The shared
readiness promise and ordinary table work still reject until a later automatic
retry reconciles successfully; recovery reuses the same open physical handle
instead of creating a duplicate connection.
An explicit migration failure is stricter: ordinary work continues to receive
that exact failure until another explicit `migrate(deployed)` succeeds.

`close()` first stops new root admissions, drains every root operation admitted
synchronously before the close/transaction boundary, waits for any shared
readiness attempt to settle, and releases the driver. Close is idempotent but
terminal: the database handle and every imported view remain `closed`; reopen a
persistent store with a fresh driver/database handle.

### Driver primitives

A `DriverInterface` is the irreducible storage primitive every backend
implements; `Database` / `Table` are the ergonomic layer built on it. Calling
it directly (as `Table` does internally) shows the whole required surface:

```ts
import type { TableSchema } from '@orkestrel/database'
import { createInMemoryDriver } from '@orkestrel/database'

const driver = createInMemoryDriver()
const schema: readonly TableSchema[] = [
	{
		name: 'users',
		primary: 'id',
		columns: [{ name: 'id', storage: 'text', optional: false, nullable: false }],
		indexes: [],
	},
]
await driver.open(schema)
await driver.stamp?.({ version: 1, schema })
await driver.insert('users', 'u1', { id: 'u1', name: 'Ada' }) // duplicate → CONFLICT
await driver.write('users', 'u1', { id: 'u1', name: 'Ada Lovelace' }) // upsert
await driver.read('users', 'u1') // { id: 'u1', name: 'Ada' } | undefined
for await (const row of driver.scan('users')) row // every row, key order
await driver.keys('users') // readonly Key[]
await driver.write('users', ['u2', 'u3'], [{ id: 'u2' }, { id: 'u3' }]) // every row or none
await driver.read('users', ['u1', 'missing']) // [{ id: 'u1', name: 'Ada Lovelace' }, undefined]
await driver.delete('users', ['u2', 'u2']) // [true, false]
await driver.delete('users', 'u1') // true
await driver.clear('users')
await driver.close()
```

### Query engine helpers

The pure functions of the core's engine, which runs the residual of a driver's plan
behind `TableInterface` and `QueryInterface`:

```ts
import type { Condition } from '@orkestrel/database'
import { integerShape } from '@orkestrel/contract'
import {
	applyQuery,
	compareValues,
	computeAggregate,
	equalsValue,
	extractKey,
	filterRows,
	matchesGlobPattern,
	matchesLikePattern,
	matchesCondition,
	matchesQuery,
	shapeToColumnStorage,
	sortRows,
	validatePage,
	matchesWildcardPattern,
} from '@orkestrel/database'

compareValues(1, 2) // -1 — a total order over mixed types
matchesWildcardPattern('hello', 'h%o', '%', '_', true) // true — the shared LIKE/GLOB engine
matchesLikePattern('Hello', 'h%o') // true — ASCII letters fold
matchesGlobPattern('hello', 'h*o') // true — case-sensitive

const condition: Condition = {
	column: 'age',
	operator: 'above',
	values: [18],
	connector: 'and',
}
matchesCondition({ age: 36 }, condition) // true
matchesQuery({ age: 36 }, [condition]) // true — folds every condition
filterRows([{ age: 36 }, { age: 12 }], [condition]) // [{ age: 36 }] — the count/aggregate basis

sortRows([{ age: 36 }, { age: 18 }], [{ column: 'age', direction: 'ascending' }])
applyQuery([{ age: 36 }, { age: 18 }], { conditions: [condition], limit: 1 })
validatePage({ limit: 25, offset: 0 }) // valid; fractions, negatives, NaN, and infinity throw
computeAggregate([{ age: 36 }, { age: 18 }], 'average', 'age') // 27

extractKey({ id: 'u1' }, 'id') // 'u1'
shapeToColumnStorage(integerShape()) // 'integer' — the type `open` hands a driver
equalsValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }) // true — structural, not reference, equality
```

### Recording driver calls

`StorageRecorder` wraps a real driver and counts the keys each call addresses and the rows it
returns or yields; `tallyCalls` totals one member. Its `driver` declares exactly the members
its source declares, so a read plans as it would on the source:

```ts
import { integerShape, stringShape } from '@orkestrel/contract'
import {
	createDatabase,
	createInMemoryDriver,
	StorageRecorder,
	tallyCalls,
} from '@orkestrel/database'

const recorder = new StorageRecorder(createInMemoryDriver())
const users = createDatabase({
	driver: recorder.driver,
	tables: { users: { id: stringShape(), age: integerShape() } },
}).table('users')
await users.set([
	{ id: 'u1', age: 36 },
	{ id: 'u2', age: 7 },
])

const { value, calls } = await recorder.measure(() => users.count())
value // 2
tallyCalls(calls, 'scan') // { calls: 1, keys: 0, rows: 2 } — the Memory driver answers over scan
```

### Persistence with the JSON driver

Opens a database over the JSON driver and writes one row, persisted to the backing file:

```ts
import { createDatabase } from '@orkestrel/database'
import { createJSONDriver } from '@orkestrel/database/server'
import { stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createJSONDriver('data/app.json'),
	tables: { users: { id: stringShape(), name: stringShape() } },
})
await db.table('users').set({ id: 'u1', name: 'Ada' }) // persisted to app.json
```

`JSONDriver` serializes `open` with every mutation. It reads persisted metadata
first and, when versioned, adopts `DriverMetadata.schema` as the deployed schema
before target reconciliation. Only `ENOENT` proves a fresh store. Every other
read failure and every existing invalid document fails closed with a
payload-safe `DRIVER` error, leaving prior bytes and in-memory publication
unchanged. The accepted document has exactly `tables` and optional `metadata`;
its table keys exactly match the selected deployed schema, each table is an
array, and every entry is a record with a usable, unique declared primary key.
A bare `{ tables }` document remains a valid unstamped legacy file. No corrupt
document is rewritten, quarantined, or repaired automatically; external repair
followed by `open` on the same driver retries normally. It is a decorator over
`InMemoryDriver`, but each nontransactional point mutation is one exclusive
queue job spanning preimage capture, speculative memory change, temp-file
staging, atomic rename, and success or restoration. Reads wait behind that
job, so they never observe its speculative state. An abort while queued rejects
promptly and the job later exits before touching memory; an abort during
staging uses the native file-write signal, removes the temp file, restores the
preimage, and only then rejects `ABORTED`. `rename` dispatch is the
commit point that cannot be aborted: after dispatch, the driver awaits and reports the
real rename result. A failure before or at rename restores memory before the
next queued writer starts, so concurrent writers cannot persist an older
snapshot over a later mutation. Callback transactions and root
`migrate({ plan, metadata })` build an isolated candidate and publish file first:
the temp-file replacement must succeed before committed memory, schema, or
metadata is swapped. Thus readers never observe state that durable storage did
not accept, and a persistence failure discards the entire candidate. After a
persistence fault, temporary-file cleanup completes before rejection. Cleanup
success preserves the existing precedence: a precommit fired signal rejects
`ABORTED`, otherwise the operation rejects `DRIVER` with the native/raw fault
only at `context.cause`. If cleanup fails too, the top-level error is `DRIVER`
with `context` containing the exact `path`, deterministic sibling `temp`, the
original or abort-mapped `cause`, and the native `cleanup` fault. Root memory is
restored before that error leaves the exclusive queue, so the next operation
can proceed after the temporary obstruction is removed. A successful staging
write requests native `flush: true` before the same-directory atomic rename.

Each root write, insert, or delete, a list included, records its prior rows in a
`StorageJournal` over the driver's memory, applies the change, and flushes the whole store
once; a failed flush restores the journaled rows before the error leaves the queue, so memory
and the file hold the same rows. An empty list changes no row and leaves the file in place.
`clear` flushes the table as empty ahead of emptying memory, so a failed flush leaves memory
holding every row it held.

Run one process per file: two driver instances over one file don't see each other's writes,
so each can claim a key the other claimed, and because a driver rewrites its whole document on
each write, the file keeps the rows of whichever instance wrote last (the one-process case in
`tests/src/server/drivers/JSONDriver.test.ts`).

### Compiling input to SQL

The server's pure `compilers.ts` turns a core `QueryInput` (the same one
`applyQuery` folds) into the `WHERE` / `ORDER BY` / `LIMIT` tail of a
`SELECT`, with `?`-bound parameters in clause order — the native side of a plan that a
SQLite driver's `records` hook runs:

```ts
import {
	compileAggregateSQL,
	compileColumnSQL,
	compileFieldSQL,
	compileQuerySQL,
	deriveSQLiteIndexName,
	matchesSQLiteAffinity,
	planSQLiteQuery,
	quoteIdentifier,
	schemaToIndexes,
	schemaToTable,
	stepToSQL,
} from '@orkestrel/database/server'
import type { TableSchema } from '@orkestrel/database'

const schema: TableSchema = {
	name: 'users',
	primary: 'id',
	columns: [
		{ name: 'id', storage: 'text', optional: false, nullable: false },
		{ name: 'age', storage: 'integer', optional: false, nullable: false },
	],
	indexes: [],
}

compileQuerySQL(
	{ conditions: [{ column: 'age', operator: 'from', values: [18], connector: 'and' }] },
	schema,
) // { sql: 'WHERE "age" >= ? ORDER BY "id" ASC', parameters: [18] }

quoteIdentifier('order') // '"order"'
deriveSQLiteIndexName('users', ['age']) // 'idx_5_users_3_age'
compileColumnSQL('integer') // 'INTEGER'
compileFieldSQL(['profile', 'score']) // `json_extract(CASE WHEN typeof("profile") = 'text' THEN "profile" END, '$."score"')`
compileAggregateSQL('average', 'age') // 'AVG("age")'
planSQLiteQuery({ aggregate: { operation: 'minimum', column: 'age' } }, schema).residual // {}
matchesSQLiteAffinity('INTEGER', 'integer') // true
schemaToTable(schema) // CREATE TABLE IF NOT EXISTS …
schemaToIndexes(schema) // []
stepToSQL({ operation: 'index.add', table: 'users', index: ['age'] })

// A parameterized SQLite binding runs it directly:
// db.prepare(`SELECT * FROM "users" ${sql}`).all(...parameters)
```

### Plans and residual work

A driver's `plan` splits each read into the part its engine answers and the residual the
core runs, under the native-first rule the `DriverInterface` doc block states. A read is
wholly native when `residual` equals `{}`. `planSQLiteQuery` is the SQLite driver's plan,
and `compileQuerySQL` compiles its native side; `planIndexedDBQuery` is the IndexedDB
driver's plan, which keeps one ranked access path native with the order, page, and count it
serves. A driver without `plan`, such as
`InMemoryDriver` and `JSONDriver`, answers the whole read as residual over `scan`. `Table` runs
every read through `readPlannedRows`, `readPlannedAggregate`, and `streamPlannedRows`, the one
read procedure `scanDriver`'s differential checks.

Two SQLite forms keep a read native where a flag or a path would otherwise send it to the
core. An order on a column that is both optional and nullable compiles a rank ahead of the
column term, in the term's direction: absence ranks 0, the column's `null` sentinel ranks 1,
and a value ranks 2, so the engine returns the core's total order, and the page stays native
beside it. When every connector is `and`, `matchesSQLitePrefilter` admits `equals`, `not`,
`any`, and `none` with scalar operands on a nested path under a `json` head, and the plan puts
the condition on both sides: `compileNestedSQL` tests the JSON type at the path beside its
value, so the engine keeps a superset of the rows and the core rechecks each one. A key that
can name an array member, a canonical index such as `0` or `length`, keeps the condition
residual alone, because a JSON path label names an object member only. A prefilter holds the
page on the residual side, so the core still stops at `offset + limit` matches.

```ts
import type { Condition, TableSchema } from '@orkestrel/database'
import {
	compileQuerySQL,
	matchesSQLiteCondition,
	planSQLiteQuery,
} from '@orkestrel/database/server'

const schema: TableSchema = {
	name: 'users',
	primary: 'id',
	columns: [
		{ name: 'id', storage: 'text', optional: false, nullable: false },
		{ name: 'age', storage: 'integer', optional: false, nullable: false },
	],
	indexes: [],
}

const native: Condition = {
	column: 'age',
	operator: 'above',
	values: [18],
	connector: 'and',
}
matchesSQLiteCondition(native, schema) // true — a comparison over a typed column

const residual: Condition = {
	column: 'age',
	operator: 'above',
	values: [null],
	connector: 'and',
}
matchesSQLiteCondition(residual, schema) // false — a null range operand stays residual

const plan = planSQLiteQuery(
	{ conditions: [native], order: [{ column: 'age', direction: 'ascending' }], limit: 10 },
	schema,
) // { native: { conditions: [ … ], order: [ … ], limit: 10 }, residual: {} }

compileQuerySQL(plan.native, schema)
// { sql: 'WHERE "age" > ? ORDER BY "age" ASC, "id" ASC LIMIT ?', parameters: [18, 10] }
```

### Persistence with the SQLite driver

Opens a database over the SQLite driver, writes one row, and runs a query compiled to native SQL:

```ts
import { createDatabase } from '@orkestrel/database'
import { createSQLiteDriver } from '@orkestrel/database/server'
import { integerShape, stringShape } from '@orkestrel/contract'

const db = createDatabase({
	driver: createSQLiteDriver({ path: 'data/app.sqlite' }), // or createSQLiteDriver({ path: ':memory:' }) for memory
	tables: { users: { id: stringShape(), name: stringShape(), age: integerShape() } },
})
await db.table('users').set({ id: 'u1', name: 'Ada', age: 36 }) // persisted to app.sqlite

// Native querying, paging, and aggregation — compiled to SQL, no engine re-filter:
await db
	.table('users')
	.query()
	.condition({ column: 'age', operator: 'from', values: [18], connector: 'and' })
	.order({ column: 'age', direction: 'descending' })
	.collect()
await db
	.table('users')
	.query()
	.condition({ column: 'age', operator: 'above', values: [18], connector: 'and' })
	.aggregate('average', 'age')

// Real transactions and atomic migration ship with it:
await db.transaction(async (transaction) => {
	await transaction.table('users').update('u1', { age: 37 })
}) // real BEGIN IMMEDIATE/COMMIT/ROLLBACK, not the core's journal

// createSQLiteDriver accepts a SQLiteDriverOptions bag and returns a SQLiteDriverInterface:
const driver = createSQLiteDriver({
	path: 'data/reports.sqlite',
	references: true,
	pragmas: { synchronous: 'FULL' }, // applied after the WAL default, in order
})
const reports = createDatabase({ driver, tables: { reports: { id: stringShape() } } })
await reports.table('reports').set({ id: 'r1' })
driver.pragma('journal_mode') // 'wal'
driver.pragma('synchronous') // 2
```

`SQLiteDriver` is the fully-native backend — it implements every optional
`DriverInterface` hook (`records?` / `aggregate?` / `transaction?`
/ `stream?` / `migrate?` / `metadata?` / `stamp?`). Reopen the same `path` with a
higher `DatabaseOptions.version` and it reconciles automatically through its
reserved `_metadata` table (`METADATA_TABLE`) — see
[Versioned auto-migrate on open](#versioned-auto-migrate-on-open); `open()`
throws `DatabaseError('VALIDATION')` if a declared table is literally named
`_metadata`, so the collision is caught immediately rather than silently
corrupting metadata. `open()` creates only `_metadata` first, reads
`DriverMetadata.schema`, and then creates or validates that deployed schema before
`Database` reconciles it with the declaration. A root
`migrate({ plan, metadata })` uses one native transaction for DDL, row changes, and
metadata. A `table.add` step over a table that already exists in the file validates that
table against the step's declaration as the `open` method does, so a mismatch, such as a nullable column
the step declares required, raises `DRIVER` with `context.aspect` and rolls back the whole
plan. The same call inside a callback transaction uses a SQLite savepoint:
the wrapper deliberately provides raw `execute`, not a savepoint manager, so the
driver owns one guarded fixed internal SQL literal. If caller code catches its
failure, the failed inner migration is rolled back to that savepoint while the
surrounding transaction remains active and may continue safely. A list write or insert
uses one prepared statement per row, as one transaction outside a scope and inside the same
savepoint form within one, so a conflicting row applies none of the batch; a list read and a
list delete are each one statement with the keys bound as one JSON parameter. Public
`close()` contains its complete native body inside `#guard`; no raw SQLite fault crosses the driver boundary. Candidate
schema state becomes live only after the native commit. Point `write` / `insert` /
`delete` check `OperationOptions.signal`
immediately before the synchronous SQLite call; that call entry is the commit
point, so there is no post-check that could relabel a completed commit.

A writable file opens under `journal_mode = WAL`, issued ahead of the `pragmas` entries, unless
`pragmas` names `journal_mode`; a `':memory:'` database and a `readonly`
open keep their journal. The driver issues no other pragma: `synchronous` keeps the engine
build's default, which is `FULL` on the SQLite that Node 22.23.5 bundles, and the busy timeout
stays 0 unless the application sets `timeout`. A refused journal mode raises nothing, so an
application that requires WAL reads `journal_mode` back through the `pragma` method.

Every driver transaction opens with `BEGIN IMMEDIATE`: a scope, a list write's commit, a root
`migrate`, and the open's schema transaction. A contended writer is refused at its start,
ahead of any work, and a set busy timeout applies there. One driver per file is the supported
shape. Two connections on one thread never resolve by waiting, because the holder cannot
advance while the waiter blocks the thread: with no `timeout`, the waiter's scope is refused at
once as `DRIVER` with `context.retryable`, a read on it returns, and its scope runs after the
holder settles, so share one driver instead. Set `timeout` only when another process or a
worker thread opens the file; the wait blocks the event loop for up to its length, and the
waiting scope runs after the holder commits. A copy of the main file alone misses the WAL.
The application decides whether to retry a refusal.

The `pragma` method of the `SQLiteDriverInterface` that `createSQLiteDriver` returns runs
`PRAGMA name` with no value and returns the first value the engine answers, or `undefined`
when it answers no row. A name the engine treats as an action runs that action. A name that
fails `isPragmaName` from `@orkestrel/sqlite` raises `VALIDATION` ahead of any SQL, and a call
while a transaction is active raises `CONFLICT`. The `pragmas` option is the one place a
setting is written: each name passes `isPragmaName` and is one of `PRAGMA_NAMES`, and each
value passes `isPragmaValue`, a 32-bit signed integer or a keyword of ASCII letters and
underscores, at construction.

A writable open runs `PRAGMA optimize = 0x10002` after its schema transaction, so an index the
open created is analyzed too, and the `close` method runs nothing. Statistics are exact at a
writable open of a table that holds none or whose row count changed tenfold since its
statistics, and the prior statistics stand in between. The analysis reads every row of such a
table, so its cost grows with the table. A busy refusal of it leaves the open in place, because
it changes cost only and the next writable open analyzes again; any other refusal fails the
open as `DRIVER`, so a file whose index is corrupt never opens. The busy path is unproven by
test: the schema transaction takes the same write lock on the same thread immediately before the
analysis, so nothing can stage the refusal between them without a seam, and a seam there
would reopen it. The `pragma` method with
`optimize` runs the engine's default mask, whose bounded statistics a following open keeps
until the row count changes tenfold.

Inside the open transaction, after validation, a writable open drops every index created on
a deployed table (`origin` `c` in `pragma_index_list`) whose name the deployed schema does not
derive, so the file's created indexes equal the deployed schema's; an index is derived data,
so a drop loses no row. A `readonly` open drops nothing, and an undeclared unique index still
raises `DRIVER`.

Each open connection is a `SQLiteConnection`, which keeps up to `STATEMENT_LIMIT` prepared
statements keyed by SQL text and evicts the least recently used. Point and list reads, list
deletes, writes, pages, counts, and aggregates reuse them; a stream prepares its own statement,
because a statement with an open iterator cannot run again. The `close` method and the next
`open` drop the cache with the connection. A cached point read skips the statement's compile,
which `tests/src/server/drivers/SQLiteDriver.bench.ts` reads beside the wrapper alone.

### Persistence with the IndexedDB driver

Feature-detects `indexedDB`, opens a database over the IndexedDB driver, writes one row, and runs a query the driver answers with a key range:

```ts
import { createDatabase } from '@orkestrel/database'
import { createIndexedDBDriver } from '@orkestrel/database/browser'
import { stringShape } from '@orkestrel/contract'

// Feature-detect before reaching for it — IndexedDB is a browser-only global.
if (typeof indexedDB !== 'undefined') {
	const db = createDatabase({
		driver: createIndexedDBDriver('app'),
		tables: { users: { id: stringShape(), name: stringShape() } },
	})
	await db.table('users').set({ id: 'u1', name: 'Ada' }) // persisted to IndexedDB
	await db
		.table('users')
		.query()
		.condition({ column: 'id', operator: 'equals', values: ['u1'], connector: 'and' })
		.collect() // answered by a key range on the primary key
}
```

`IndexedDBDriver.open()` first makes a metadata-only bootstrap connection and,
inside one readonly transaction, tests whether the `'metadata'` key exists and
reads its value. Absence returns `undefined`; a present malformed value
(including stored `undefined`) throws a payload-safe `DRIVER` error without
publishing schema/identity/connection state or changing the record. The
bootstrap closes in every outcome, so external repair or version activity is
not blocked and the same driver may retry. It then connects the deployed
`DriverMetadata.schema` plus `__metadata__`; it does not create the target declaration
before reconciliation.

`open()` drops every index of a deployed table that the deployed schema does not declare: the
stored schema of a versioned database, and the declared schema of an unversioned one. It
drops them on its own connection at the next version, then makes its final open pinned for
a versioned database and unpinned for an unversioned one, and a dropped index loses no row.
When another connection bumps the version between the driver's read of it and that
upgrade, `open()` rejects with `DRIVER` whose `context.retryable` is `true`; call
`open()` again. Two builds that declare different indexes on one unversioned database name
each drop the other's index at their `open()`, and the other's next open creates it again,
so give each build its own database name.

The plan keeps native the one access path `findAccessPlan` ranks first, with the order, the
page, `count`, `minimum`, and `maximum` that path serves (`planIndexedDBQuery`), and the
core engine runs the rest — see [Plans and residual work](#plans-and-residual-work) and
[IndexedDB planning](#indexeddb-planning). A stream and `scan` read at most
`STREAM_BATCH_SIZE` rows per transaction and resume after the final key of each batch,
because a transaction cannot stay open across your awaits. A native page reads no row past
`offset + limit`; a page with residual conditions stops after the batch that holds its last
match. A stream walking the primary key or an index
holds one batch; a listed stream, an `any` or an index range read out of its index order,
holds its sorted primary keys plus one batch. A direct stream applies a residual condition
and page to each batch as it arrives, and only a residual order holds every match. The
stream reads each batch at its own moment, so a row another write moves past the stream's
position can appear twice or not at all. A stored value that is no record raises `DRIVER` with `context.code` `'RECORD'`
from a read, `MIGRATION` inside `migrate()`, and the payload-safe metadata refusal from
`open()` and `metadata()`; none of them carries the stored value.
`IndexedDBDriver` implements `plan?` / `records?` / `aggregate?` / `stream?` / `migrate?` /
`metadata?` / `stamp?` (persisted into a reserved `__metadata__` store, `METADATA_STORE` —
`open()` throws `DatabaseError('VALIDATION')` if a declared table is
literally named `__metadata__`), but omits `transaction?` (the underlying
`IDBTransaction` auto-commits the moment control yields to a non-IDB
`await`) by IndexedDB's own nature. A non-empty `migrate({ plan, metadata })` performs DDL,
row transformations, and the metadata write in the same versionchange
transaction; a metadata-only input uses one ordinary `__metadata__` write
transaction. A failed upgrade reconnects the old deployed schema, pinned at the stored version
when metadata is stored, so `migrate()` raises `MIGRATION` and leaves the driver usable. Each point
`write` / `insert` / `delete` still uses one explicit
wrapper `database.write(table, scope)` transaction: the signal aborts it only
while active, a signal-driven rollback maps to `DatabaseError('ABORTED')`, and
native transaction completion is the commit boundary a late abort cannot
rewrite.
When two connections of one origin each call `Table.add` for one key at once, one call
resolves and the other rejects `CONFLICT` with `context.duplicate` set to `true`, where
`Table.set` resolves both (the claim-exclusion case in
`tests/src/browser/drivers/IndexedDBDriver.test.ts`).
A table checks paging inside the query door: `limit` and `offset`, when present, must be
nonnegative integers, and zero is legal. Every table and query path refuses with one evidence
shape, `VALIDATION` with `table` and `faults`, a fault at `['limit']` or `['offset']`.
`Query.limit` and `Query.offset` refuse synchronously through the same door and leave the
builder unchanged; `Table.records`, `count`, and `aggregate` return a rejected promise; and
`Table.scan` raises at its first step. `count` and `aggregate` check paging even though their
unpaged semantics ignore it. A driver's own hooks (`records`, `stream`, `aggregate`, and the
SQL compilers) keep `validatePage`, whose `VALIDATION` context names the `field` and its
`value`, rendering `NaN` and infinity as strings.

### IndexedDB planning

The pure planner behind `IndexedDBDriver`'s `plan` shows which access path a read takes
before the read touches a browser database. When every connector is `and`, it ranks the
paths the conditions admit by a fixed rule, because IndexedDB has no statistics and reads
one index per read: primary-key `equals` or `any` first, then a compound index matched on
two or more columns, then a single-column index with `equals` or `any` beside a compound index
whose leading column alone an `equals` binds, then a range or `starts` on the primary key or
an index. An index holds no entry for a row whose field is
absent or `null`, so `below`, `to`, an order, `minimum`, and `maximum` read an index only
for a column declared required. `any` reads one `get(keys)` on the primary key, or one
`only` range per value on an index sorted into primary-key order, and its page reads the
listed keys first and only the page's rows. When the access path and the order's path
differ, the access path wins and the order sorts as residual:

```ts
import type { Condition, TableSchema } from '@orkestrel/database'
import { isKey } from '@orkestrel/database'
import {
	conditionToRange,
	deriveIndexedDBIndexName,
	findAccessPlan,
	planIndexedDBQuery,
} from '@orkestrel/database/browser'

const schema: TableSchema = {
	name: 'users',
	primary: 'id',
	columns: [
		{ name: 'id', storage: 'text', optional: false, nullable: false },
		{ name: 'age', storage: 'integer', optional: false, nullable: false },
		{ name: 'city', storage: 'text', optional: true, nullable: false },
	],
	indexes: [['age'], ['city']],
}

isKey('u1') // true — a string is a usable IndexedDB key
isKey(true) // false — a boolean is not
deriveIndexedDBIndexName(['city', 'age']) // '2#4:city3:age'

const equalsAge: Condition = {
	column: 'age',
	operator: 'equals',
	values: [30],
	connector: 'and',
}
conditionToRange(equalsAge) // an IDBKeyRange.only(30) — an exact comparison operator

// No condition narrows, so the plan reads the whole store; the page is native:
planIndexedDBQuery({ limit: 10 }, schema, ['age', 'city']) // { native: { limit: 10 }, residual: {} }

// A range over the required `age` index is the access path, and it serves an order on age:
const fromAge: Condition = { column: 'age', operator: 'from', values: [18], connector: 'and' }
const byAge = [{ column: 'age', direction: 'descending' as const }]
planIndexedDBQuery({ conditions: [fromAge], order: byAge, limit: 10 }, schema, ['age', 'city'])
// { native: { conditions: [fromAge], order: byAge, limit: 10 }, residual: {} }

// `below` on the optional `city` column would miss rows without a city, so it stays residual:
const belowCity: Condition = { column: 'city', operator: 'below', values: ['m'], connector: 'and' }
planIndexedDBQuery({ conditions: [belowCity] }, schema, ['age', 'city'])
// { native: {}, residual: { conditions: [belowCity] } }
findAccessPlan({ conditions: [fromAge] }, schema, ['age', 'city'])
// { conditions: [fromAge], columns: ['age'], prefix: 0, index: 'age', range: an IDBKeyRange bounding age >= 18 }
```

### IndexedDB error mapping

`IndexedDBDriver` never lets a raw backend fault cross its `DriverInterface`
surface — every one is mapped to a `DatabaseError`, the original preserved
as `context.cause`:

```ts
import type { IndexedDBError } from '@orkestrel/indexeddb'
import { mapIndexedDBError, mapMigrationError } from '@orkestrel/database/browser'

declare const fault: IndexedDBError // a caught backend fault

mapIndexedDBError(fault) // → DatabaseError('CONFLICT' | 'CLOSED' | 'DRIVER', ...)
mapMigrationError(fault) // → the same, but an UPGRADE or a RECORD fault becomes 'MIGRATION'
```

### Practices

- **Declare tables in `createDatabase({ tables })` and hold the handles** —
  `const users = db.table('users')`; reuse them rather than re-resolving.
- **Writes admit whole, reads narrow.** At an unknown-input boundary, repair
  loose data (`'41'`) through `repairValue(table.contract, input)` and write
  its value; a refusal carries the faults to report. Trust `get` / `records`
  to return the row type.
- **Use `resolve` when absence is an error**, `get` when it is expected —
  `resolve` throws `NOT_FOUND`, `get` returns `undefined`.
- **Reach for `query()` over `records()`** — the builder compiles a portable
  `QueryInput`; `filter` is the JS escape hatch when an operator won't express
  it.
- **Use `import` to add tables and views to the shared store before its first
  open/use** and `export` to move a schema across environments. Once opening
  starts, `import` conflicts; after `close`, it is closed.
- **Wrap multi-write invariants in `transaction`** — a throw rolls every
  table back.
- **Observe, don't drive** — subscribe to `db.emitter` (transaction
  lifecycle) / `table.emitter` (per-row `write` / `remove` / `clear`, key
  only) for cache invalidation, sync, or metrics (see
  [Observing](#observing)); emitting is a pure side-channel, so a listener
  never changes what a write or transaction does (and a throwing one can't
  corrupt it).
- **Use `InMemoryDriver` for tests and ephemeral data** — no I/O, and
  `JSONDriver` swaps in unchanged when writes need to survive a restart.

## Migrating from 0.0.24

The coverage wave changes these exports and behaviors; each consumer changes in the release
that adopts it. A name in this section that the package no longer exports is written plain.

| 0.0.24                                                                                                                                                                                                                                                       | This release                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DriverInterface.snapshot, on `InMemoryDriver`, `JSONDriver`, `SQLiteDriver`, and `IndexedDBDriver`                                                                                                                                                           | Removed; a scope on a driver without `transaction?` runs through `StorageJournal`, and a custom driver drops the member                                                                                                 |
| A custom `StorageInterface` with single-key `read`, `write`, `insert`, and `delete`                                                                                                                                                                          | Each member adds its list overload: `read(table, keys)`, `write(table, keys, rows, options?)`, `insert(table, keys, rows, options?)`, and `delete(table, keys, options?)`, each one call that applies every row or none |
| A `Table` batch (`set`, `add`, `update`, `remove` of a list) that kept the rows ahead of a failure                                                                                                                                                           | The batch applies no row; a caller that relied on the earlier rows writes them as their own batch                                                                                                                       |
| An abort between the items of a batch                                                                                                                                                                                                                        | The signal is checked at entry and at the driver's commit point; an abort ahead of the commit applies no row                                                                                                            |
| `Table.remove(keys)` answering one boolean per key                                                                                                                                                                                                           | One boolean, true only when every distinct listed key held a row and was removed, a repeated key counting as one; `has(keys)` keeps one answer per key                                                                  |
| A read naming an undeclared column in a condition, an ordering term, or the aggregate, an unknown operator, connector, or direction, a wrong arity, an empty or non-string column path, or an operand of another storage class, answered with 0 or every row | `VALIDATION` with `table` and every fault, raised before any driver call; a caller corrects the read                                                                                                                    |
| A fractional or negative `limit` or `offset` refused without `table`                                                                                                                                                                                         | The door refuses it with `VALIDATION` and `table`, and `scan` raises at its first step instead of at the call                                                                                                           |
| A non-string operand of `like`, `glob`, `starts`, or `ends`, or a `null` read, matching no row                                                                                                                                                               | `VALIDATION`                                                                                                                                                                                                            |
| An unknown aggregate operation answering a maximum, or a missing column raising a raw `TypeError`                                                                                                                                                            | `VALIDATION` naming `aggregate.operation` or `aggregate.column`                                                                                                                                                         |
| `null` on a column that is not nullable, `undefined` on one that is not optional, or either under a range operator, matching no row                                                                                                                          | `VALIDATION`; read absence with `absent` or `present`                                                                                                                                                                   |
| A lone surrogate in a `text` value, a key, or a text operand, stored by SQLite as U+FFFD                                                                                                                                                                     | `VALIDATION` with `table` and `column` on every driver                                                                                                                                                                  |
| A `literalShape` column whose members span more than one class, stored as `text`                                                                                                                                                                             | `json` storage, as a union is                                                                                                                                                                                           |
| findAccessCondition(input, schema, indexes) and deriveAccessPlan(condition, schema)                                                                                                                                                                          | `findAccessPlan(input, schema, indexes)`, which returns the ranked `AccessPlan`: its `conditions`, `columns`, `prefix`, and `index`, `range`, or `keys`                                                                 |
| `AccessPlan` as `{ index?, range? }`                                                                                                                                                                                                                         | `{ conditions, columns, prefix, index?, range?, keys? }`; `{}` as a whole-store read is `{ conditions: [], columns: [primary], prefix: 0 }`                                                                             |
| `IndexedDBDriver` answering one condition natively and reading every candidate row for an order, a page, or a count                                                                                                                                          | It ranks one access path, serves the order, page, `count`, `minimum`, and `maximum` that path serves, declares `aggregate?`, and streams in batches of `STREAM_BATCH_SIZE`                                              |
| An undeclared index surviving `IndexedDBDriver.open()`                                                                                                                                                                                                       | `open()` drops it on a connection at the next version; a concurrent bump raises `DRIVER` with `context.retryable`                                                                                                       |
| A stored IndexedDB value that is no record                                                                                                                                                                                                                   | A read raises `DRIVER` with `context.code` `'RECORD'`; `migrate()` raises `MIGRATION`; the metadata record raises the metadata-invalid refusal                                                                          |
| A transaction on `InMemoryDriver` or `IndexedDBDriver` that copied the whole store                                                                                                                                                                           | The journal reads and restores only the keys the scope touched, and a `clear` journals its table alone                                                                                                                  |
| `createSQLiteDriver` returning `DriverInterface`                                                                                                                                                                                                             | It returns `SQLiteDriverInterface`, which adds the `pragma` method; `SQLiteDriver` implements it                                                                                                                        |
| A SQLite scope, list write, and `migrate` opening with a deferred `BEGIN`                                                                                                                                                                                    | Each opens with `BEGIN IMMEDIATE`; a contended scope is refused at its start, before its callback runs                                                                                                                  |
| A writable SQLite file keeping the engine's journal mode                                                                                                                                                                                                     | It opens under `journal_mode = WAL` unless `pragmas` names `journal_mode`; a `':memory:'` database and a `readonly` open keep theirs                                                                                    |
| A SQLite open that analyzed nothing                                                                                                                                                                                                                          | A writable open runs `PRAGMA optimize = 0x10002` after its schema transaction; the `close` method runs nothing                                                                                                          |
| An index created on a deployed SQLite table and no longer declared, kept at open                                                                                                                                                                             | A writable open drops it; a `readonly` open drops nothing                                                                                                                                                               |
| A `pragmas` value that is any finite number                                                                                                                                                                                                                  | A value is a 32-bit signed integer or a bare keyword, through `isPragmaValue`                                                                                                                                           |
| An integer `sum` past 2^53 on SQLite raising `DRIVER`                                                                                                                                                                                                        | `sum` compiles to `TOTAL`, the engine's float sum, with `undefined` over no value                                                                                                                                       |
| An order on a SQLite column that is both optional and nullable, and the equality family on a nested path, read by the core                                                                                                                                   | The order is native behind a rank term, and the equality family with scalar operands under a `json` head is a prefilter the core rechecks                                                                               |

The paging wave changes these exports and behaviors; under the no-shim law, each consumer
changes in the release that adopts it. A name in this section that the package no longer
exports is written plain, without code formatting.

| 0.0.23                                                                                                                                      | This release                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| matchesQueryExactly(input, schema)                                                                                                          | `planSQLiteQuery(input, schema)`, which returns a `ReadPlan`; a read is wholly native when `residual` equals `{}`                                                                                                                                                                                                                     |
| `compileQuerySQL(input, schema)`                                                                                                            | Same name and signature; pass it `planSQLiteQuery(input, schema).native`. Its SQL changes: `starts` compiles to an index range, `any` and `none` bind one `json_each` parameter, every condition beside an `any` on the primary key is pinned behind unary `+`, and the primary-key tie term carries the final order term's direction |
| matchesConditionExactly                                                                                                                     | `matchesSQLiteCondition(condition, schema)`                                                                                                                                                                                                                                                                                           |
| matchesOrderExactly, matchesAggregateExactly, EXACT_COLUMN_STORAGE, EXACT_RANGE_COLUMN_STORAGE                                              | Removed; `planSQLiteQuery` answers each question                                                                                                                                                                                                                                                                                      |
| selectPlan(input, schema, indexes)                                                                                                          | `findAccessPlan(input, schema, indexes)` for the access path, and `planIndexedDBQuery(input, schema, indexes)` for the split                                                                                                                                                                                                          |
| QueryPlan                                                                                                                                   | `AccessPlan`                                                                                                                                                                                                                                                                                                                          |
| `InMemoryDriver.stream`, `JSONDriver.stream`                                                                                                | Removed; call `Table.scan`, or `streamPlannedRows` over the driver                                                                                                                                                                                                                                                                    |
| `matchesWildcardSegment(value: string, segment: string, …)`                                                                                 | `matchesWildcardSegment(value: readonly string[], segment: readonly string[], …)`, over code points                                                                                                                                                                                                                                   |
| `decodeValue` and `decodeRow` returning absence for a malformed cell                                                                        | Both raise `DRIVER` with `table`, `column`, and `key`                                                                                                                                                                                                                                                                                 |
| `compileOrderSQL` ending with a bare primary-key term                                                                                       | The primary-key term always carries `ASC` or `DESC`, in the direction of the final term                                                                                                                                                                                                                                               |
| A read that skipped a nonconforming stored row                                                                                              | `get`, `records`, and `scan` raise `DRIVER` with `table`, `key`, and `faults`                                                                                                                                                                                                                                                         |
| `count` skipping a nonconforming stored row                                                                                                 | `count` is `aggregate('count')`: it counts every stored row its conditions match, a nonconforming row included, and raises nothing, because it returns no row                                                                                                                                                                         |
| A driver with `records`, `stream`, or `aggregate` and no `plan`                                                                             | The core never calls those hooks and reads the driver over `scan`; a custom driver adds `plan` to keep its pushdown                                                                                                                                                                                                                   |
| Any `pragmas` entry on `createSQLiteDriver`                                                                                                 | Each name must pass `isPragmaName` and be one of `PRAGMA_NAMES`, matched exactly, and each value must pass `isPragmaValue`; anything else throws `VALIDATION` at construction                                                                                                                                                         |
| `compileConditionSQL` and `compileQuerySQL` leaving `equals` / `not` with `undefined`, and lists holding `null` or `undefined`, to the core | Each compiles natively: `undefined` to `IS NULL` / `IS NOT NULL` on a column that stores absence, and a list to `IN (…)` joined with the null and absence tests its flags define, the `none` complement included                                                                                                                      |

The paging wave added names that its review then renamed or folded before release:
compactReadInput is `normalizeReadInput`; comparePlans is `scanPlans`; containsValue is
`matchesListed`; matchesNativeCondition is `matchesSQLiteCondition`; findNativeColumn is
`findSQLiteColumn`; wrapValued is `compileGuardedSQL`; REFUSED_PRAGMAS is `PRAGMA_NAMES`, an allowlist; collectRows is removed in favor of
`Array.fromAsync`; matchesNativeOrder and matchesNativeAggregate fold into
`planSQLiteQuery`; classifyAbsence and the ColumnAbsence type fold into
`compileConditionSQL`; decodeStoredValue folds into `decodeValue`; and `isScalar` narrows
to `Scalar`.

## Tests

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔ compiler-resolved public-entry bijection across `src/core`, `src/server`, and `src/browser`, including fail-closed temporary-project coverage for barrel resolution and unsupported exports, each interface ↔ implementing-class method bijection, and the equality gate: every `Summary` cell against its declaration's description paragraph, the titled `Create a database` fence against the `@example` block of that title (pinned so the titled pair cannot be retired silently), and the README pitch against this guide's tagline. It also compiles every TypeScript fence against the published entry specifiers and runs the flagship fences, asserting the values their comments claim.
- [`tests/src/core/cloners.test.ts`](../tests/src/core/cloners.test.ts) — `cloneDriverMetadata` ownership: normalized deeply frozen distinct output, caller-mutation isolation, and `VALIDATION` translation for malformed, cyclic, functional, accessor, and unexpected/revoked-proxy inputs without leaking raw Contract or caller errors; `normalizeDriverSchema`'s sorted, deeply frozen canonical snapshot and its `VALIDATION` refusal.
- [`tests/src/core/compilers.test.ts`](../tests/src/core/compilers.test.ts) — `planMigration`'s step order and its `MIGRATION` throw on a shared column's storage/nullability drift, and `projectMigrationSchema`'s sequential projection.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — total boundary guards for keys, columns, tables, driver schemas, migrations, inputs, and metadata.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — the query engine: `validatePage`'s strict page matrix, deterministic field order, exact non-finite diagnostics, and legal zero; `findColumn`'s flat-column lookup and its `undefined` miss; `resolvePrimary`'s declared-or-default key and `requireColumns`'s typed map lookup with its `NOT_FOUND` throw; `compareValues` total order, every `matchesCondition` operator (the equality family — `equals` / `not` / `any` / `none` — through `equalsValue`, including `NaN`-equals-`NaN`; the range family through `compareValues`), `matchesQuery` folding, `filterRows`, `sortRows`, `applyQuery`, `computeAggregate`, `extractKey`, `shapeToColumnStorage`'s shape → portable-type mapping (scalars, `json` for object/array/union/raw, optional/nullable unwrap, literal-by-values), total `isDriverMetadata` rejection of malformed and unexpected getter/proxy input, `equalsValue`'s structural equality, and the `scanDriver` / `conformDriver` / `auditDriver` battery against `InMemoryDriver` and a deliberately-broken driver (each check fails with a `CONFORMANCE` `DatabaseError`), including the deepened `write-read` nested-field checks, the journal phase (a shallow-copying driver fails it), and the batch phase (a per-row list insert fails it); `buildBatch`'s pairing and refusals and `computeRemoved`'s first-occurrence rule.
- [`tests/src/core/drivers/InMemoryDriver.test.ts`](../tests/src/core/drivers/InMemoryDriver.test.ts) — the driver primitive: `open(schema)` readies tables, read/write/atomic-insert/delete/keys/scan/clear, list reads in key order, list writes and inserts that apply every row or none, list deletes that report each key once, duplicate-insert `CONFLICT`, non-JSON row isolation through native `structuredClone`, metadata stamp/migrate/copy-out ownership through `cloneDriverMetadata`, strict stream paging, and pre-aborted point mutations rejecting `ABORTED` without changing rows.
- [`tests/src/core/Database.test.ts`](../tests/src/core/Database.test.ts) — declared tables, lazy connect, typed CRUD, custom keys, indexes, import/export, and callback transactions: whole accepted-operation drain, synchronous-throw and asynchronous-rejection reason identity, caught-operation rejection still rolling back, callback-over-drain error precedence, root/import/lifecycle/nesting barriers, stale scoped table/query/cursor/stream invalidation, and truthful successful-rollback-only events. It also covers explicit migration and versioned open: deployed-schema-first reconciliation, fresh stamp, same-version no-op, atomic upgrade input, higher-version rejection, paired-hook enforcement (metadata-only and stamp-only are inert), and migrate-event behavior.
- [`tests/src/core/ScopedIterator.test.ts`](../tests/src/core/ScopedIterator.test.ts) — direct internal continuation-lifetime coverage: tracked `next` / `return` / `throw`, the readiness thunk running before every advance and its failure preempting the source, synchronous source throws, missing methods, concurrent accepted continuations, idle iterators, late conflicts, and exactly-once rejected cleanup.
- [`tests/src/core/DriverIterator.test.ts`](../tests/src/core/DriverIterator.test.ts) — direct root-driver continuation coverage: pre/post-read guards, produced-row discard, terminalization, return races, missing methods, throw delegation, and exactly-once cleanup.
- [`tests/src/core/Table.test.ts`](../tests/src/core/Table.test.ts) — `Table`'s keyed CRUD + batch overloads, payload-safe bounded contract diagnostics, strict paging at every read boundary, whole-row admission with its refusals of a mistyped value (a numeric string included), an undeclared column, a missing column, and two faults at once, each fault named in the message, and the raw-column nested-key admission, `add` dispatch through atomic `insert` (including concurrent duplicate claims), one driver call per batch read through a `StorageRecorder`, batches that apply every row or none, a list `remove` that answers true only when every distinct listed key held a row and was removed, a repeated key counting as one (a transaction view included), empty lists that answer and touch no row, and the emitter's post-commit and no-aborted-event behavior. The query door: every refusal class through `records`, `count`, `aggregate`, `scan`, and each `query()` terminal with no driver call, the reads admitted at each class's edge, and a lone surrogate refused in a written `text` value and a key.
- [`tests/src/core/Query.test.ts`](../tests/src/core/Query.test.ts) — `Query`'s where / and / or dispatch, ordering, synchronous strict page builders with no failed mutation, legal zero, `filter`, and aggregates.
- [`tests/src/core/contracts.test.ts`](../tests/src/core/contracts.test.ts) — `queryInputContract`: each operator's arity on both sides, the operator candidates of an unknown operator, the column forms, and the closed object.
- [`tests/src/core/StorageRecorder.test.ts`](../tests/src/core/StorageRecorder.test.ts) — the recorder over real drivers: rows returned and yielded per member, scoped calls inside a native transaction, the members it declares, a rejected call and an unpulled stream each counted as invoked, and a stream abandoned early or failing part way.
- [`tests/src/core/RecordedStorage.test.ts`](../tests/src/core/RecordedStorage.test.ts) — each call reported as it is invoked with its keys and rows, a rejected call and an unpulled scan counted, each keyed call forwarded in its received form, and a scan that throws part way.
- [`tests/src/core/Table.bench.ts`](../tests/src/core/Table.bench.ts) — the point read on a held table and through `database.table(name)`, a scope with one read, and the door on a ten-condition count, beside a published build that `DATABASE_BASELINE` names; `npm run test:bench` runs it and no gate does.
- [`tests/src/core/StorageJournal.test.ts`](../tests/src/core/StorageJournal.test.ts) — the before-image journal over a real `InMemoryDriver`: restore of updated, inserted, and deleted keys, one list read per call and one restore call per kind, no call when nothing was recorded, and the adverse orderings (unawaited writes to one key, a write on each side of a `clear`, a table cleared alone, a failed prior read that records nothing so a later write records its prior row, a delayed prior read that a later write to the same key waits on, a mismatched batch).
- [`tests/src/core/ScopedStorage.test.ts`](../tests/src/core/ScopedStorage.test.ts) — the scoped-storage lifetime boundary: forwarding of each member's single and list forms, refusal of every member once the guard throws, and a scan advance refused after the scope settles.
- [`tests/src/core/Cursor.test.ts`](../tests/src/core/Cursor.test.ts) — cursor behavior over a key snapshot: `value` / `index` / `done`, serialized overlapping `next` / `update` / `remove`, rejection recovery, synchronous runner admission, terminal close before queued work and during dispatched reads/mutations, plus transaction-ledger regressions for deleted-key skipping, unawaited normalized updates, validation rollback, and retained closed/active conflicts.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts) — `createDatabase` / `createInMemoryDriver` each return a working instance of their interface (a round-trip end to end).
- [`tests/src/core/QuantileSketch.test.ts`](../tests/src/core/QuantileSketch.test.ts) — DDSketch 100k-sample 6-order-of-magnitude accuracy (`<= 1%` in `< 4 KB`), associative merge, signed zero, bin collapse, and `VALIDATION` refusals.
- [`tests/src/core/FrequencySketch.test.ts`](../tests/src/core/FrequencySketch.test.ts) — bounded heavy-hitter 100k Zipfian (`s = 1.2`) top-10 recall (`100%`), exact additive error bounds, split merge, weights, and `VALIDATION` refusals.
- [`tests/src/core/CardinalitySketch.test.ts`](../tests/src/core/CardinalitySketch.test.ts) — HyperLogLog distinct-cardinality accuracy across `n = 10^2..10^6` against exact `Set` within `3σ` in `4,096 B`, associative/commutative merge, JSON snapshot roundtrip, and `VALIDATION` refusals.
- [`tests/src/core/TransactionScope.test.ts`](../tests/src/core/TransactionScope.test.ts) — direct transaction-lifetime coverage: `accepting` and the `check` refusal, synchronous admission through `track`, a synchronous operation throw captured as a rejection, unawaited work contained by `drain`, the drain loop re-reading work another tracked operation admitted, first-failure identity preserved across repeated drains, and `stream`'s per-continuation boundary leaving an idle iterator unpinned.
- [`tests/src/core/DatabaseContext.test.ts`](../tests/src/core/DatabaseContext.test.ts) — direct shared-context coverage: `register`'s identical-schema merge, its `VALIDATION` conflict, and its `CONFLICT` / `CLOSED` refusals; idle → open → closed transitions emitted once with one shared readiness promise; root admission, its transaction-time `CONFLICT`, and close-time drain; transaction commit / rollback events and value or error propagation, nested-transaction refusal, entry-only signal checking, and a fresh `TransactionScope` per attempt; explicit migration's missing-hook and post-open refusals; and versioned reconciliation's fresh stamp, newer-store rejection, differing-schema rejection, and same-version no-op.
- [`tests/src/core/DatabaseTransaction.test.ts`](../tests/src/core/DatabaseTransaction.test.ts) — direct transaction-view coverage: the typed table `table()` builds over the scoped driver, its writes landing straight on that driver, the scope `CONFLICT` after settlement, the `NOT_FOUND` refusal for an undeclared table, a per-table primary override, a scoped table refusing work started after settlement, and the configured generator minting a key for a keyless write.
- [`tests/src/server/factories.test.ts`](../tests/src/server/factories.test.ts) — `createJSONDriver` / `createSQLiteDriver` each return a working `DriverInterface` instance (a round-trip end to end), drive the core `createDatabase` stack, and persist across a reopen; `createSQLiteDriver` requires a path and opens an in-memory database only with `path: ':memory:'`.
- [`tests/src/server/drivers/JSONDriver.test.ts`](../tests/src/server/drivers/JSONDriver.test.ts) — `JSONDriver` persistence plus atomic insert and the exclusive point-mutation queue: an empty list that leaves the file in place, a failed clear flush that leaves every row in memory, queued abort/no late start, active staging restoration, cleanup-success error precedence, deterministic real-filesystem persistence-plus-cleanup dual failure with exact evidence and queue recovery, read isolation, concurrent-writer ordering, fail-closed real-filesystem coverage for non-absence reads, invalid syntax/documents/table sets/containers/rows/metadata, byte preservation, no partial publication, application-invalid row retention, payload-safe rejection, strict stream paging, and same-instance external-repair retry; synchronous root/scoped stamp and migration ownership, deeply frozen distinct copy-out, deployed-schema-first open, isolated callback/root-migration candidates whose rows/schema/metadata publish only after file replacement succeeds, transaction-time root scan/stream continuation conflicts with terminal cleanup, post-native-rollback rejection replacement, and two instances over one file that each resolve a `Table.add` of one key beside one instance's duplicate `CONFLICT`.
- [`tests/src/server/drivers/SQLiteDriver.test.ts`](../tests/src/server/drivers/SQLiteDriver.test.ts) — `SQLiteDriver`'s native surface: deployed-metadata-first open and reconciliation; fail-closed malformed metadata, physical schema disagreement, and persisted-table loss before DDL, including deterministic first-loss evidence, physical non-recreation, external repair, and same-driver retry; root/scoped stamp/migration ownership and distinct deeply frozen copy-out; atomic insert/duplicate `CONFLICT`; point-mutation abort boundaries; strict direct records/aggregate/stream paging; native planned query and aggregate paths, the paging readings, the operator matrix, and `EXPLAIN QUERY PLAN` of the native plan; list reads and deletes as one statement, a conflicting batch that applies no row outside a scope and rolls back to its savepoint inside one, and one commit per batch read through the file change counter under a rollback journal; atomic `MigrationInput` schema/rows/metadata at the root; fixed-literal savepoint containment for a caught migration failure while its callback transaction remains active; candidate-schema publication only after commit; callback transaction barriers/invalidation including root continuation cleanup; payload-safe rejection; post-native-rollback rejection replacement; backend-fault mapping, `SQLITE_LOCKED` without `retryable` included; the rows-read tripwire `plantTripwire` plants beyond each page; `BEGIN IMMEDIATE` across two drivers on one thread and against a worker-thread holder under a `timeout`; the WAL default; statistics at a writable open; `pragma` and its name door; the index reconcile at open; native orders on a column with both flags; the nested-path prefilters per operator and scalar class; an integer `sum` as `TOTAL`; and engine parity.
- [`tests/src/server/SQLiteConnection.test.ts`](../tests/src/server/SQLiteConnection.test.ts) — the per-connection statement cache: one cached statement per text, least-recently-used eviction past `STATEMENT_LIMIT` with a text used since kept.
- [`tests/src/server/drivers/SQLiteDriver.bench.ts`](../tests/src/server/drivers/SQLiteDriver.bench.ts) — run by `npm run test:bench`, outside every gate: the point read, a 100-key list, an `any` of 100 keys beside a tenant, a page, a count, and a 100-row batch through `Table` beside the wrapper alone, on 80646 narrow and mixed rows.
- [`tests/src/server/helpers.test.ts`](../tests/src/server/helpers.test.ts) — the SQLite bridge: `quoteIdentifier`, codecs, row extraction, `deriveSQLiteIndexName` exact bytes, the planner `planSQLiteQuery` and its `matchesSQLiteCondition` / `computeSuccessor` predicates, `validatePragmas`, strict decode, and `matchesSQLiteAffinity`.
- [`tests/src/server/compilers.test.ts`](../tests/src/server/compilers.test.ts) — the coherent SQL-emitter cluster: column/field/aggregate compilation, table/index/migration DDL, and the strict-page `QueryInput` → SQL pipeline with exact statements and parameters.
- [`tests/src/server/inferers.test.ts`](../tests/src/server/inferers.test.ts) — `inferValueStorage`'s nested-operand storage inference: the `ColumnStorage` a `json_extract` operand must encode as, over booleans, integral and fractional numbers, bigints, objects and arrays, strings, `null`, and `undefined`; and `inferSentinelType`'s class per storage, read against a declared table and through the `encodeValue` and `decodeValue` sentinel round trip.
- [`tests/src/server/integration.test.ts`](../tests/src/server/integration.test.ts) — cross-backend behavioral parity: the same `QueryInput` set run against `InMemoryDriver` and `SQLiteDriver` (native and residual reads) produce identical rows/counts/aggregates, and the text-order exemption names the ids SQLite returns under its binary order. Each wrong-class read in its refused-parity table raises the same `VALIDATION` refusal on both engines.
- [`tests/src/browser/drivers/IndexedDBDriver.test.ts`](../tests/src/browser/drivers/IndexedDBDriver.test.ts) — `IndexedDBDriver` against real IndexedDB: metadata-only bootstrap and deployed-schema-first reopen, one-transaction `has`/`get` absence discrimination, fail-closed malformed-metadata preservation (including stored `undefined`) and persisted-store loss with deterministic first-loss evidence, physical non-recreation, extra-store retention, external repair, and same-driver retry; bootstrap-lifetime store/version capture and a competing versionchange proving the persisted final open is pinned and retryable; payload-safe errors and table rejection, closed failed state, reserved-store validation, atomic `add` insertion and duplicate `CONFLICT`, active/pre-dispatch/late abort boundaries, strict direct records/stream paging, the plan, the rows read per conformance read, list reads, inserts, and deletes in one transaction each, a journal scope whose native reads see its writes, schema/rows/metadata in one versionchange migration, metadata-only migration input, failed-upgrade reconnection to the old schema, metadata persistence, backend-fault mapping, confirmation that callback `transaction` is absent, a tripwire beyond each plan class's bound that the read never reaches, the differential of every plan class against the core engine, native counts and index extremes that return no row, streams that read one batch at a time, no index entry for a row missing its field, the index reconcile at open with its retryable concurrent bump, `DRIVER` for a stored non-record, and one `Table.add` winner per contended key across two connections beside a disjoint-key control and a `Table.set` loop that resolves both.
- [`tests/src/browser/drivers/IndexedDBDriver.bench.ts`](../tests/src/browser/drivers/IndexedDBDriver.bench.ts) — a bench no gate collects: the key-list, `any`, ordered page, `equals` page, `any` count, `equals` count, and batch cells over one client-shaped store, each beside the wrapper alone; run it with `vitest bench --config vite.config.ts --project src:browser --mode benchmark`.
- [`tests/src/browser/IndexedDBBatchIterator.test.ts`](../tests/src/browser/IndexedDBBatchIterator.test.ts) — `IndexedDBBatchIterator` over a real store: each batch resumes from the position the previous batch reports, a short batch ends the stream, and an empty batch ends it too.
- [`tests/src/browser/helpers.test.ts`](../tests/src/browser/helpers.test.ts) — the planner: `conditionToRange` over every comparison operator and `starts`, `findAccessPlan` ranking and its required-column rule, `deriveConditionPlan`, `deriveCompoundPlan`, `buildCompoundRange`, `rankAccessPlan`, `deriveOrderPlan`, `matchesAccessOrder`, `narrowRange`, `planIndexedDBQuery`, backend-error mapping with `RECORD`, and exact `deriveIndexedDBIndexName` bytes.
- [`tests/src/browser/factories.test.ts`](../tests/src/browser/factories.test.ts) — `createIndexedDBDriver` returns a working `DriverInterface` instance (a round-trip end to end).
- [`tests/src/browser/integration.test.ts`](../tests/src/browser/integration.test.ts) — cross-backend behavioral parity: the same `QueryInput` set run against `InMemoryDriver` and `IndexedDBDriver` produce identical rows/counts, including pushdown edge cases (`below`/`to` on a secondary-indexed column, a reversed `between`). Each wrong-class read in its refused-parity table raises the same `VALIDATION` refusal on both engines.

## See also

- [`contract.md`](contract.md) — the shape DSL and `createContract` a table is built on.
- [`AGENTS.md`](../AGENTS.md) — the rules; see § Documentation contract.
- [`README.md`](README.md) — the guides index.
