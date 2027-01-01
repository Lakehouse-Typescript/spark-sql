# Spark Thrift Server

[Project overview](../README.md) · [Quick start](../README.md#embedded-sql) · [Features](../FEATURES.md) · [Guide](usage.md)

```sh
npm install spark-sql hive-driver
```

Use the `spark-sql/thrift` entry point to run SQL through Spark Thrift Server.
The client loads the optional `hive-driver` package when
`connectSparkThrift` opens a HiveServer2 session.

Start the server from an Apache Spark installation. The SQL example expects an
`events` table that Spark SQL can access:

```sh
./sbin/start-thriftserver.sh
```

Connect over the default binary transport and query a table:

```ts
import { connectSparkThrift } from 'spark-sql/thrift';

const connection = await connectSparkThrift({
  host: 'localhost',
  port: 10000,
});

try {
  const result = await connection.query('SELECT * FROM events');
  console.log(result.schema);
  console.log(result.batches);
} finally {
  await connection.close();
}
```

The default authentication uses PLAIN SASL with anonymous credentials, which
connects to a Spark Thrift Server in non-secure mode. To provide credentials,
set `authentication.type` to `plain`. For a server configured with `NOSASL`,
set `authentication` to `{ type: 'nosasl' }`; this mode uses TCP transport.

For HTTP transport, provide the server path and transport settings:

```ts
const connection = await connectSparkThrift({
  host: 'localhost',
  port: 10001,
  transport: 'http',
  path: '/cliservice',
  authentication: {
    type: 'plain',
    username: process.env.SPARK_USER!,
    password: process.env.SPARK_PASSWORD!,
  },
});
```

`query()` returns the HiveServer2 schema and result batches. The schema gives
the column types and order, while batches keep the driver’s columnar values,
including exact 64-bit integers and decimal strings. `execute()` returns a Hive
operation for statements where you want to manage execution and result fetching
through the exposed `session` and `utils` objects. Close each manually managed
operation after fetching its results.

See the [Apache Spark SQL documentation][spark-thrift-docs] for server setup
and SQL behavior.

[spark-thrift-docs]:
  https://spark.apache.org/docs/latest/sql-distributed-sql-engine.html
