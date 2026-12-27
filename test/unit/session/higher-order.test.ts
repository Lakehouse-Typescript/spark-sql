import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SqlList } from '../../../src/index.ts';
import { memorySource, SqlSession } from '../../../src/index.ts';

const list = (...elements: (number | null)[]): SqlList => ({
  kind: 'list',
  elements,
});

test('evaluates array lambdas with indexes and three-valued predicates', async () => {
  const result = await new SqlSession().query(`
    SELECT transform(array(1, 2, 3), (x, i) -> x + i),
      filter(array(1, null, 3), x -> x > 1),
      filter(array(4, 5, 6), (x, i) -> i = 1),
      exists(array(1, null), x -> x > 2),
      exists(array(1, null, 3), x -> x > 2),
      forall(array(1, null), x -> x > 0),
      forall(array(1, null, -1), x -> x > 0)
  `);
  assert.deepEqual(result.rows, [
    [list(1, 3, 5), list(3), list(5), null, true, null, false],
  ]);
});

test('binds nested lambdas, captured columns, shadowing and struct fields', async () => {
  const session = new SqlSession().register(
    'inputs',
    memorySource(
      [
        { name: 'id', type: 'integer' },
        {
          name: 'items',
          type: 'list',
          icebergFieldType: { type: 'list', element: 'int' },
        },
      ],
      [[10, list(1, 2)]],
    ),
  );
  const result = await session.query(`
    SELECT transform(items, x -> transform(array(3, 4), y -> x + y + id)),
      transform(items, x -> transform(array(3, 4), x -> x + id)),
      transform(array(named_struct('a', 7)), x -> x.a)
    FROM inputs
  `);
  assert.deepEqual(result.rows, [
    [
      { kind: 'list', elements: [list(14, 15), list(15, 16)] },
      { kind: 'list', elements: [list(13, 14), list(13, 14)] },
      list(7),
    ],
  ]);
});

test('evaluates folds, zipped arrays and map lambdas', async () => {
  const result = await new SqlSession().query(`
    SELECT aggregate(array(1, 2, 3), 0, (a, x) -> a + x, a -> a * 2),
      zip_with(array(1, 2), array(10),
        (x, y) -> coalesce(x, 0) + coalesce(y, 0)),
      map_filter(map(1, 0, 2, 2, 3, -1), (k, v) -> k > v),
      transform_values(map('a', 1), (k, v) -> v + 1),
      transform_keys(map('a', 1), (k, v) -> upper(k)),
      map_zip_with(map('a', 1), map('b', 2),
        (k, a, b) -> coalesce(a, 0) + coalesce(b, 0))
  `);
  assert.deepEqual(result.rows, [
    [
      12,
      list(11, 2),
      {
        kind: 'map',
        entries: [
          [1, 0],
          [3, -1],
        ],
      },
      { kind: 'map', entries: [['a', 2]] },
      { kind: 'map', entries: [['A', 1]] },
      {
        kind: 'map',
        entries: [
          ['a', 1],
          ['b', 2],
        ],
      },
    ],
  ]);
});

test('validates lambda signatures and preserves subquery existence', async () => {
  const session = new SqlSession();
  await assert.rejects(
    session.query('SELECT transform(array(1), (x, x) -> x)'),
  );
  await assert.rejects(session.query('SELECT filter(array(1), x -> x + 1)'));
  await assert.rejects(
    session.query('SELECT exists(array(1), (x, y) -> true)'),
  );
  await assert.rejects(
    session.query('SELECT transform_keys(map(1, 2, 3, 4), (k, v) -> 0)'),
  );
  const result = await session.query(
    'SELECT EXISTS (SELECT 1), EXISTS (SELECT 1 WHERE FALSE)',
  );
  assert.deepEqual(result.rows, [[true, false]]);
});

test('sorts with a comparator that handles null elements', async () => {
  const result = await new SqlSession().query(`
    SELECT array_sort(array(3, null, 1), (l, r) -> CASE
      WHEN l IS NULL AND r IS NULL THEN 0
      WHEN l IS NULL THEN -1 WHEN r IS NULL THEN 1 ELSE r - l END)
  `);
  assert.deepEqual(result.rows, [[list(null, 3, 1)]]);
  await assert.rejects(
    new SqlSession().query('SELECT array_sort(array(1, 2), (l, r) -> NULL)'),
  );
});
