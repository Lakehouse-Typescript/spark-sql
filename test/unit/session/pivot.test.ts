import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlSession } from '../../../src/index.ts';

test('pivots grouped aggregates with aliases and null keys', async () => {
  const result = await new SqlSession().query(`
    SELECT * FROM VALUES ('a', 1, 5), ('a', 2, 7), ('b', 1, 9),
      ('c', CAST(NULL AS INT), CAST(NULL AS INT)) AS t(id, kind, v)
    PIVOT (SUM(v) AS total, COUNT(*) AS n
      FOR kind IN (1 AS one, 2 AS two, NULL AS missing))
    ORDER BY id
  `);
  assert.deepEqual(
    result.columns.map(({ name }) => name),
    [
      'id',
      'one_total',
      'one_n',
      'two_total',
      'two_n',
      'missing_total',
      'missing_n',
    ],
  );
  assert.deepEqual(result.rows, [
    ['a', 5n, 1n, 7n, 1n, null, null],
    ['b', 9n, 1n, null, null, null, null],
    ['c', null, null, null, null, null, 1n],
  ]);
});

test('supports multiple pivot keys and filters pivot output', async () => {
  const result = await new SqlSession().query(`
    SELECT * FROM VALUES ('a', 'x', 1, 5), ('a', 'y', 2, 7), ('b', 'x', 1, 9)
      AS t(id, category, kind, v)
    PIVOT (SUM(v) FOR (category, kind) IN (('x', 1) AS x1, ('y', 2) AS y2))
    WHERE id = 'a' ORDER BY id
  `);
  assert.deepEqual(
    result.columns.map(({ name }) => name),
    ['id', 'x1', 'y2'],
  );
  assert.deepEqual(result.rows, [['a', 5n, 7n]]);
});

test('preserves default names, expressions and empty collection aggregates', async () => {
  const session = new SqlSession();
  const result = await session.query(`
    SELECT * FROM VALUES ('a', 1, 5), ('b', 1, 9) AS t(id, kind, v)
    PIVOT (SUM(v), COUNT(*) FOR kind IN (1, 2)) ORDER BY id
  `);
  assert.deepEqual(
    result.columns.map(({ name }) => name),
    ['id', '1_sum(v)', '1_count(1)', '2_sum(v)', '2_count(1)'],
  );
  assert.deepEqual(result.rows, [
    ['a', 5n, 1n, null, null],
    ['b', 9n, 1n, null, null],
  ]);
  const collections = await session.query(`
    SELECT * FROM VALUES ('a', 1, 5), ('b', 1, 9) AS t(id, kind, v)
    PIVOT (COLLECT_LIST(v) FOR kind IN (1, 2)) ORDER BY id
  `);
  assert.deepEqual(collections.rows, [
    ['a', { kind: 'list', elements: [5] }, { kind: 'list', elements: [] }],
    ['b', { kind: 'list', elements: [9] }, { kind: 'list', elements: [] }],
  ]);
  const expression = await session.query(`
    SELECT * FROM VALUES ('a', 1, 5), ('b', 1, 9) AS t(id, kind, v)
    PIVOT (SUM(v) + 1 AS total FOR kind IN (1 AS one, 2 AS two)) ORDER BY id
  `);
  assert.deepEqual(expression.rows, [
    ['a', 6n, null],
    ['b', 10n, null],
  ]);
});

test('validates pivot expressions and supports derived pivot sources', async () => {
  const session = new SqlSession();
  const result = await session.query(`
    SELECT q.id, q.one FROM (
      SELECT * FROM VALUES ('a', 1, 5), ('b', 1, 9) AS t(id, kind, v)
      PIVOT (SUM(v) FOR kind IN (1 AS one))
    ) q ORDER BY q.id
  `);
  assert.deepEqual(result.rows, [
    ['a', 5n],
    ['b', 9n],
  ]);
  await assert.rejects(
    session.query(`
    SELECT * FROM VALUES (1, 2) AS t(kind, v)
    PIVOT (SUM(v) FOR kind IN (v AS bad))
  `),
  );
});
