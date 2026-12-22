import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sliceCodePoints } from '../../../src/expression/string-code-points.ts';

test('slices by Unicode code points for ordinary and surrogate strings', () => {
  const inputs = ['', 'abc', 'é漢字', 'a😀b𝄞c', 'a\uD800b', '\uDC00x'];
  const positions = [-Infinity, -9, -3, -1, 0, 1, 2, 8, Infinity, NaN];
  const counts = [undefined, -3, 0, 1, 5, Infinity, NaN];
  for (const input of inputs) {
    const characters = Array.from(input);
    for (const position of positions) {
      for (const count of counts) {
        const offset = position < 0
          ? characters.length + position
          : Math.max(0, position - 1);
        const first = Math.max(0, offset);
        const end = count === undefined
          ? undefined : Math.max(first, offset + count);
        assert.equal(sliceCodePoints(input, position, count),
          characters.slice(first, end).join(''));
      }
    }
  }
});
