# Spark SQL - Run SQL in Node.js or query Apache Spark with Spark Connect

Run SQL over JavaScript data and Apache Iceberg tables inside Node.js.
For queries on an Apache Spark cluster, use Spark Connect or Spark Thrift
Server.

Node.js 22.15+ · [`spark-sql` on npm][npm-package] ·
[Quick start](#embedded-sql) · [Install from source](#install-from-source) ·
[Check a refreshed table](#check-a-refreshed-table) · [Features][features] ·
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

Save this as `example.mjs` and run `node example.mjs`. The query counts
events by category. The value you pass for `$1` sets the lowest event ID
to include.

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

With `$1` set to `2`, the purchase and the last view qualify. The `n`
suffix marks each count as a JavaScript `bigint`.

```text
[ [ 'purchase', 1n ], [ 'view', 1n ] ]
```

Change `parameters: [2]` to `parameters: [3]` and run the same SQL.
The result now includes one view, the event with ID `3`.

## Run the example locally

From the repository root, run `npm run demo` after installing dependencies to try the [local example](examples/quickstart.mjs). The query counts one purchase and one view.

## Install from source

From the repository root, install the local build in a temporary app.
Use `preview()` to display the first two IDs and check for more rows.

```sh
npm install
app=$(mktemp -d)
npm pack --silent --pack-destination "$app"
npm --prefix "$app" install "$app"/*.tgz
(cd "$app" && node --input-type=module -e '
  import { SqlSession } from "spark-sql";
  const session = new SqlSession();
  const sql = "SELECT id FROM range(1, 4) ORDER BY id";
  const page = await session.preview(sql, { limit: 2 });
  console.log(page.rows, page.truncated);
')
```

The app prints `[ [ 1n ], [ 2n ] ] true`. The range also includes `3n`,
so `truncated` tells you there is another row.

## Connect an Iceberg table

To count rows in a local Iceberg table, install both packages.

```sh
npm install iceberg-typescript spark-sql
```

Save this as `orders.mjs` and run `node orders.mjs /warehouse/orders`,
replacing `/warehouse/orders` with your table directory.

```js
import { LocalTable } from 'iceberg-typescript/table';
import { icebergSource } from 'spark-sql/iceberg';
import { SqlSession } from 'spark-sql';

const table = await LocalTable.open(
  process.argv[2] ?? '/warehouse/orders',
);
const session = new SqlSession().register('orders', icebergSource(table));
console.log(await session.scalar('SELECT COUNT(*) FROM orders'));
```

[Iceberg workflows](docs/iceberg-workflows.md) ·
[Spark Connect](docs/spark-connect.md) · [Thrift Server](docs/spark-thrift.md) ·
[Substrait](docs/substrait.md) · [SQL compatibility](docs/compatibility.md)

## Check a refreshed table

After a writer commits,
[refresh the table](docs/iceberg-workflows.md#refresh-a-registered-table) and
run the same query again. Keep the parameter fixed to see which rows became
visible.

[features]:
https://github.com/Lakehouse-Typescript/spark-sql/blob/main/FEATURES.md

[ecosystem]: https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs
