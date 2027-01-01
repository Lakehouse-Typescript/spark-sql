# Spark SQL features

[Project overview](README.md) · [Quick start](README.md#embedded-sql) · [Guide](docs/usage.md)

## Query local data

- Register in-memory tables with `SqlSession` and run SQL against them.
- Execute a Substrait plan against the same tables with `querySubstrait`.

## Connect to other engines and tables

- Send queries to Apache Spark through Spark Connect or Spark Thrift Server.
- Decode Arrow IPC batches returned by Spark Connect with `arrow-typescript`.
- Add the optional Iceberg adapter to read an Iceberg table from a session.

## Control result delivery

- Collect rows with `query`, stream rows or consume column batches.
- Set `maxResultRows` or stop iteration early and reuse the session.

[Embedded SQL](README.md#embedded-sql) ·
[Substrait plans](docs/usage.md#substrait-plans) ·
[Connect to Apache Spark](docs/usage.md#connect-to-apache-spark) ·
[Spark Thrift Server](docs/usage.md#connect-through-spark-thrift-server) ·
[Connect an Iceberg table](README.md#connect-an-iceberg-table) ·
[Choose a row budget](docs/usage.md#choose-a-row-budget)
