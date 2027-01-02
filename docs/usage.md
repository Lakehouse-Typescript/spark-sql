# Spark SQL sessions and query examples

[Project overview](../README.md) · [Quick start](../README.md#embedded-sql) · [Features](../FEATURES.md)

<a id="spark-sql--sessions-and-query-examples"></a>

[Project and setup](../README.md)

## Read a field from JSON

Reuse `session` from the [embedded example](../README.md#embedded-sql).
Bind the document as a parameter and select the field the caller needs.
The result is `[['東京']]`.

```js
const city = await session.query(
  "SELECT variant_get(parse_json($1), '$.city', 'string') AS city",
  { parameters: [JSON.stringify({ city: '東京', visits: 3 })] },
);
console.log(city.rows);
```

## Substrait plans

Execute a Substrait plan against tables registered in the session:

```js
import { SqlSession, memorySource } from 'spark-sql';

const session = new SqlSession().register(
  'events',
  memorySource(
    [{ name: 'id', type: 'integer' }],
    [[1], [2]],
  ),
);

const plan = {
  relations: [{
    kind: 'root',
    input: {
      kind: 'project',
      input: {
        kind: 'read',
        tableNames: ['events'],
        schema: { fields: [{ name: 'id' }] },
      },
      expressions: [{ kind: 'field', index: 0 }],
    },
    names: ['id', 'id_copy'],
  }],
};

const result = await session.querySubstrait(plan);
console.log(result.rows); // [ [ 1, 1 ], [ 2, 2 ] ]
```

The method accepts a structural plan object or a decoded Substrait plan.
Supported relations, functions, and signature behavior are listed in the
[Substrait guide](substrait.md).

Query result limits and cancellation options work through the same session API
as SQL queries.

## Connect to Apache Spark

Local SQL runs with `spark-sql` alone. For Spark Connect, install the connector
and Arrow, then check the import locally before starting a session.

```sh
npm install spark-sql ts-spark-connector arrow-typescript
node --input-type=module -e "await import('spark-sql/connect')"
```

Spark Connect offers remote access to a Spark session. Start a Spark Connect
server and make sure the `events` table is available in Spark SQL, then use the
client entry point:

```js
import { SparkSession } from 'spark-sql/connect';

const spark = SparkSession.builder()
  .config('spark.connect.url', 'sc://localhost:15002')
  .getOrCreate();

try {
  const rows = await spark.sql(
    'SELECT category, count(*) AS total FROM events GROUP BY category',
  ).collect();
  console.log(rows);
} finally {
  await spark.stop();
}
```

See the [Spark Connect guide](spark-connect.md) for connection strings,
results, and server setup.

## Connect through Spark Thrift Server

Install `hive-driver` for both TypeScript declarations and runtime connections.
Check the driver directly because the adapter loads it when you connect.

```sh
npm install spark-sql hive-driver
node --input-type=module -e "await import('spark-sql/thrift')"
node --input-type=module -e "await import('hive-driver')"
```

Spark Thrift Server provides a SQL connection through HiveServer2. The example
expects the `events` table to be available in Spark SQL.

```js
import { connectSparkThrift } from 'spark-sql/thrift';

const connection = await connectSparkThrift({
  host: 'localhost',
  port: 10000,
});

try {
  const result = await connection.query(
    'SELECT category, count(*) AS total FROM events GROUP BY category',
  );
  console.log(result.schema, result.batches);
} finally {
  await connection.close();
}
```

See the [Spark Thrift guide](spark-thrift.md) for transport and
credentials.

## SQL compatibility

The embedded engine follows Spark SQL behavior for its documented syntax and
functions. See [Compatibility](compatibility.md) for supported SQL,
runtime requirements, and reference results.

Choose `iceberg-sql` for embedded Iceberg queries, table maintenance and
snapshot operations. Choose `spark-sql` for Spark SQL syntax, Substrait plans
and remote Spark sessions. Both support local queries against Iceberg.

## Generate a sequence

```sql
SELECT id, id % 4 AS bucket FROM range(1000000) LIMIT 10
```

Use `range(end)` or `range(start, end, step)` in a full-access session.
The default start is zero and the default step is one. The end is exclusive.
Arguments are signed 64-bit integer literals. A negative step generates a
descending sequence. The engine generates the `BIGINT` column `id` in batches
and can stop early for a limit.

## Read rows by column name

Use `namedRows` with `query`, `stream` or `streamBatches`. Give each column
a unique alias. Each record keeps SQL values such as `bigint`, decimals and
`null`. Choose `copy: true` on `streamBatches` to keep borrowed buffers
after advancing. Pass the same `{ signal }` to the query and `namedRows`
to stop both upstream work and iteration within a batch.

Use `namedRows(result, { columns: ['id', 'status'] })` to choose the fields
for each record. With columnar batches, the adapter reads only the selected
vectors. An empty list yields one empty object per row.

For typed adapters, keep both the labels and cells as tuples. A source
with `columns: [{ name: 'id' }, { name: 'status' }] as const` and rows of
type `readonly [bigint, string | null]` yields `id: bigint` and
`status: string | null`. Use `NamedRowOf<typeof source>` to share that
record type. For labels discovered at runtime, check for `undefined` or
pass a fixed selection to have `namedRows` validate the labels up front.

```js
import { namedRows, SqlSession } from 'spark-sql';

const session = new SqlSession();
const result = await session.stream("SELECT 7 AS id, 'paid' AS status");
for await (const order of namedRows(result)) {
  console.log(order.id, order.status); // 7 paid
}
```

### Read a page from another SQL engine

For a Trino query page, pass its column labels and positional values directly
to `namedRows`. This example uses the same shape with local data.

```js
const page = {
  columns: [{ name: 'id' }, { name: 'note' }],
  data: [[9007199254740993n, null]],
};
const rows = namedRows({ columns: page.columns, rows: page.data });
for await (const row of rows) {
  console.log(row.id, row.note); // 9007199254740993n null
}
```

Check each page for a query error before reading its data. Follow
`nextPage` until the query finishes.

## Stop a read early

Pass `{ signal }` to `query`, `stream`, or `streamBatches` to cancel a read
when the caller stops waiting. An already aborted signal rejects with the
caller’s reason. For a successful partial read, break out of the loop to
close the iterator. You can reuse the session for the next query.

```js
const result = await session.stream('SELECT 1 AS id UNION ALL SELECT 2 AS id');
for await (const row of result.rows) {
  console.log(row);
  break;
}
const empty = await session.query('SELECT 1 AS id WHERE 1 = 0');
console.log(empty.rows.length); // 0
```

Use `scalar()` for a single value and `preview()` to check whether a result
contains more rows than you want to display.

```js
const count = await session.scalar('SELECT COUNT(*) FROM (VALUES (1), (2)) t');
const page = await session.preview('SELECT 1 AS id UNION ALL SELECT 2 AS id', {
  limit: 1,
});
console.log(count, page.rows, page.truncated); // 2n, [[1]], true
```

## Choose a row budget

`session.query(sql, { maxResultRows: 100 })` raises `SqlLimitError` when
the result exceeds 100 rows. Pass the same option to `stream` or
`streamBatches` for a ceiling on the entire stream across batches. Handle
errors while iterating because earlier rows may already have reached you.

| Session setting | Applies to |
| --- | --- |
| `maxResultRows` | All reads, including streaming and analysis |
| `maxCollectedRows` | Rows kept by `query()` and `preview()` |
| `maxScannedRows` | Rows read from providers before filtering |

Use `maxCollectedRows` for a smaller in-memory preview budget while
streaming larger exports. Both access modes use the smallest applicable
ceiling. Inspect `session.limits.effective` for the session defaults and
overrides. SQL `LIMIT 100` returns a page of at most 100 rows. `batchSize`
controls the size of individual batches.

## Check error types

Import `isSqlError` from `spark-sql` or `spark-sql/errors`. `isSqlError(error,
'TABLE_NOT_FOUND')` narrows `error.sqlCode` to `'TABLE_NOT_FOUND'`. Pass
several values to match any of them, or just `error` to match the class.

## Development

Run `npm ci`, then `npm run build`. Use `npm run lint` for source checks
and `npm test` for the unit suite. The
[benchmark guide][benchmark-guide] shows how to compare SQL workloads with
Apache Spark.

[benchmark-guide]:
https://github.com/Lakehouse-Typescript/spark-sql/blob/main/docs/benchmarks.md

The [shared engine](https://github.com/Lakehouse-Typescript/spark-typescript/tree/main/src/sql-core)
parses queries, plans joins and aggregates, and runs table scans. Installing
`spark-sql` brings in the engine automatically.

- `src/session/` selects Spark SQL behavior and runs Substrait plans.
- `src/spark-connect.ts` and `src/spark-thrift.ts` provide remote clients.
- `src/iceberg.ts` exports the Iceberg table and catalog adapters.
- `test/` contains unit, package, workflow, and interoperability checks.

### Keep streamed column names distinct

Choose a unique alias for each projection. The fixtures verify exact integers
and nulls across collected and streamed results, including aliases that
coincide with built-in JavaScript property names.

```sh
node --experimental-strip-types --test test/unit/session/named-rows.test.ts
```
