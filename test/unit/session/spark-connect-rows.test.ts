import assert from 'node:assert/strict';
import test from 'node:test';
import {
  field, list, mapType, struct, tableFromArrays, timestamp, tableToIPC,
  vectorFromArray, type DataType,
} from 'arrow-typescript';
import { readSparkRows } from '../../../src/spark-connect-rows.ts';

async function rows(bytes: Uint8Array) {
  const result: Array<Record<string, unknown>> = [];
  for await (const row of readSparkRows([bytes])) {result.push(row);}
  return result;
}

test('preserves timestamp precision before and after the epoch', async () => {
  const units: [ReturnType<typeof timestamp>, bigint[], string[]][] = [
    [timestamp('s'), [1n, -1n], [
      '1970-01-01T00:00:01.000Z', '1969-12-31T23:59:59.000Z',
    ]],
    [timestamp('ms'), [1234n, -1n], [
      '1970-01-01T00:00:01.234Z', '1969-12-31T23:59:59.999Z',
    ]],
    [timestamp('us'), [1234567n, -1n], [
      '1970-01-01T00:00:01.234567Z', '1969-12-31T23:59:59.999999Z',
    ]],
    [timestamp('ns'), [1234567890n, -1n], [
      '1970-01-01T00:00:01.234567890Z', '1969-12-31T23:59:59.999999999Z',
    ]],
  ];
  for (const [type, values, expected] of units) {
    const ts = vectorFromArray(values, type);
    const bytes = tableToIPC(tableFromArrays({ ts }), 'stream');
    const result = await rows(bytes);
    assert.deepEqual(result.map((row) => row.ts), expected);
  }
});

test('preserves nested timestamps, nulls and map values', async () => {
  const ts = timestamp('us');
  const table = tableFromArrays({
    nested: vectorFromArray([{ when: 1234567n }, { when: null }, { when: 0n }],
      struct([field('when', ts)])),
    items: vectorFromArray([[1234567n, null], [], [0n]], list(ts)),
    mapping: vectorFromArray([[['a', 1234567n]], [['b', null]], [['c', 0n]]],
      mapType('utf8', ts)),
  });
  const result = await rows(tableToIPC(table, 'stream'));
  const first = '1970-01-01T00:00:01.234567Z';
  const last = '1970-01-01T00:00:00.000000Z';
  assert.deepEqual(result, [
    {
      nested: { when: first }, items: [first, null],
      mapping: new Map([['a', first]]),
    },
    { nested: { when: null }, items: [], mapping: new Map([['b', null]]) },
    { nested: { when: last }, items: [last], mapping: new Map([['c', last]]) },
  ]);
});

function hasViews(arrow: object): arrow is {
  listView: (child: DataType) => DataType;
  largeListView: (child: DataType) => DataType;
  runEndEncoded: (ends: 'int32', child: DataType) => DataType;
} {
  return 'listView' in arrow && 'largeListView' in arrow &&
    'runEndEncoded' in arrow;
}

test('converts timestamps inside list views and encoded runs', async t => {
  const arrow = await import('arrow-typescript');
  if (!hasViews(arrow)) {
    return t.skip('Requires Arrow list views and run-end encoding');
  }
  const ts = timestamp('us');
  const run = arrow.runEndEncoded('int32', ts);
  const lists = [[1234567n, null], [-1n], null];
  const table = tableFromArrays({
    views: vectorFromArray(lists, arrow.listView(ts)),
    large: vectorFromArray(lists, arrow.largeListView(run)),
    repeated: vectorFromArray([-1n, -1n, null], run),
  });
  const first = '1970-01-01T00:00:01.234567Z';
  const prior = '1969-12-31T23:59:59.999999Z';
  assert.deepEqual(await rows(tableToIPC(table, 'stream')), [
    { views: [first, null], large: [first, null], repeated: prior },
    { views: [prior], large: [prior], repeated: prior },
    { views: null, large: null, repeated: null },
  ]);
});

test('date columns preserve signed years and the full day', async () => {
  const dates = ['-000001-12-31', '1970-01-01', '+010000-01-02'];
  const millis = dates.map(day => Date.parse(day + 'T00:00:00Z'));
  const table = tableFromArrays({
    days: vectorFromArray(millis.map(ms => ms / 86_400_000), 'date32'),
    ['__proto__']: vectorFromArray(millis.map(BigInt), 'date64'),
  });
  assert.deepEqual(
    await rows(tableToIPC(table, 'stream')),
    dates.map(day => ({ days: day, ['__proto__']: day })),
  );
});
