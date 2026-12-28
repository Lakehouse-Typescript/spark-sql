import { tableFromIPC, type DataType, type TimeUnit } from 'arrow-typescript';

type Row = Record<string, unknown>;

function timestampString(value: bigint, unit: TimeUnit): string {
  const units = ({
    s: 1n, ms: 1_000n, us: 1_000_000n, ns: 1_000_000_000n,
  })[unit];
  if (units === undefined) {throw new RangeError('Unsupported timestamp unit');}
  let seconds = value / units;
  let fraction = value % units;
  if (fraction < 0n) {
    seconds -= 1n;
    fraction += units;
  }
  const base = new Date(Number(seconds * 1_000n)).toISOString().slice(0, -5);
  const digits = ({ s: 3, ms: 3, us: 6, ns: 9 })[unit];
  const decimal = unit === 's'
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

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function readList(value: unknown, item: DataType): unknown[] {
  if (!isList(value)) {throw new TypeError('Invalid Arrow list');}
  return value.map(v => readValue(v, item));
}

function readValue(value: unknown, type: DataType): unknown {
  if (value == null) {return null;}
  if (type === 'date32' || type === 'date64') {
    const ms = Number(value) * (type === 'date32' ? 86_400_000 : 1);
    // ISO years outside 0000–9999 have a sign and six digits.
    const iso = new Date(ms).toISOString();
    return iso.slice(0, iso.indexOf('T'));
  }
  if (typeof type === 'string') {return value;}
  // List views share item semantics with lists. Run ends only describe
  // storage, so use the values field for the logical Spark representation.
  if ('child' in type && type.kind !== 'map') {
    return readList(value, type.child.type);
  }
  const kind: string = type.kind;
  if (kind === 'runEndEncoded' && 'fields' in type) {
    const item = type.fields[1];
    if (!item) {throw new TypeError('Missing Arrow run values');}
    return readValue(value, item.type);
  }
  switch (type.kind) {
    case 'timestamp':
      if (typeof value !== 'bigint') {
        throw new TypeError('Invalid Arrow timestamp');
      }
      return timestampString(value, type.unit);
    case 'decimal': return decimalString(String(value), type.scale);
    case 'struct':
      if (!isRow(value)) {throw new TypeError('Invalid Arrow struct');}
      return Object.fromEntries(type.fields.map((f) =>
        [f.name, readValue(value[f.name], f.type)]));
    case 'map': {
      const entry = type.child.type;
      if (typeof entry !== 'object' || entry.kind !== 'struct') {
        throw new TypeError('Invalid Arrow map');
      }
      const [key, item] = entry.fields;
      if (!key || !item || !isList(value)) {
        throw new TypeError('Invalid Arrow map');
      }
      const result = new Map<unknown, unknown>();
      for (const pair of value) {
        if (!isList(pair) || pair.length !== 2) {
          throw new TypeError('Invalid Arrow map entry');
        }
        result.set(readValue(pair[0], key.type), readValue(pair[1], item.type));
      }
      return result;
    }
    default: return value;
  }
}

/** Decode Spark Connect Arrow batches while preserving timestamp precision. */
export async function* readSparkRows(
  batches: AsyncIterable<Uint8Array, unknown, unknown> |
    Iterable<Uint8Array, unknown, unknown>,
): AsyncGenerator<Row, void, unknown> {
  for await (const bytes of batches) {
    const table = tableFromIPC(bytes);
    const names = table.schema.fields.map((field) => field.name);
    if (new Set(names).size !== names.length) {
      throw new TypeError('Spark returned duplicate column names');
    }
    const shape = Object.fromEntries(names.map<[string, null]>(
      name => [name, null],
    ));
    for (const batch of table.batches) {
      const columns = table.schema.fields.map((field, index) => {
        const vector = batch.columns[index];
        if (!vector) {throw new TypeError('Missing Arrow column');}
        return { field, vector };
      });
      for (let index = 0; index < batch.numRows; index += 1) {
        const row: Row = { ...shape };
        for (const { field, vector } of columns) {
          row[field.name] = readValue(vector.get(index), field.type);
        }
        yield row;
      }
    }
  }
}
