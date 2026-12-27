import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  decimal,
  memorySource,
  SqlSession,
} from '../../../src/index.ts';
import type { SubstraitPlanLike } from '../../../src/index.ts';
import {
  renderExpression,
} from '../../../src/substrait/expression-renderer.ts';
import { substraitPlanToSql } from '../../../src/substrait/plan-to-sql.ts';

function readPlan(name: string): SubstraitPlanLike {
  const path = new URL('../../data/substrait/' + name, import.meta.url);
  const plan: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert(plan && typeof plan === 'object' && 'relations' in plan);
  assert(Array.isArray(plan.relations));
  const relations: readonly unknown[] = plan.relations;
  return { ...plan, relations };
}

test('executes a DataFusion 56 plan with name-only functions and read projections', async () => {
  const plan = readPlan('datafusion-56-plan.json');
  const db = new SqlSession().register(
    'orders',
    memorySource(
      [
        { name: 'id', type: 'bigint' },
        { name: 'amount', type: 'double' },
      ],
      [
        [1n, 10],
        [2n, 20],
        [3n, 30],
      ],
    ),
  );
  const result = await db.querySubstrait(plan);
  assert.deepEqual(
    result.columns.map(({ name }) => name),
    ['id', 'doubled'],
  );
  assert.deepEqual(result.rows, [
    [2n, 40],
    [3n, 60],
  ]);

  await assert.rejects(
    db.querySubstrait({
      ...plan,
      version: { major: 0, minor: 85, producer: 'other' },
    }),
    { sqlCode: 'INVALID_ARGUMENT' },
  );
});

test('executes DataFusion conditional and subquery expressions', async () => {
  const db = new SqlSession()
    .register(
      'orders',
      memorySource(
        [
          { name: 'id', type: 'bigint' },
          { name: 'amount', type: 'double' },
        ],
        [
          [1n, 10],
          [2n, 20],
          [3n, 30],
        ],
      ),
    )
    .register(
      'items',
      memorySource(
        [
          { name: 'id', type: 'bigint' },
          { name: 'qty', type: 'bigint' },
        ],
        [
          [1n, 1n],
          [2n, 4n],
          [2n, 7n],
        ],
      ),
    );
  const expected = {
    conditional: [
      [1n, 10n],
      [2n, 20n],
      [3n, 0n],
    ],
    correlated: [[2n]],
    in: [[2n]],
  };
  for (const [name, rows] of Object.entries(expected)) {
    const plan = readPlan('datafusion-56-' + name + '-plan.json');
    assert.deepEqual((await db.querySubstrait(plan)).rows, rows, name);
  }
});

test('rejects cyclic cross inputs', () => {
  const read = {
    kind: 'read',
    tableNames: ['orders'],
    schema: { fields: [{ name: 'id' }] },
  };
  const cross: { kind: string; left: unknown; right: unknown } = {
    kind: 'cross',
    left: read,
    right: read,
  };
  cross.left = cross;
  const plan: SubstraitPlanLike = {
    relations: [{
      kind: 'root',
      names: ['id'],
      input: { kind: 'filter', input: cross, condition: {} },
    }],
  };
  assert.throws(() => substraitPlanToSql(plan), {
    sqlCode: 'INVALID_ARGUMENT',
  });
});

