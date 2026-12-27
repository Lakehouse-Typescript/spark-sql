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

function readValue(value: unknown, type: DataType): unknown {
  if (value == null) {return null;}
  if (type === 'date32' || type === 'date64') {
    const ms = Number(value) * (type === 'date32' ? 86_400_000 : 1);
    // ISO years outside 0000–9999 have a sign and six digits.
    const iso = new Date(ms).toISOString();
    return iso.slice(0, iso.indexOf('T'));
  }
  if (typeof type === 'string') {return value;}
  switch (type.kind) {
    case 'timestamp': return timestampString(value as bigint, type.unit);
    case 'decimal': return decimalString(String(value), type.scale);
    case 'struct':
      return Object.fromEntries(type.fields.map((f) =>
        [f.name, readValue((value as Row)[f.name], f.type)]));
    case 'list': case 'largeList': case 'fixedSizeList':
      return (value as unknown[]).map((v) => readValue(v, type.child.type));
    case 'map': {
      const entry = type.child.type;
      if (typeof entry !== 'object' || entry.kind !== 'struct') {
        throw new TypeError('Invalid Arrow map');
      }
      return new Map((value as [unknown, unknown][]).map(([k, v]) =>
        [readValue(k, entry.fields[0]!.type),
          readValue(v, entry.fields[1]!.type)]));
    }
    default: return value;
  }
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
    const shape = Object.fromEntries(names.map(name => [name, null] as const));
    for (const batch of table.batches) {
      for (let index = 0; index < batch.numRows; index += 1) {
        const row: Row = { ...shape };
        for (let column = 0; column < names.length; column++) {
          const field = table.schema.fields[column]!;
          row[field.name] = readValue(
            batch.columns[column]!.get(index), field.type,
          );
        }
        yield row;
      }
    }
  }
}
