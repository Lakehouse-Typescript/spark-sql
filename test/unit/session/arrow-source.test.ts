import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decimal as arrowDecimal, dictionaryFromArray, field, recordBatchFromArrays,
  schema, tableFromArrays, tableFromIPC, tableToIPC,
  timestamp as arrowTimestamp,
} from 'arrow-typescript';
import {
  arrowSource, binary, date, decimal, SqlSession, time, timestamp,
  type ArrowSourceInput,
} from '../../../src/index.ts';

test('Arrow scans read selected vectors in request order and borrow slices',
  async () => {
    const source = tableFromArrays({
      unused: ['other', 'a', 'b', 'c', 'd', 'other'],
      id: [0n, 1n, 2n, 3n, 4n, 0n],
      city: dictionaryFromArray(['x', 'Bonn', null, 'Bonn', 'Kiel', 'y']),
    }).slice(1, 5);
    const reads: number[] = [];
    const provider = arrowSource({
      schema: source.schema,
      numRows: source.numRows,
      getChildAt(index) {
        reads.push(index);
        return source.getChildAt(index);
      },
    }, 3);
    const db = new SqlSession().register('trips', provider);
    assert.equal(provider.estimatedRows, 4);
    const count = await db.query('SELECT count(*) FROM trips');
    assert.deepEqual(count.rows, [[4n]]);
    assert.deepEqual(reads, []);
    const rows = await db.query('SELECT city, id FROM trips');
    assert.deepEqual(rows.rows, [
      ['Bonn', 1n], [null, 2n], ['Bonn', 3n], ['Kiel', 4n],
    ]);
    assert.deepEqual(reads.sort(), [1, 2]);
    const filtered = await db.query(
      'SELECT count(*) FROM trips WHERE city IS NULL',
    );
    assert.deepEqual(filtered.rows, [[1n]]);
    const [city, id] = provider.columns.slice(1).reverse();
    assert(city && id);
    const parts = await Array.fromAsync(provider.scan({ columns: [city, id] }));
    assert.deepEqual(parts.map(({ rowCount }) => rowCount), [3, 1]);
    assert.deepEqual(parts[0]?.vectors.map((v) => v.get(0)), ['Bonn', 1n]);
    assert.deepEqual(parts[1]?.vectors.map((v) => v.get(0)), ['Kiel', 4n]);
  },
);

test('Arrow IPC joins preserve duplicate keys, null groups and exact cents',
  async () => {
    const key = 9_007_199_254_740_993n;
    const trips = tableFromArrays({
      cents: [key, null, null, 1n, 3n],
      city: ['Bonn', 'Kiel', null, 'Bonn', null],
      id: [key, 0n, null, key - 1n, null],
    });
    const credits = recordBatchFromArrays({
      refund: [key, null, 0n, 1n],
      id: [key, key, key - 1n, null],
    });
    const split = trips.slice(0, 2).concat(trips.slice(2));
    const ipc = tableToIPC(split, 'stream');
    const db = new SqlSession()
      .register('trips', arrowSource(tableFromIPC(ipc), 2))
      .register('credits', arrowSource(credits));
    const projected = await db.querySubstrait({
      relations: [{
        kind: 'root',
        names: ['trip', 'fare'],
        input: {
          kind: 'read',
          tableNames: ['trips'],
          schema: { fields: [{ name: 'id' }, { name: 'cents' }] },
        },
      }],
    });
    assert.deepEqual(projected.rows, [
      [key, key], [0n, null], [null, null], [key - 1n, 1n], [null, 3n],
    ]);
    const result = await db.query(
      'SELECT city, count(*), count(refund), sum(cents), sum(refund) ' +
      'FROM trips t LEFT JOIN credits c ON t.id = c.id ' +
      'GROUP BY city ORDER BY city NULLS LAST',
    );
    assert.deepEqual(result.columns.map(({ type }) => type), [
      'string', 'bigint', 'bigint', 'bigint', 'bigint',
    ]);
    assert.deepEqual(result.rows, [
      ['Bonn', 3n, 2n, 2n * key + 1n, key],
      ['Kiel', 1n, 0n, null, null],
      [null, 2n, 0n, 3n, null],
    ]);
    db.register('empty_trips', arrowSource(trips.slice(0, 0)));
    const empty = await db.query(
      'SELECT count(*), sum(cents) FROM empty_trips',
    );
    assert.deepEqual(empty.rows, [[0n, null]]);
    const grouped = await db.query(
      'SELECT city, sum(cents) FROM empty_trips GROUP BY city',
    );
    assert.deepEqual(grouped.rows, []);
  },
);