test('joins cross inputs using their filter predicates', async () => {
  const read = (name: string, fields: string[]) => ({
    kind: 'read',
    tableNames: [name],
    schema: { fields: fields.map((field) => ({ name: field })) },
  });
  const call = (functionReference: number, ...args: unknown[]) => ({
    kind: 'scalar-function',
    functionReference,
    arguments: args,
  });
  const plan: SubstraitPlanLike = {
    extensionUrns: [
      ...extensionUrns,
      {
        extensionUrnAnchor: 3,
        urn: 'extension:io.substrait:functions_boolean',
      },
    ],
    extensions: [
      extensionFunction(10, 1, 'equal:i32_i32'),
      extensionFunction(11, 3, 'and:bool_bool'),
    ],
    relations: [
      {
        kind: 'root',
        names: ['a', 'c', 'b', 'a_id'],
        input: {
          kind: 'filter',
          input: {
            kind: 'cross',
            left: {
              kind: 'cross',
              left: read('a', ['id']),
              right: read('c', ['b_id']),
            },
            right: read('b', ['id', 'a_id']),
          },
          condition: call(
            11,
            call(10, field(0), field(3)),
            call(10, field(1), field(2)),
          ),
        },
      },
    ],
  };
  const sql = substraitPlanToSql(plan);
  assert.equal((sql.match(/CROSS JOIN/g) ?? []).length, 2);
  const db = new SqlSession()
    .register('a', memorySource([{ name: 'id', type: 'integer' }], [[1], [2]]))
    .register(
      'b',
      memorySource(
        [
          { name: 'id', type: 'integer' },
          { name: 'a_id', type: 'integer' },
        ],
        [
          [10, 1],
          [20, 2],
        ],
      ),
    )
    .register(
      'c',
      memorySource([{ name: 'b_id', type: 'integer' }], [[10], [20]]),
    );
  const rows = (await db.querySubstrait(plan)).rows;
  assert.deepEqual(
    [...rows].sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [1, 10, 10, 1],
      [2, 20, 20, 2],
    ],
  );
});

const extensionUrns = [
  { extensionUrnAnchor: 1, urn: 'extension:io.substrait:functions_comparison' },
  {
    extensionUrnAnchor: 2,
    urn: 'extension:io.substrait:functions_arithmetic',
  },
];

function extensionFunction(
  functionAnchor: number,
  extensionUrnReference: number,
  name: string,
) {
  return {
    mappingType: {
      case: 'extensionFunction',
      value: { functionAnchor, extensionUrnReference, name },
    },
  };
}

function field(index: number): { kind: 'field'; index: number } {
  return { kind: 'field', index };
}

function protoField(index: number) {
  return {
    rexType: {
      case: 'selection',
      value: {
        rootType: { case: 'rootReference', value: {} },
        referenceType: {
          case: 'directReference',
          value: {
            referenceType: {
              case: 'structField',
              value: { field: index },
            },
          },
        },
      },
    },
  };
}

function paidRevenuePlan(status: string): SubstraitPlanLike {
  const orders = {
    kind: 'read',
    tableNames: ['orders'],
    schema: {
      fields: [
        { name: 'customer_id' },
        { name: 'order_id' },
        { name: 'status' },
        { name: 'amount_cents' },
      ],
    },
  };
  const customers = {
    kind: 'read',
    tableNames: ['customers'],
    schema: { fields: [{ name: 'customer_id' }, { name: 'tier' }] },
  };
  const joined = {
    kind: 'join',
    left: orders,
    right: customers,
    joinType: 'inner',
    condition: {
      kind: 'scalar-function',
      functionReference: 10,
      arguments: [field(0), field(4)],
    },
  };
  const paid = {
    kind: 'filter',
    input: joined,
    condition: {
      kind: 'scalar-function',
      functionReference: 11,
      arguments: [
        field(2),
        { kind: 'literal', literalType: 'string', value: status },
      ],
    },
  };
  const projected = {
    kind: 'project',
    input: paid,
    expressions: [field(5), field(3)],
  };
  const aggregate = {
    kind: 'aggregate',
    input: projected,
    groupings: [[0]],
    groupingExpressions: [field(6)],
    measures: [{
      function: {
        functionReference: 20,
        arguments: [{ argType: { case: 'value', value: protoField(7) } }],
        options: [],
        sorts: [],
        invocation: 1,
        phase: 3,
      },
    }],
  };
  const plan = {
    version: { major: 0, minor: 109, patch: 1 },
    extensionUrns,
    extensions: [
      extensionFunction(10, 1, 'equal:i32_i32'),
      extensionFunction(11, 1, 'equal:string_string'),
      extensionFunction(20, 2, 'sum:i32'),
    ],
    relations: [{
      kind: 'root',
      input: {
        kind: 'fetch',
        input: {
          kind: 'sort',
          input: aggregate,
          sorts: [{ expression: field(1), direction: 'descending-null-last' }],
        },
        count: { kind: 'literal', literalType: 'i32', value: 2 },
      },
      names: ['tier', 'paid_cents'],
    }],
  };
  return plan;
}

