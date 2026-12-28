# Spark SQL — Embedded queries and Spark Connect for TypeScript

Run Spark SQL on in-memory data and Apache Iceberg tables in Node.js. Query
remote Apache Spark clusters through Spark Connect or Spark Thrift Server.

Node.js 22.15+ · [`spark-sql` on npm][npm-package] ·
[Quick start](#embedded-sql) · [Features][features] ·
[Sessions and query examples](docs/usage.md) · [Ecosystem][ecosystem] ·
[Apache 2.0](LICENSE)

[![npm version][npm-version]][npm-package]
[![weekly downloads][npm-weekly]][npm-package]
[![license][npm-license]][license]
[![TypeScript types][npm-types]][npm-package]

[npm-version]: https://img.shields.io/npm/v/spark-sql
[npm-weekly]: https://img.shields.io/npm/dw/spark-sql
[npm-license]: https://img.shields.io/npm/l/spark-sql
[npm-types]: https://img.shields.io/npm/types/spark-sql
[npm-package]: https://www.npmjs.com/package/spark-sql
[license]: ./LICENSE

## Embedded SQL

```sh
npm install spark-sql
```

Save this as `example.mjs` and run `node example.mjs`. The query groups events
with IDs of at least 2 by category.

```js
import { SqlSession, memorySource } from 'spark-sql';

const session = new SqlSession().register(
  'events',
  memorySource(
    [
      { name: 'id', type: 'integer' },
      { name: 'category', type: 'string' },
    ],
    [
      [1, 'view'],
      [2, 'purchase'],
      [3, 'view'],
    ],
  ),
);

const result = await session.query(`
  SELECT category, count(*) AS total
  FROM events
  WHERE id >= $1
  GROUP BY category
  ORDER BY category
`, { parameters: [2] });

console.log(result.rows);
```

Counts are exact `bigint` values.

```text
[ [ 'purchase', 1n ], [ 'view', 1n ] ]
```

Change `parameters: [2]` to `parameters: [3]` to count just the last view. The
SQL stays the same because the session binds `$1` at execution time.

## Connect an Iceberg table

To count rows in an existing local Iceberg table, install the adapter
dependency. Save the example as `orders.mjs` and run
`node orders.mjs /warehouse/orders` with your table path.

```sh
npm install iceberg-typescript spark-sql
```

```js
import { LocalTable } from 'iceberg-typescript/table';
import { icebergSource } from 'spark-sql/iceberg';
import { SqlSession } from 'spark-sql';

const table = await LocalTable.open(
  process.argv[2] ?? '/warehouse/orders',
);
const session = new SqlSession().register('orders', icebergSource(table));
console.log((await session.query('SELECT COUNT(*) FROM orders')).rows);
```

[Iceberg workflows](docs/iceberg-workflows.md) ·
[Spark Connect](docs/spark-connect.md) · [Thrift Server](docs/spark-thrift.md) ·
[Substrait](docs/substrait.md) · [SQL compatibility](docs/compatibility.md)

[features]:
https://github.com/Lakehouse-Typescript/spark-sql/blob/main/FEATURES.md

[ecosystem]: https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs
