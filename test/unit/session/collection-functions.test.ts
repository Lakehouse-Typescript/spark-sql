import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SqlList } from '../../../src/index.ts';
import { SqlSession } from '../../../src/index.ts';

const list = (...elements: (number | string | null)[]): SqlList => ({
  kind: 'list',
  elements,
});

test('evaluates array set operations, ordering, and nulls', async () => {
  const result = await new SqlSession().query(`
    SELECT array_distinct(array(1, null, 1, 2, null)),
      array_union(array(1, null, 2), array(2, 3, null)),
      array_intersect(array(1, null, 2), array(2, 3, null)),
      array_except(array(1, null, 2), array(2, 3)),
      array_compact(array(1, null, 2)),
      arrays_overlap(array(1, null), array(2)),
      arrays_overlap(array(1, null), array(1)),
      array_min(array(3, null, 1)), array_max(array(3, null, 1)),
      sort_array(array(3, null, 1)), sort_array(array(3, null, 1), false),
      array_sort(array(3, null, 1))
  `);
  assert.deepEqual(result.rows, [
    [
      list(1, null, 2),
      list(1, null, 2, 3),
      list(null, 2),
      list(1, null),
      list(1, 2),
      null,
      true,
      1,
      3,
      list(null, 1, 3),
      list(3, 1, null),
      list(1, 3, null),
    ],
  ]);
});

test('indexes, slices, flattens and builds arrays', async () => {
  const result = await new SqlSession().query(`
    SELECT element_at(array(1, 2, 3), -1), try_element_at(array(1, 2), 4),
      get(array(1, 2), -1), slice(array(1, 2, 3, 4), -2, 2),
      array_position(array(1, null, 2, 1), 1),
      flatten(array(array(1, 2), array(3))), array_append(array(1, null), 2),
      array_prepend(array(1, null), 0), array_repeat('x', 3),
      array_join(array(1, null, 3), ',', '?'), array_size(array(1, 2))
  `);
  assert.deepEqual(result.rows, [
    [
      3,
      null,
      null,
      list(3, 4),
      1n,
      list(1, 2, 3),
      list(1, null, 2),
      list(0, 1, null),
      list('x', 'x', 'x'),
      '1,?,3',
      2,
    ],
  ]);
  await assert.rejects(
    new SqlSession().query('SELECT element_at(array(1), 0)'),
  );
  await assert.rejects(
    new SqlSession().query('SELECT element_at(array(1), 2)'),
  );
});

test('converts maps and preserves null values and nested field types', async () => {
  const result = await new SqlSession().query(`
    SELECT map_keys(map('a', 1, 'b', 2)), map_values(map('a', 1, 'b', 2)),
      map_entries(map('a', 1)),
      map_from_arrays(array('a', 'b'), array(1, null)),
      map_from_entries(array(named_struct('key', 'a', 'value', 1))),
      map_concat(map('a', 1), map('b', 2)), map_contains_key(map('a', 1), 'a'),
      element_at(map('a', 1), 'z')
  `);
  assert.deepEqual(result.rows, [
    [
      list('a', 'b'),
      list(1, 2),
      {
        kind: 'list',
        elements: [{ kind: 'struct', fields: { key: 'a', value: 1 } }],
      },
      {
        kind: 'map',
        entries: [
          ['a', 1],
          ['b', null],
        ],
      },
      { kind: 'map', entries: [['a', 1]] },
      {
        kind: 'map',
        entries: [
          ['a', 1],
          ['b', 2],
        ],
      },
      true,
      null,
    ],
  ]);
  const lateral = await new SqlSession().query(`
    SELECT k, v FROM (
      SELECT map_from_arrays(array('a', 'b'), array(1, 2)) AS m
    ) t
    LATERAL VIEW EXPLODE(m) e AS k, v ORDER BY k
  `);
  assert.deepEqual(lateral.rows, [
    ['a', 1],
    ['b', 2],
  ]);
  await assert.rejects(
    new SqlSession().query("SELECT map_concat(map('a', 1), map('a', 2))"),
  );
});

test('inserts with Spark padding and zips named arrays', async () => {
  const result = await new SqlSession().query(`
    SELECT array_insert(array(1, 2), 4, 3), array_insert(array(1, 2), -4, 3),
      array_insert(array(1, 2), -1, 3)
  `);
  assert.deepEqual(result.rows, [
    [list(1, 2, null, 3), list(3, null, 1, 2), list(1, 2, 3)],
  ]);
  const zipped = await new SqlSession().query(`
    SELECT arrays_zip(a, b) FROM (SELECT array(1, 2) AS a, array('x') AS b) t
  `);
  assert.deepEqual(zipped.rows, [
    [
      {
        kind: 'list',
        elements: [
          { kind: 'struct', fields: { a: 1, b: 'x' } },
          { kind: 'struct', fields: { a: 2, b: null } },
        ],
      },
    ],
  ]);
  await assert.rejects(
    new SqlSession().query('SELECT array_insert(array(1), 0, 2)'),
  );
});
