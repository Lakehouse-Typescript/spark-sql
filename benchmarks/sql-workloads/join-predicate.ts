import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { type Column, memorySource, SqlSession } from '../../src/index.ts';

const size = Number(process.argv[2] ?? 5_000);
if (!Number.isSafeInteger(size) || size < 1 || size > 1_000_000) {
  throw new RangeError('Row count must be between 1 and 1000000');
}
const columns: Column[] = [
  { name: 'id', type: 'integer' }, { name: 'flag', type: 'integer' },
];
const rows = Array.from({ length: size }, (_, i): [number, number] =>
  [i % 50, i % 100 === 0 ? 1 : 0]);
const sql = new SqlSession()
  .register('a', memorySource(columns, rows))
  .register('b', memorySource(columns, rows));
const expected = rows.reduce((sum, [id, flag]) => flag === 1
  ? sum + BigInt(Math.floor((size - 1 - id) / 50) + 1) : sum, 0n);
for (const query of [
  'SELECT count(*) FROM a JOIN b ON a.id = b.id WHERE a.flag = 1',
  'SELECT count(*) FROM (SELECT * FROM a ' +
    'WHERE flag = 1) a JOIN b ON a.id = b.id',
]) {
  const times: number[] = [];
  for (let repeat = 0; repeat < 4; repeat++) {
    const start = performance.now();
    const result = await sql.query(query);
    times.push(Math.round(performance.now() - start));
    assert.deepEqual(result.rows, [[expected]]);
  }
  console.log(JSON.stringify({ query, size, count:
    String(expected), milliseconds: times }));
}
