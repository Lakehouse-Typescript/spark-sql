import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrowSource, binary, date, decimal, SqlSession, time, timestamp,
  type ArrowSourceInput,
} from '../../../src/index.ts';

const instant = { typeId: 10, unit: 3, timezone: 'Asia/Tokyo' };
const base = 1_700_000_000_000_000_000n;
const unexpected = () => assert.fail('Unexpected lossy timestamp getter');
const valid = () => true;

function input(
  type: unknown, length: number, data: unknown[],
): ArrowSourceInput {
  return {
    numRows: length, schema: { fields: [{ name: 'posted', type }] },
    getChildAt: () => ({ length, type, data, get: unexpected }),
  };
}

test('Apache Arrow JS maps decoded logical types and exact decimal words',
  async () => {
    const columns = [
      ['id', { typeId: 2, isSigned: false, bitWidth: 64 }, (1n << 64n) - 1n],
      ['city', { typeId: -1, dictionary: { typeId: 5 } }, 'Bonn'],
      ['bytes', { typeId: 15 }, Uint8Array.of(0, 255)],
      ['price', { typeId: 7, bitWidth: 128, precision: 38, scale: 9 },
        Uint32Array.of(1, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff)],
      ['day', { typeId: 8, unit: 0 }, -86_400_000],
      ['clock', { typeId: 9, unit: 1 }, 123],
      ['active', { typeId: 6 }, false],
      ['value', { typeId: 3, precision: 2 }, 23.5],
    ] as const;
    const source = arrowSource({
      numRows: 2,
      schema: { fields: columns.map(([name, type]) => ({ name, type })) },
      getChildAt(index) {
        return { length: 2, get: i => i === 0 ? columns[index]![2] : null };
      },
    });
    const sql = new SqlSession().register('events', source);
    const result = await sql.query('SELECT * FROM events');
    assert.deepEqual(result.rows, [[
      decimal((1n << 64n) - 1n), 'Bonn', binary(Uint8Array.of(0, 255)),
      decimal(-4_294_967_295n, 9), date(-1), time(123_000n), false, 23.5,
    ], Array(columns.length).fill(null)]);
  },
);

test('timestamp slices support out-of-order access to retained SQL batches',
  async () => {
    const values = BigInt64Array.of(0n, base + 1n, base + 2n);
    const source = arrowSource(input(instant, 4, [
      { length: 0, values: BigInt64Array.of(), getValid: valid },
      { length: 2, values: values.subarray(1), offset: 1, getValid: valid },
      { length: 0, values: BigInt64Array.of(), getValid: valid },
      { length: 2, values: BigInt64Array.of(0n, -1n),
        getValid: (i: number) => i !== 0 },
    ]), 2);
    const batches = await Array.fromAsync(source.scan(source));
    const a = batches[0]!.vectors[0]!;
    const b = batches[1]!.vectors[0]!;
    assert.deepEqual(b.get(1), timestamp(-1n, true));
    assert.deepEqual(a.get(1), timestamp(base + 2n, true));
    assert.deepEqual(a.get(0), timestamp(base + 1n, true));
    assert.equal(b.get(0), null);
  },
);

test('sparse dictionary timestamps read only projected valid indices',
  async () => {
    let reads = 0;
    const dictionary = {
      type: instant, length: 3, get: unexpected,
      data: [
        { length: 1, values: BigInt64Array.of(base), getValid: unexpected },
        { length: 2, values: BigInt64Array.of(base + 1n, 0n),
          getValid(i: number) { reads++; return i === 0; } },
      ],
    };
    const type = { typeId: -1, dictionary: instant };
    const data = [{
      dictionary, length: 4, values: Int16Array.of(1, 2, 33, 1),
      getValid: (i: number) => i !== 2,
    }];
    const source = arrowSource(input(type, 4, data), 1);
    const sql = new SqlSession().register('events', source);
    assert.deepEqual((await sql.query('SELECT count(*) FROM events')).rows,
      [[4n]]);
    assert.equal(reads, 0);
    const result = await sql.query('SELECT posted FROM events');
    const exact = timestamp(base + 1n, true);
    assert.deepEqual(result.rows, [[exact], [null], [null], [exact]]);
    assert.equal(reads, 3);
    data[0]!.values[0] = 3;
    await assert.rejects(sql.query('SELECT * FROM events'),
      /column posted at row 0/);
  },
);

test('invalid decimal coefficients, time units and buffers fail explicitly',
  async () => {
    const invalid = { sqlCode: 'INVALID_ARGUMENT' };
    const cases = [
      [{ typeId: 7, bitWidth: 128, precision: 2, scale: 1 },
        Uint32Array.of(100, 0, 0, 0)],
      [{ kind: 'decimal', precision: 2, scale: 1 }, -100n],
      [{ typeId: 9, unit: 3 }, 123n],
      [{ typeId: 8, unit: 1 }, 1],
    ] as const;
    for (const [type, raw] of cases) {
      const sql = new SqlSession().register('events', arrowSource({
        numRows: 1, schema: { fields: [{ name: 'x', type }] },
        getChildAt: () => ({ length: 1, get: () => raw }),
      }));
      await assert.rejects(sql.query('SELECT * FROM events'), invalid);
    }
    const source = arrowSource(input(instant, 1, []));
    await assert.rejects(Array.fromAsync(source.scan(source)), invalid);
  },
);
