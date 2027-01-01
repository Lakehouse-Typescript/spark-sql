# Spark Connect

[Project overview](../README.md) · [Quick start](../README.md#embedded-sql) · [Features](../FEATURES.md) · [Guide](usage.md)

```sh
npm install spark-sql ts-spark-connector arrow-typescript
```

Use the `spark-sql/connect` entry point to create a remote Spark session through
Spark Connect. The client communicates with a running Spark Connect server.

Start the server from an Apache Spark installation. The SQL example expects an
`events` table that the Spark session can access:

```sh
./sbin/start-connect-server.sh
```

Connect from Node.js and run SQL:

```ts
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

The Connect entry point also exposes the Spark client’s DataFrame API. SQL
queries return DataFrames, so actions such as `collect()` execute the query and
return its rows.

For timestamp values with microsecond or nanosecond precision, stream the Arrow
batches through `readSparkRows`.

```ts
import { readSparkRows } from 'spark-sql/connect';

const frame = spark.sql('SELECT occurred_at FROM events');
for await (const row of readSparkRows(frame.toArrowBatches())) {
  console.log(row);
}
```

The helper returns timestamp strings in UTC with the precision of the Arrow
column, including timestamps nested in arrays, structs, and maps. Other values
follow the connector's row representations.

The entry point re-exports `ts-spark-connector`. See the
[connector documentation](https://www.npmjs.com/package/ts-spark-connector)
for its verified Spark server versions, authentication, and TLS options.

Spark Connect uses the server’s Spark SQL implementation. Use the embedded
[`SqlSession`](./api.md) when you want to run a local SQL query in the same
application.
