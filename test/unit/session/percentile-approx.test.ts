import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memorySource, SqlSession } from '../../../src/index.ts';

function session(): SqlSession {
  return new SqlSession().register('events', memorySource([
    { name: 'tier', type: 'string' },
    { name: 'amount', type: 'integer' },
  ], [['a', 0], ['a', 1], ['a', 2], ['a', 10], ['b', null]]));
}

test('PERCENTILE_APPROX supports scalar, grouped and array percentages', async () => {
  const sql = session();
  const scalar = await sql.query(
    'SELECT percentile_approx(amount, 0.5) AS p FROM events',
  );
  assert.deepEqual(scalar.rows, [[1]]);

  const grouped = await sql.query(`
    SELECT tier, approx_percentile(amount, 0.5, 10000) AS p
    FROM events GROUP BY tier ORDER BY tier
  `);
  assert.deepEqual(grouped.rows, [['a', 1], ['b', null]]);

  const array = await sql.query(`
    SELECT percentile_approx(amount, array(0.0, 0.5, 1.0), 100) AS p FROM events
  `);
  assert.deepEqual(array.rows, [[{ kind: 'list', elements: [0, 1, 10] }]]);
});

test('PERCENTILE_APPROX reports invalid arguments directly', async () => {
  const sql = session();
  const cases: readonly (readonly [string, RegExp])[] = [
    [
      'SELECT percentile_approx(tier, 0.5) FROM events',
      /numeric or interval argument/,
    ],
    [
      'SELECT percentile_approx(amount, 1.1) FROM events',
      /percentage must be between 0 and 1/,
    ],
    [
      'SELECT percentile_approx(amount, 0.5, 0) FROM events',
      /accuracy must be between/,
    ],
    [
      'SELECT percentile_approx(amount, 0.5, 1.8) FROM events',
      /accuracy must be a positive integer/,
    ],
    [
      'SELECT percentile_approx(amount, amount) FROM events',
      /percentage and accuracy must be constant/,
    ],
  ];
  for (const [query, message] of cases) {
    await assert.rejects(sql.query(query), message);
  }
});