function session(): SqlSession {
  return new SqlSession()
    .register('orders', memorySource([
      { name: 'customer_id', type: 'integer' },
      { name: 'order_id', type: 'integer' },
      { name: 'status', type: 'string' },
      { name: 'amount_cents', type: 'integer' },
    ], [
      [1, 101, 'paid', 100],
      [1, 102, 'refunded', 999],
      [2, 201, 'paid', 75],
      [3, 301, 'paid', 250],
      [2, 202, 'pending', 700],
    ]))
    .register('customers', memorySource([
      { name: 'customer_id', type: 'integer' },
      { name: 'tier', type: 'string' },
    ], [[1, 'gold'], [2, 'silver'], [3, 'gold']]));
}

function projectionPlan(
  expressions: readonly unknown[],
  resultNames: readonly string[],
  declarations: readonly unknown[],
  urns: readonly unknown[] = extensionUrns,
): SubstraitPlanLike {
  const fields = [
    'customer_id', 'order_id', 'status', 'amount_cents',
  ];
  return {
    extensionUrns: urns,
    extensions: declarations,
    relations: [{
      kind: 'root',
      input: {
        kind: 'project',
        input: {
          kind: 'read',
          tableNames: ['orders'],
          schema: { fields: fields.map((name) => ({ name })) },
        },
        expressions,
      },
      names: [...fields, ...resultNames],
    }],
  };
}

function aggregateMeasure(
  functionReference: number,
  fieldIndex: number | undefined,
  invocation: number = 1,
) {
  const args = fieldIndex === undefined
    ? []
    : [{ argType: { case: 'value', value: protoField(fieldIndex) } }];
  return {
    function: {
      functionReference,
      arguments: args,
      options: [],
      sorts: [],
      invocation,
      phase: 3,
    },
  };
}

test(
  'executes a Substrait join, filter, aggregate, sort, and fetch plan',
  async () => {
    const result = await session().querySubstrait(paidRevenuePlan('paid'));
    assert.deepEqual(
      result.columns.map(({ name }) => name), ['tier', 'paid_cents'],
    );
    assert.deepEqual(result.rows, [['gold', 350n], ['silver', 75n]]);
  },
);

test(
  'Substrait projects preserve input fields and append expressions',
  async () => {
    const plan: SubstraitPlanLike = {
      relations: [{
        kind: 'root',
        input: {
          kind: 'project',
          input: {
            kind: 'read',
            tableNames: ['orders'],
            schema: { fields: [
              { name: 'customer_id' },
              { name: 'order_id' },
              { name: 'status' },
              { name: 'amount_cents' },
            ] },
          },
          expressions: [field(3)],
        },
        names: [
          'customer_id', 'order_id', 'status', 'amount_cents', 'copy_cents',
        ],
      }],
    };
    const result = await session().querySubstrait(plan);
    assert.equal(result.columns.length, 5);
    assert.deepEqual(result.rows[0], [1, 101, 'paid', 100, 100]);
  },
);

