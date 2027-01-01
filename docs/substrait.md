# Substrait plans

[Project overview](../README.md) · [Quick start](../README.md#embedded-sql) · [Features](../FEATURES.md) · [Guide](usage.md)

`SqlSession.querySubstrait(plan, options)` runs a supported Substrait logical
plan through the same query engine as `SqlSession.query`. Register each table
referenced by a read relation before running the plan.

The method accepts a structural plan object or a decoded Substrait `Plan`.
For protobuf input, decode the bytes with a Substrait protobuf library before
calling `querySubstrait`. The exported `SubstraitPlanLike` type describes the
top-level plan shape accepted by the method.

## Relations

The current logical relation subset includes:

- Named table reads, filters, and projects. A `ProjectRel` keeps its input
  fields and appends its expressions in order.
- Inner, left, right, full outer, left semi, left anti, and cross joins.
- Global and grouped aggregates with one grouping set and the initial-to-result
  phase.
- Sort and fetch relations.
- SQL set operations: `UNION`, `UNION ALL`, `EXCEPT`, `EXCEPT ALL`,
  `INTERSECT`, and `INTERSECT ALL`.

The plan has one root relation. Each root name corresponds to one output field.
Left semi and anti joins expose only their left input fields.

## Functions

Function declarations must use the standard Substrait extension URN for the
function. The supported scalar functions are grouped by extension URN:

- `functions_comparison`: `equal`, `not_equal`, `gt`, `gte`, `lt`,
  `lte`, `is_null`, `is_not_null`, and `coalesce`.
- `functions_arithmetic`: `add`, `subtract`, `multiply`, `divide`,
  `modulus`, and `abs`.
- `functions_boolean`: `and`, `or`, and `not`.
- `functions_rounding` and `functions_rounding_decimal`: `ceil` and
  `floor`.
- `functions_string`: `lower` and `upper`.

`and` and `or` accept zero, one, or more arguments. Their zero-argument
results are `true` and `false`, respectively.

The supported aggregate functions are `count`, `sum`, `min`, `max`, and
`avg`. `count` uses `functions_aggregate_generic`; the other functions use
`functions_arithmetic`. Average signatures `i32`, `i64`, `fp32`, and
`fp64` preserve their declared result types. Integer averages truncate
fractional values toward zero, matching Substrait.

Integer division supports `i32_i32` and `i64_i64`; floating division supports
`fp32_fp32` and `fp64_fp64`. Modulus supports `i32_i32` and `i64_i64`.

Catch `SqlError` with code `UNSUPPORTED_FEATURE` to identify relations,
function extensions, signatures, or explicit function options outside the
adapter’s supported set.

## Example

This plan reads the registered `events` table and appends a copy of its `id`
column:

```js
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

The `options` argument accepts the same limits and cancellation settings as
`SqlSession.query`.
