# Changelog

## 0.2.1 — 2026-12-24

- Push eligible filters below two-input inner joins while preserving outer-join results.

## 0.2.0

- Add `SqlSession.querySubstrait` for supported Substrait logical plans.
- Preserve Substrait project fields and integer aggregation and division
  semantics.

## 0.1.0

- Introduce embedded Spark-compatible SQL for TypeScript and JavaScript.
- Add Spark Connect and Spark Thrift Server client entry points.
- Provide an optional Iceberg table and catalog adapter.