test('Arrow preserves exact temporal and decimal units', async () => {
  const wide = (1n << 64n) - 1n;
  const bytes = Uint8Array.of(0, 255);
  const types = schema([
    field('id', 'uint64'), field('region', 'uint32'),
    field('score', 'float32'), field('active', 'bool'),
    field('balance', arrowDecimal(22, 2)), field('day32', 'date32'),
    field('day64', 'date64'), field('stamp', arrowTimestamp('us')),
    field('event_at', arrowTimestamp('ns', 'UTC')),
    field('clock', { kind: 'time', unit: 'ms' }), field('data', 'binary'),
  ]);
  const table = tableFromArrays({
    id: [wide], region: [4_294_967_295], score: [1.25], active: [false],
    balance: [-wide], day32: [-1], day64: [86_400_000n],
    stamp: [-1n], event_at: [1n], clock: [5], data: [bytes],
  }, types);
  const db = new SqlSession().register('events', arrowSource(table));
  const result = await db.query('SELECT * FROM events');
  assert.deepEqual(result.columns.map(({ type }) => type), [
    'decimal', 'bigint', 'double', 'boolean', 'decimal', 'date', 'date',
    'timestamp', 'timestamptz', 'time', 'binary',
  ]);
  assert.deepEqual(result.rows, [[
    decimal(wide), 4_294_967_295n, 1.25, false, decimal(-wide, 2),
    date(-1), date(1), timestamp(-1_000n), timestamp(1n, true),
    time(5_000n), binary(bytes),
  ]]);
});

test('Arrow scans stop on cancellation and report malformed inputs',
  async () => {
    const input: ArrowSourceInput = {
      numRows: 2, schema: { fields: [field('id', 'int64', false)] },
      getChildAt: () => ({ length: 2, get: (i) => BigInt(i) }),
    };
    const provider = arrowSource(input, 1);
    const { columns } = provider;
    const controller = new AbortController();
    const scan = provider.scan({ columns, signal: controller.signal });
    const reader = scan[Symbol.asyncIterator]();
    assert.equal((await reader.next()).done, false);
    controller.abort();
    await assert.rejects(reader.next(), { name: 'AbortError' });
    assert.throws(() => arrowSource(input, 0), { sqlCode: 'INVALID_ARGUMENT' });
    assert.throws(() => arrowSource({
      ...input, schema: { fields: [field('a', 'int32'), field('A', 'int64')] },
    }), { sqlCode: 'INVALID_ARGUMENT' });
    assert.throws(() => arrowSource({
      ...input, schema: { fields: [{ name: 'raw', type: { kind: 'list' } }] },
    }), { sqlCode: 'UNSUPPORTED_FEATURE' });
    const missing = arrowSource({ ...input, getChildAt: () => null });
    await assert.rejects(
      Array.fromAsync(missing.scan({ columns })),
      { sqlCode: 'INVALID_ARGUMENT' },
    );
    for (const invalid of [null, 9_007_199_254_740_992, 1n << 63n]) {
      const malformed = arrowSource({
        ...input, getChildAt: () => ({ length: 2, get: () => invalid }),
      });
      const db = new SqlSession().register('trips', malformed);
      await assert.rejects(
        db.query('SELECT id FROM trips'), { sqlCode: 'INVALID_ARGUMENT' },
      );
    }
  },
);

test('Arrow integer widths and timestamp units reject lossy conversions',
  async () => {
    const cases: readonly [unknown, unknown][] = [
      ['uint8', -1], ['int16', 32_768], ['uint32', 2 ** 32],
      ['uint64', -1n], ['uint64', 1n << 64n],
      [{ kind: 'time', unit: 'ns' }, 999n],
      ['date64', 1n],
    ];
    for (const [type, raw] of cases) {
      const source = arrowSource({
        numRows: 1,
        schema: { fields: [{ name: 'amount', type }] },
        getChildAt: () => ({ length: 1, get: () => raw }),
      });
      const db = new SqlSession().register('sample', source);
      await assert.rejects(
        db.query('SELECT * FROM sample'), { sqlCode: 'INVALID_ARGUMENT' },
      );
    }
  },
);

test('Arrow run-end encoded columns group decoded values across batches', async () => {
  const type = {
    kind: 'runEndEncoded',
    fields: [{ type: 'int32', nullable: false }, { type: 'int64', nullable: true }],
  };
  const id = 9_007_199_254_740_993n;
  const values = [id, id, id, null, null, id + 1n];
  const input = {
    numRows: values.length,
    schema: { fields: [{ name: 'id', type }] },
    getChildAt: () => ({ length: values.length, get: (i: number) => values[i] }),
  };
  const db = new SqlSession().register('events', arrowSource(input, 2));
  const result = await db.query(
    'SELECT id, count(*) FROM events GROUP BY id ORDER BY id NULLS LAST',
  );
  assert.deepEqual(result.rows, [[id, 3n], [id + 1n, 1n], [null, 2n]]);
  type.fields.length = 0;
  assert.throws(() => arrowSource(input), /Unsupported Arrow type/);
});