test(
  'Substrait function resolution checks the declared extension URN',
  async () => {
    const plan = projectionPlan(
      [{
        kind: 'scalar-function',
        functionReference: 30,
        arguments: [
          { kind: 'literal', literalType: 'i32', value: 1 },
          { kind: 'literal', literalType: 'i32', value: 1 },
        ],
      }],
      ['result'],
      [extensionFunction(30, 2, 'equal:i32_i32')],
    );
    await assert.rejects(
      session().querySubstrait(plan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
    const caseSensitivePlan = projectionPlan(
      [{
        kind: 'scalar-function',
        functionReference: 30,
        arguments: [
          { kind: 'literal', literalType: 'i32', value: 1 },
          { kind: 'literal', literalType: 'i32', value: 1 },
        ],
      }],
      ['result'],
      [extensionFunction(30, 1, 'Equal:i32_i32')],
    );
    await assert.rejects(
      session().querySubstrait(caseSensitivePlan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
  },
);

test(
  'Substrait scalar function options fail instead of changing semantics',
  async () => {
    const plan = projectionPlan(
      [{
        kind: 'scalar-function',
        functionReference: 30,
        arguments: [],
        options: [{ name: 'mode', values: ['ERROR'] }],
      }],
      ['result'],
      [extensionFunction(30, 1, 'equal:i32_i32')],
    );
    await assert.rejects(
      session().querySubstrait(plan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
    const wirePlan = projectionPlan(
      [{
        kind: 'proto',
        value: {
          rexType: {
            case: 'scalarFunction',
            value: {
              functionReference: 30,
              arguments: [],
              options: [{ name: 'mode', values: ['ERROR'] }],
            },
          },
        },
      }],
      ['result'],
      [extensionFunction(30, 1, 'equal:i32_i32')],
    );
    await assert.rejects(
      session().querySubstrait(wirePlan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
  },
);

test(
  'Substrait boolean and and or support zero, one, and many arguments',
  async () => {
    const urns = [
      ...extensionUrns,
      {
        extensionUrnAnchor: 3,
        urn: 'extension:io.substrait:functions_boolean',
      },
    ];
    const expressions = [
      { kind: 'scalar-function', functionReference: 30, arguments: [] },
      { kind: 'scalar-function', functionReference: 31, arguments: [] },
      {
        kind: 'scalar-function',
        functionReference: 30,
        arguments: [{ kind: 'literal', literalType: 'boolean', value: true }],
      },
      {
        kind: 'scalar-function',
        functionReference: 31,
        arguments: [{ kind: 'literal', literalType: 'boolean', value: false }],
      },
      {
        kind: 'scalar-function',
        functionReference: 30,
        arguments: [
          { kind: 'literal', literalType: 'boolean', value: true },
          { kind: 'literal', literalType: 'boolean', value: false },
          { kind: 'literal', literalType: 'boolean', value: true },
        ],
      },
      {
        kind: 'scalar-function',
        functionReference: 31,
        arguments: [
          { kind: 'literal', literalType: 'boolean', value: false },
          { kind: 'literal', literalType: 'boolean', value: true },
          { kind: 'literal', literalType: 'boolean', value: false },
        ],
      },
    ];
    const result = await session().querySubstrait(projectionPlan(
      expressions,
      [
        'empty_and', 'empty_or', 'single_and', 'single_or',
        'many_and', 'many_or',
      ],
      [
        extensionFunction(30, 3, 'and'),
        extensionFunction(31, 3, 'or'),
      ],
      urns,
    ));
    assert.deepEqual(result.rows[0]?.slice(4), [
      true, false, true, false, false, true,
    ]);
  },
);

test(
  'Substrait integer division truncates and preserves integer result types',
  async () => {
    const db = new SqlSession().register(
      'division_values',
      memorySource([
        { name: 'small_left', type: 'integer' },
        { name: 'small_right', type: 'integer' },
        { name: 'large_left', type: 'bigint' },
        { name: 'large_right', type: 'bigint' },
      ], [[-5, 2, -5n, 2n]]),
    );
    const plan: SubstraitPlanLike = {
      extensionUrns,
      extensions: [
        extensionFunction(30, 2, 'divide:i32_i32'),
        extensionFunction(31, 2, 'divide:i64_i64'),
        extensionFunction(32, 2, 'modulus:i32_i32'),
      ],
      relations: [{
        kind: 'root',
        input: {
          kind: 'project',
          input: {
            kind: 'read',
            tableNames: ['division_values'],
            schema: { fields: [
              { name: 'small_left' },
              { name: 'small_right' },
              { name: 'large_left' },
              { name: 'large_right' },
            ] },
          },
          expressions: [
            {
              kind: 'scalar-function',
              functionReference: 30,
              arguments: [field(0), field(1)],
            },
            {
              kind: 'scalar-function',
              functionReference: 31,
              arguments: [field(2), field(3)],
            },
            {
              kind: 'scalar-function',
              functionReference: 32,
              arguments: [field(0), field(1)],
            },
          ],
        },
        names: [
          'small_left', 'small_right', 'large_left', 'large_right',
          'i32_quotient', 'i64_quotient', 'i32_remainder',
        ],
      }],
    };
    const result = await db.querySubstrait(plan);
    assert.deepEqual(result.rows, [[-5, 2, -5n, 2n, -2, -2n, -1]]);
    assert.deepEqual(
      result.columns.slice(4).map(({ type }) => type),
      ['integer', 'bigint', 'integer'],
    );
  },
);

test(
  'Substrait division rejects integer widths the SQL engine cannot preserve',
  async () => {
    const plan = projectionPlan(
      [{
        kind: 'scalar-function',
        functionReference: 30,
        arguments: [
          { kind: 'literal', literalType: 'i16', value: 5 },
          { kind: 'literal', literalType: 'i16', value: 2 },
        ],
      }],
      ['quotient'],
      [extensionFunction(30, 2, 'divide:i16_i16')],
    );
    await assert.rejects(
      session().querySubstrait(plan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
  },
);

test(
  'Substrait average keeps its declared types and truncates integer results',
  async () => {
    const urns = [
      ...extensionUrns,
      {
        extensionUrnAnchor: 3,
        urn: 'extension:io.substrait:functions_aggregate_generic',
      },
    ];
    const db = new SqlSession().register(
      'average_values',
      memorySource([
        { name: 'int_value', type: 'integer' },
        { name: 'long_value', type: 'bigint' },
        { name: 'float_value', type: 'double' },
      ], [[1, 1n, 1], [1, 1n, 1], [5, 5n, 2]]),
    );
    const plan: SubstraitPlanLike = {
      extensionUrns: urns,
      extensions: [
        extensionFunction(30, 2, 'avg:i32'),
        extensionFunction(31, 2, 'avg:i32'),
        extensionFunction(32, 2, 'avg:i64'),
        extensionFunction(33, 2, 'avg:fp32'),
        extensionFunction(34, 3, 'count:i32'),
      ],
      relations: [{
        kind: 'root',
        input: {
          kind: 'aggregate',
          input: {
            kind: 'read',
            tableNames: ['average_values'],
            schema: { fields: [
              { name: 'int_value' },
              { name: 'long_value' },
              { name: 'float_value' },
            ] },
          },
          groupings: [],
          groupingExpressions: [],
          measures: [
            aggregateMeasure(30, 0),
            aggregateMeasure(31, 0, 2),
            aggregateMeasure(32, 1),
            aggregateMeasure(33, 2),
            aggregateMeasure(34, undefined),
          ],
        },
        names: [
          'avg_int', 'avg_distinct_int', 'avg_long', 'avg_float', 'count_all',
        ],
      }],
    };
    const result = await db.querySubstrait(plan);
    assert.deepEqual(
      result.rows,
      [[2, 3, 2n, Math.fround(4 / 3), 3n]],
    );
    assert.equal(result.columns[3]?.icebergType, 'float');
  },
);

test('DataFusion decimal averages truncate toward zero at the declared scale', async () => {
  const db = new SqlSession().register('amounts', memorySource([
    { name: 'positive', type: 'decimal' },
    { name: 'negative', type: 'decimal' },
  ], [
    [decimal('1.00'), decimal('-1.00')],
    [decimal('2.00'), decimal('-2.00')],
    [decimal('2.00'), decimal('-2.00')],
    [null, null],
  ]));
  const average = (column: number) => {
    const measure = aggregateMeasure(30, column);
    return { function: {
      ...measure.function,
      outputType: { kind: 'decimal', precision: 19, scale: 6 },
    } };
  };
  const plan = {
    version: { major: 0, minor: 85, patch: 0, producer: 'datafusion' },
    extensions: [extensionFunction(30, 0xffff_ffff, 'avg')],
    relations: [{ kind: 'root', names: ['positive', 'negative'], input: {
      kind: 'aggregate',
      input: { kind: 'read', tableNames: ['amounts'], schema: { fields: [
        { name: 'positive' }, { name: 'negative' },
      ] } },
      groupings: [],
      groupingExpressions: [],
      measures: [average(0), average(1)],
    } }],
  };
  const result = await db.querySubstrait(plan);
  assert.deepEqual(result.rows, [[decimal('1.666666'), decimal('-1.666666')]]);
  const ordinary = await db.query(
    'SELECT AVG(positive), AVG(negative) FROM amounts',
  );
  assert.deepEqual(ordinary.rows, [[
    decimal('1.666667'), decimal('-1.666667'),
  ]]);
});

test(
  'Substrait average rejects integer widths the SQL engine cannot represent',
  async () => {
    const urns = [
      ...extensionUrns,
      {
        extensionUrnAnchor: 3,
        urn: 'extension:io.substrait:functions_aggregate_generic',
      },
    ];
    const plan: SubstraitPlanLike = {
      extensionUrns: urns,
      extensions: [extensionFunction(30, 2, 'avg:i16')],
      relations: [{
        kind: 'root',
        input: {
          kind: 'aggregate',
          input: {
            kind: 'read',
            tableNames: ['orders'],
            schema: { fields: [{ name: 'amount_cents' }] },
          },
          groupings: [],
          groupingExpressions: [],
          measures: [aggregateMeasure(30, 0)],
        },
        names: ['average'],
      }],
    };
    await assert.rejects(
      session().querySubstrait(plan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
  },
);

test(
  'quotes Substrait string literals and preserves registered tables',
  async () => {
    const db = session();
    const result = await db.querySubstrait(
      paidRevenuePlan("paid' OR TRUE --"),
    );
    assert.deepEqual(result.rows, []);
    assert.deepEqual(
      (await db.query('SELECT COUNT(*) AS count FROM orders')).rows,
      [[5n]],
    );
  },
);

function leftSemiPlan(postJoinFilter?: unknown): SubstraitPlanLike {
  return {
      extensionUrns,
      extensions: [
        extensionFunction(10, 1, 'equal:i32_i32'),
        extensionFunction(11, 1, 'equal:string_string'),
      ],
      relations: [{
        kind: 'root',
        input: {
          kind: 'join',
          left: {
            kind: 'read',
            tableNames: ['orders'],
            schema: { fields: [
              { name: 'customer_id' },
              { name: 'order_id' },
              { name: 'status' },
              { name: 'amount_cents' },
            ] },
          },
          right: {
            kind: 'read',
            tableNames: ['customers'],
            schema: { fields: [{ name: 'customer_id' }] },
          },
          joinType: 'left-semi',
          postJoinFilter,
          condition: {
            kind: 'scalar-function',
            functionReference: 10,
            arguments: [field(0), field(4)],
          },
        },
        names: ['customer_id', 'order_id', 'status', 'amount_cents'],
      }],
  };
}

test(
  'a Substrait left-semi join filters only its output fields',
  async () => {
    const plan = leftSemiPlan({
      kind: 'scalar-function',
      functionReference: 11,
      arguments: [
        field(2),
        { kind: 'literal', literalType: 'string', value: 'paid' },
      ],
    });
    const db = new SqlSession()
      .register('orders', memorySource([
        { name: 'customer_id', type: 'integer' },
        { name: 'order_id', type: 'integer' },
        { name: 'status', type: 'string' },
        { name: 'amount_cents', type: 'integer' },
      ], [[1, 10, 'paid', 100], [2, 20, 'pending', 200]]))
      .register('customers', memorySource(
        [{ name: 'customer_id', type: 'integer' }], [[1], [1]],
      ));
    const result = await db.querySubstrait(plan);
    assert.deepEqual(
      result.columns.map(({ name }) => name),
      ['customer_id', 'order_id', 'status', 'amount_cents'],
    );
    assert.deepEqual(result.rows, [[1, 10, 'paid', 100]]);
  },
);

test(
  'a Substrait left-semi post-join filter rejects right-side fields',
  async () => {
    const plan = leftSemiPlan({
      kind: 'scalar-function',
      functionReference: 10,
      arguments: [field(4), { kind: 'literal', literalType: 'i32', value: 1 }],
    });
    await assert.rejects(
      session().querySubstrait(plan),
      { sqlCode: 'INVALID_ARGUMENT' },
    );
  },
);

test(
  'Substrait multiset intersection follows distinct SQL semantics',
  async () => {
    const read = (table: string) => ({
      kind: 'read',
      tableNames: [table],
      schema: { fields: [{ name: 'value' }] },
    });
    const plan: SubstraitPlanLike = {
      relations: [{
        kind: 'root',
        input: {
          kind: 'set',
          operation: 'intersection-multiset',
          inputs: [read('primary_values'), read('secondary_values')],
        },
        names: ['value'],
      }],
    };
    const db = new SqlSession()
      .register('primary_values', memorySource(
        [{ name: 'value', type: 'integer' }], [[1], [1], [2], [2]],
      ))
      .register('secondary_values', memorySource(
        [{ name: 'value', type: 'integer' }], [[1], [1], [1], [2]],
      ));
    const rows = (await db.querySubstrait(plan)).rows;
    assert.deepEqual(rows.map(([value]) => value).sort(), [1, 2]);
  },
);

test(
  'Substrait fetch with an offset and no count returns the remaining rows',
  async () => {
    const plan: SubstraitPlanLike = {
      relations: [{
        kind: 'root',
        input: {
          kind: 'fetch',
          input: {
            kind: 'read',
            tableNames: ['orders'],
            schema: { fields: [
              { name: 'customer_id' },
              { name: 'order_id' },
              { name: 'status' },
              { name: 'amount_cents' },
            ] },
          },
          offset: { kind: 'literal', literalType: 'i32', value: 1 },
        },
        names: ['customer_id', 'order_id', 'status', 'amount_cents'],
      }],
    };
    const result = await session().querySubstrait(plan);
    assert.equal(result.rows.length, 4);
    assert.deepEqual(result.rows[0], [1, 102, 'refunded', 999]);
  },
);

test(
  'rejects Substrait set operations that need custom multiset semantics',
  async () => {
    const read = {
      kind: 'read',
      tableNames: ['values'],
      schema: { fields: [{ name: 'value' }] },
    };
    for (const operation of ['intersection-primary', 'minus-multiset']) {
      const plan: SubstraitPlanLike = {
        relations: [{
          kind: 'root',
          input: { kind: 'set', operation, inputs: [read, read] },
          names: ['value'],
        }],
      };
      await assert.rejects(
        new SqlSession().querySubstrait(plan),
        { sqlCode: 'UNSUPPORTED_FEATURE' },
      );
    }
  },
);

test(
  'reports unsupported Substrait relations with a SQL feature error',
  async () => {
    const plan: SubstraitPlanLike = {
      relations: [{
        kind: 'root',
        input: { kind: 'wire:extensionLeaf' },
        names: ['value'],
      }],
    };
    await assert.rejects(
      session().querySubstrait(plan),
      { sqlCode: 'UNSUPPORTED_FEATURE' },
    );
  },
);

test('renders signed 128-bit decimals from an offset byte view', () => {
  const storage = new Uint8Array(24).fill(0xcc);
  const bytes = storage.subarray(3, 19);
  const render = () => renderExpression({
    kind: 'literal',
    literalType: 'decimal',
    value: { value: bytes, precision: 20, scale: 2 },
  }, () => assert.fail('Unexpected field'), new Map(), 'literal');

  bytes.fill(0);
  bytes[0] = 1;
  bytes[8] = 1;
  assert.equal(render(), "CAST('184467440737095516.17' AS DECIMAL(20, 2))");
  bytes[0] = 0;
  bytes.fill(0xff, 8);
  assert.equal(render(), "CAST('-184467440737095516.16' AS DECIMAL(20, 2))");
});
