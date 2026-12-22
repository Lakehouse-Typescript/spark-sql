import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Field, List, Map_, Struct, Table, TimestampMicrosecond,
  TimestampMillisecond, TimestampNanosecond, TimestampSecond, Utf8,
  Vector, makeData, tableToIPC, vectorFromArray,
} from 'apache-arrow';
import { readSparkRows } from '../../../src/spark-connect-rows.ts';

async function rows(bytes: Uint8Array) {
  const result: Array<Record<string, unknown>> = [];
  for await (const row of readSparkRows([bytes])) {result.push(row);}
  return result;
}

test('preserves timestamp precision before and after the epoch', async () => {
  const units = [
    [new TimestampSecond(), [1n, -1n], [
      '1970-01-01T00:00:01.000Z', '1969-12-31T23:59:59.000Z',
    ]],
    [new TimestampMillisecond(), [1234n, -1n], [
      '1970-01-01T00:00:01.234Z', '1969-12-31T23:59:59.999Z',
    ]],
    [new TimestampMicrosecond(), [1234567n, -1n], [
      '1970-01-01T00:00:01.234567Z', '1969-12-31T23:59:59.999999Z',
    ]],
    [new TimestampNanosecond(), [1234567890n, -1n], [
      '1970-01-01T00:00:01.234567890Z', '1969-12-31T23:59:59.999999999Z',
    ]],
  ] as const;
  for (const [type, values, expected] of units) {
    const data = makeData({ type, data: BigInt64Array.from(values) });
    const bytes = tableToIPC(new Table({ ts: new Vector([data]) }), 'stream');
    const result = await rows(bytes);
    assert.deepEqual(result.map((row) => row.ts), expected);
  }
});

test('preserves nested timestamps, nulls and map values', async () => {
  const timestamp = new TimestampMicrosecond();
  const data = makeData({
    type: timestamp, data: BigInt64Array.from([1234567n, -1n, 0n]),
    length: 3, nullCount: 1, nullBitmap: Uint8Array.from([0b101]),
  });
  const struct = makeData({
    type: new Struct([new Field('when', timestamp, true)]),
    children: [data], length: 3,
  });
  const list = makeData({
    type: new List(new Field('item', timestamp, true)),
    valueOffsets: Int32Array.from([0, 2, 2, 3]), child: data, length: 3,
  });
  const keys = vectorFromArray(['a', 'b', 'c'], new Utf8()).data[0]!;
  const entriesType = new Struct([
    new Field('key', new Utf8(), false),
    new Field('value', timestamp, true),
  ]);
  const entries = makeData({
    type: entriesType, children: [keys, data], length: 3,
  });
  const map = makeData({
    type: new Map_(new Field('entries', entriesType, false)),
    valueOffsets: Int32Array.from([0, 1, 2, 3]), child: entries, length: 3,
  });
  const table = new Table({
    nested: new Vector([struct]),
    items: new Vector([list]),
    mapping: new Vector([map]),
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
