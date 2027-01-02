import { invalidArgument } from 'spark-typescript/sql-core';
import type { ArrowSourceInput } from './arrow-source.ts';

type Vector = NonNullable<ReturnType<ArrowSourceInput['getChildAt']>>;
type Reader = (row: number) => unknown;
export interface ArrowBinding {
  type: unknown;
  bind?: (vector: Vector) => Reader;
}

const units = ['s', 'ms', 'us', 'ns'] as const;

function words(value: unknown, length: number) {
  if (value === null) { return null; }
  if (!(value instanceof Uint32Array) || value.length !== length) {
    return undefined;
  }
  // Apache Arrow JS exposes little-endian two's complement words.
  let n = BigInt(value[length - 1]! | 0);
  for (let i = length - 2; i >= 0; i--) {
    n = (n << 32n) | BigInt(value[i]!);
  }
  return n;
}

function millis(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? BigInt(value) : value;
}

interface Chunk {
  length: number;
  values: ArrayLike<unknown>;
  getValid(index: number): boolean;
  dictionary?: Vector & { type?: Record<string, unknown> };
}

// Locate arbitrary positions, including a previous batch after read-ahead.
// Sequential scans typically stay in one chunk for thousands of reads.
function locate(ends: number[], row: number) {
  let lo = 0;
  let hi = ends.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (row < ends[mid]!) { hi = mid; }
    else { lo = mid + 1; }
  }
  return lo;
}

function timestampReader(
  vector: Vector, type: Record<string, unknown>, encoded: boolean, name: string,
): Reader {
  const chunks = 'data' in vector && vector.data;
  if (!Array.isArray(chunks)) {
    throw invalidArgument(`Missing Arrow timestamp buffers for ${name}`);
  }
  const ends: number[] = [];
  const readers: Reader[] = [];
  const dictionaries = new Map<Vector, Reader>();
  let total = 0;
  for (const chunk of chunks as Chunk[]) {
    if (!Number.isSafeInteger(chunk?.length) || chunk.length < 0 ||
        !chunk.values || chunk.values.length < chunk.length ||
        typeof chunk.getValid !== 'function') {
      throw invalidArgument(`Invalid Arrow timestamp buffer for ${name}`);
    }
    total += chunk.length;
    ends.push(total);
    readers.push(chunkReader(chunk, type, encoded, name, dictionaries));
  }
  if (total !== vector.length) {
    throw invalidArgument(`Invalid Arrow timestamp length for ${name}`);
  }
  if (readers.length === 1) { return readers[0]!; }
  let index = 0;
  let start = 0;
  return row => {
    if (row < start || row >= ends[index]!) {
      index = locate(ends, row);
      start = index ? ends[index - 1]! : 0;
    }
    return readers[index]!(row - start);
  };
}

function chunkReader(
  chunk: Chunk, type: Record<string, unknown>, encoded: boolean,
  name: string, dictionaries: Map<Vector, Reader>,
): Reader {
  // get() converts every timestamp to floating-point milliseconds.
  // Data.values already starts at the slice, getValid accounts for its offset.
  if (!encoded) {
    if (!(chunk.values instanceof BigInt64Array)) {
      throw invalidArgument(`Invalid Arrow timestamp values for ${name}`);
    }
    return i => chunk.getValid(i) ? chunk.values[i] : null;
  }
  const dict = chunk.dictionary;
  if (dict?.type?.typeId !== 10 || dict.type.unit !== type.unit ||
      dict.type.timezone !== type.timezone) {
    throw invalidArgument(`Invalid Arrow timestamp dictionary for ${name}`);
  }
  const read = dictionaries.get(dict) ??
    timestampReader(dict, type, false, name);
  dictionaries.set(dict, read);
  return i => {
    if (!chunk.getValid(i)) { return null; }
    const key = chunk.values[i];
    if (typeof key !== 'number' || !Number.isSafeInteger(key) ||
        key < 0 || key >= dict.length) {
      return undefined;
    }
    return read(key);
  };
}

function primitive(type: Record<string, unknown>) {
  switch (type.typeId) {
    case 1: return 'null';
    case 2:
      if (typeof type.isSigned === 'boolean' &&
          typeof type.bitWidth === 'number') {
        return (type.isSigned ? 'int' : 'uint') + type.bitWidth;
      }
      break;
    case 3:
      if (typeof type.precision === 'number') {
        return ['float16', 'float32', 'float64'][type.precision];
      }
      break;
    case 4: case 15: case 19: case 23: return 'binary';
    case 5: case 20: case 24: return 'utf8';
    case 6: return 'bool';
  }
  return undefined;
}

/** Translate Apache Arrow JS type IDs without loading an optional SDK. */
export function arrowBinding(input: unknown, name: string): ArrowBinding {
  if (!input || typeof input !== 'object' || !('typeId' in input)) {
    return { type: input };
  }
  const encoded = input.typeId === -1;
  const descriptor = encoded && 'dictionary' in input
    ? input.dictionary : input;
  if (!descriptor || typeof descriptor !== 'object') {
    return { type: undefined };
  }
  const data = descriptor as Record<string, unknown>;
  const { typeId, bitWidth, precision, scale, unit, timezone } = data;
  if (typeId === 7 && typeof bitWidth === 'number' &&
      [32, 64, 128, 256].includes(bitWidth)) {
    return {
      type: { kind: 'decimal', precision, scale },
      bind: vector => i => words(vector.get(i), bitWidth / 32),
    };
  }
  if (typeId === 8 && (unit === 0 || unit === 1)) {
    return { type: 'date64', bind: vector => i => millis(vector.get(i)) };
  }
  if (typeof unit === 'number' && Number.isInteger(unit) && units[unit]) {
    if (typeId === 9) { return { type: { kind: 'time', unit: units[unit] } }; }
    if (typeId === 10) {
      return {
        type: { kind: 'timestamp', unit: units[unit], timezone },
        bind: vector => timestampReader(vector, data, encoded, name),
      };
    }
  }
  return { type: primitive(data) };
}
