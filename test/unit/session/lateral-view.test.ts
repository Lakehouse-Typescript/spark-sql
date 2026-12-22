import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memorySource, SqlSession } from '../../../src/index.ts';
import type { SqlList, SqlMap } from '../../../src/values/values.ts';

function session(): SqlSession {
  const list = (elements: SqlList['elements']): SqlList => ({
    kind: 'list',
    elements,
  });
  const map: SqlMap = {
    kind: 'map',
    entries: [
      ['a', 10],
      ['b', 20],
    ],
  };
  return new SqlSession().register(
    'inputs',
    memorySource(
      [
        { name: 'id', type: 'integer' },
        {
          name: 'items',
          type: 'list',
          icebergFieldType: { type: 'list', element: 'int' },
        },
        {
          name: 'attributes',
          type: 'map',
          icebergFieldType: { type: 'map', key: 'string', value: 'int' },
        },
      ],
      [
        [1, list([3, 4]), map],
        [2, list([]), null],
        [3, null, null],
      ],
    ),
  );
}

test('expands lateral views in order with aliases and correlated expressions', async () => {
  const result = await session().query(`
    SELECT id, x, y FROM inputs
    LATERAL VIEW EXPLODE(items) a AS x
    LATERAL VIEW EXPLODE(ARRAY(x, x + 1)) b AS y
    ORDER BY id, x, y
  `);
  assert.deepEqual(result.rows, [
    [1, 3, 3],
    [1, 3, 4],
    [1, 4, 4],
    [1, 4, 5],
  ]);
});

test('supports outer views, map positions and default generator columns', async () => {
  const outer = await session().query(
    'SELECT id, x FROM inputs LATERAL VIEW OUTER EXPLODE(items) AS x ' +
      'ORDER BY id, x',
  );
  assert.deepEqual(outer.rows, [
    [1, 3],
    [1, 4],
    [2, null],
    [3, null],
  ]);
  const positioned = await session().query(
    'SELECT p.pos, p.key, p.value FROM inputs ' +
      'LATERAL VIEW POSEXPLODE(attributes) p ORDER BY p.pos',
  );
  assert.deepEqual(positioned.rows, [
    [0, 'a', 10],
    [1, 'b', 20],
  ]);
  const suffix = await session().query(
    'SELECT id, col FROM inputs LATERAL VIEW EXPLODE_OUTER(items) ' +
      'ORDER BY id, col',
  );
  assert.deepEqual(suffix.rows, outer.rows);
});

test('inlines struct arrays and preserves null elements', async () => {
  const result = await session().query(`
    SELECT x, y FROM inputs
    LATERAL VIEW INLINE(ARRAY(
      NAMED_STRUCT('x', 1, 'y', 'a'), NAMED_STRUCT('x', 2, 'y', 'b'), NULL
    )) AS x, y
    WHERE id = 1 ORDER BY x
  `);
  assert.deepEqual(result.rows, [
    [null, null],
    [1, 'a'],
    [2, 'b'],
  ]);
  await assert.rejects(
    session().query('SELECT * FROM inputs LATERAL VIEW INLINE(items) AS x'),
    {
      sqlCode: 'INVALID_ARGUMENT',
    },
  );
});

test('supports positioned and outer generators in the SELECT list', async () => {
  const positioned = await session().query(
    'SELECT id, POSEXPLODE(items) AS (pos, item) FROM inputs ORDER BY id, pos',
  );
  assert.deepEqual(positioned.rows, [
    [1, 0, 3],
    [1, 1, 4],
  ]);
  const outer = await session().query(
    'SELECT id, EXPLODE_OUTER(items) AS item FROM inputs ORDER BY id, item',
  );
  assert.deepEqual(outer.rows, [
    [1, 3],
    [1, 4],
    [2, null],
    [3, null],
  ]);
  const inline = await session().query(`
    SELECT INLINE(ARRAY(NAMED_STRUCT('a', 1, 'b', 'x'), NULL)) AS (a, b)
    ORDER BY a
  `);
  assert.deepEqual(inline.rows, [
    [null, null],
    [1, 'x'],
  ]);
});
