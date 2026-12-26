# Spark SQL features

[Quick start](README.md#embedded-sql) · [spark-sql](README.md)

## Query local data

- Register in-memory tables with `SqlSession` and run SQL against them.
- Execute a Substrait plan against the same tables with `querySubstrait`.

## Connect to other engines and tables

- Send queries to Apache Spark through Spark Connect or Spark Thrift Server.
- Decode Arrow IPC batches returned by Spark Connect with `arrow-typescript`.
- Add the optional Iceberg adapter to read an Iceberg table from a session.

## Control result delivery

- Collect rows with `query`, stream individual rows or consume batches as they arrive.
- Set `maxResultRows` to bound the result or stop iteration early and reuse the session.

[Embedded SQL](README.md#embedded-sql) · [Substrait plans](README.md#substrait-plans) · [Connect to Apache Spark](README.md#connect-to-apache-spark) · [Connect through Spark Thrift Server](README.md#connect-through-spark-thrift-server) · [Connect an Iceberg table](README.md#connect-an-iceberg-table) · [Choose a row budget](README.md#choose-a-row-budget)
