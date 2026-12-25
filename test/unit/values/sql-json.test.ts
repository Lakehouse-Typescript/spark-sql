import assert from 'node:assert/strict';
import test from 'node:test';
import { decimal, stringifySqlRows } from '../../../src/index.ts';

test('serializes exact SQL integers and decimals in rows', () => {
  assert.equal(
    stringifySqlRows([[
      decimal('12345678901234567890.12'), 9007199254740993n, null, 'x',
    ]]),
    '[[12345678901234567890.12,9007199254740993,null,"x"]]',
  );
});
