import {
  DataType,
  TimeUnit,
  Vector,
  tableFromIPC,
  type Data,
} from 'apache-arrow';

type Row = Record<string, unknown>;
type Vectors = WeakMap<Data, Vector>;

function timestampString(value: bigint, unit: TimeUnit): string {
  const units = [1n, 1_000n, 1_000_000n, 1_000_000_000n][unit];
  if (units === undefined) {throw new RangeError('Unsupported timestamp unit');}
  let seconds = value / units;
  let fraction = value % units;
  if (fraction < 0n) {
    seconds -= 1n;
    fraction += units;
  }
  const base = new Date(Number(seconds * 1_000n)).toISOString().slice(0, -5);
  const digits = unit === TimeUnit.SECOND ? 3 : unit * 3;
  const decimal = unit === TimeUnit.SECOND
    ? '000' : fraction.toString().padStart(digits, '0');
  return base + '.' + decimal + 'Z';
}

function decimalString(value: string, scale: number): string {
  const negative = value.startsWith('-');
  const digits = negative ? value.slice(1) : value;
  if (scale <= 0) {
    return (negative ? '-' : '') + digits + '0'.repeat(-scale);
  }
  const padded = digits.padStart(scale + 1, '0');
  const split = padded.length - scale;
  return (negative ? '-' : '') + padded.slice(0, split) + '.' +
    padded.slice(split);
}

function childAt(data: Data, index: number): Data {
  const child = data.children[index];
  if (child === undefined) {throw new TypeError('Missing Arrow child');}
  return child;
}

function listBounds(data: Data, index: number): readonly [number, number] {
  if (DataType.isFixedSizeList(data.type)) {
    return [index * data.stride, (index + 1) * data.stride];
  }
  const offsets = data.valueOffsets as Int32Array | BigInt64Array | undefined;
  const begin = offsets?.[index];
  const end = offsets?.[index + 1];
  if (begin === undefined || end === undefined ||
      !Number.isSafeInteger(Number(begin)) ||
      !Number.isSafeInteger(Number(end))) {
    throw new TypeError('Invalid Arrow list offsets');
  }
  return [Number(begin), Number(end)];
}

function readValue(data: Data, index: number, vectors: Vectors): unknown {
  if (!data.getValid(index)) {return null;}
  const type = data.type;
  if (DataType.isTimestamp(type)) {
    const values = data.values as BigInt64Array;
    return timestampString(values[index]!, type.unit);
  }
  if (DataType.isStruct(type)) {
    return Object.fromEntries(type.children.map((field, child) => [
      field.name, readValue(childAt(data, child), index, vectors),
    ]));
  }
  if (DataType.isList(type) || DataType.isLargeList(type) ||
      DataType.isFixedSizeList(type) || DataType.isMap(type)) {
    const [begin, end] = listBounds(data, index);
    const child = childAt(data, 0);
    if (DataType.isMap(type)) {
      const entries: Array<[unknown, unknown]> = [];
      for (let item = begin; item < end; item += 1) {
        entries.push([
          readValue(childAt(child, 0), item, vectors),
          readValue(childAt(child, 1), item, vectors),
        ]);
      }
      return new Map(entries);
    }
    const result: unknown[] = [];
    for (let item = begin; item < end; item += 1) {
      result.push(readValue(child, item, vectors));
    }
    return result;
  }
  if (DataType.isDictionary(type)) {
    const key = Number((data.values as ArrayLike<number | bigint>)[index]);
    const entry = data.dictionary?.slice(key, key + 1).data[0];
    if (entry === undefined) {throw new TypeError('Invalid Arrow dictionary');}
    return readValue(entry, 0, vectors);
  }
  let vector = vectors.get(data);
  if (vector === undefined) {
    vector = new Vector([data]);
    vectors.set(data, vector);
  }
  const value: unknown = vector.get(index);
  if (value === null || value === undefined) {return value;}
  if (DataType.isDate(type)) {
    return new Date(Number(value)).toISOString().slice(0, 10);
  }
  if (DataType.isDecimal(type)) {
    return decimalString(String(value), type.scale);
  }
  return value;
}

/** Decode Spark Connect Arrow batches while preserving timestamp precision. */
export async function* readSparkRows(
  batches: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): AsyncGenerator<Row> {
  for await (const bytes of batches) {
    const table = tableFromIPC(bytes);
    const names = table.schema.fields.map((field) => field.name);
    if (new Set(names).size !== names.length) {
      throw new TypeError('Spark returned duplicate column names');
    }
    const vectors: Vectors = new WeakMap();
    for (const batch of table.batches) {
      for (let index = 0; index < batch.numRows; index += 1) {
        yield Object.fromEntries(names.map((name, column) => [
          name, readValue(childAt(batch.data, column), index, vectors),
        ]));
      }
    }
  }
}
