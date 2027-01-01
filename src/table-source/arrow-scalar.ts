import { SqlError } from '../shared/errors.ts';
import {
  maximumDecimalPrecision,
  maximumSigned64,
  millisecondsPerDayBigInt,
  minimumSigned64,
  nanosecondsPerMicrosecond,
  nanosecondsPerMillisecond,
  nanosecondsPerSecond,
} from '../values/constants.ts';
import { timestamp } from '../values/timestamp.ts';
import {
  binary, date, decimal, power10, time, type SqlType, type SqlValue,
} from '../values/values.ts';

interface Scalar {
  type: SqlType;
  read(value: unknown): SqlValue | undefined;
}

function scalar(type: SqlType, read: Scalar['read']): Scalar {
  return { type, read };
}

const unsigned64Limit = 1n << 64n;
const bytes = scalar('binary', (value) =>
  value instanceof Uint8Array ? binary(value) : undefined,
);

function integer(bits: number, signed: boolean): Scalar {
  const widen = bits === 32 && !signed;
  const limit = 2 ** (signed ? bits - 1 : bits);
  const minimum = signed ? -limit : 0;
  return scalar(widen ? 'bigint' : 'integer', (value) => {
    if (typeof value === 'number' && Number.isInteger(value) &&
        value >= minimum && value < limit) {
      return widen ? BigInt(value) : value;
    }
    return undefined;
  });
}

function nanos(unit: unknown): bigint | undefined {
  switch (unit) {
    case 's': return nanosecondsPerSecond;
    case 'ms': return nanosecondsPerMillisecond;
    case 'us': return nanosecondsPerMicrosecond;
    case 'ns': return 1n;
  }
}

function clock(unit: bigint): Scalar {
  return scalar('time', (value) => {
    const ticks = typeof value === 'number' && Number.isSafeInteger(value)
      ? BigInt(value) : value;
    if (typeof ticks === 'bigint') {
      const ns = ticks * unit;
      if (ns % nanosecondsPerMicrosecond === 0n) {
        return time(ns / nanosecondsPerMicrosecond);
      }
    }
    return undefined;
  });
}

function decimalType(precision: unknown, scale: unknown): Scalar | undefined {
  if (typeof precision !== 'number' || typeof scale !== 'number' ||
      !Number.isInteger(precision) || !Number.isInteger(scale) ||
      precision < 1 || scale > maximumDecimalPrecision ||
      precision - Math.min(scale, 0) > maximumDecimalPrecision) {
    return undefined;
  }
  const factor = power10(Math.max(-scale, 0));
  const limit = power10(precision);
  const places = Math.max(scale, 0);
  return scalar('decimal', value => {
    if (typeof value !== 'bigint' || value <= -limit || value >= limit) {
      return undefined;
    }
    return decimal(factor === 1n ? value : value * factor, places);
  });
}

function parameterized(type: object): Scalar | undefined {
  if (!('kind' in type)) {
    return undefined;
  }
  switch (type.kind) {
    case 'fixedSizeBinary': return bytes;
    case 'decimal':
      if ('precision' in type && 'scale' in type) {
        return decimalType(type.precision, type.scale);
      }
      break;
    case 'timestamp':
    case 'time': {
      const unit = 'unit' in type && nanos(type.unit);
      if (unit) {
        if (type.kind === 'time') {
          return clock(unit);
        }
        const zoned = 'timezone' in type && Boolean(type.timezone);
        return scalar(zoned ? 'timestamptz' : 'timestamp', (value) =>
          typeof value === 'bigint'
            ? timestamp(value * unit, zoned) : undefined,
        );
      }
    }
  }
  return undefined;
}

export function arrowScalar(type: unknown, name: string): Scalar {
  // A run-end encoded vector exposes the logical values through get().
  let seen: Set<object> | undefined;
  while (type && typeof type === 'object' && 'kind' in type &&
    type.kind === 'runEndEncoded') {
    const fields = 'fields' in type && type.fields;
    if (!Array.isArray(fields) || fields.length !== 2 ||
        fields[0]?.nullable !== false ||
        !['int16', 'int32', 'int64'].includes(fields[0].type) ||
        seen?.has(type)) {
      break;
    }
    (seen ??= new Set()).add(type);
    type = fields[1]?.type;
  }
  switch (type) {
    case 'null': return scalar('unknown', () => undefined);
    case 'bool': return scalar('boolean', (value) =>
      typeof value === 'boolean' ? value : undefined);
    case 'utf8': case 'largeUtf8': case 'utf8View':
      return scalar('string', (value) =>
        typeof value === 'string' ? value : undefined);
    case 'binary': case 'largeBinary': case 'binaryView':
      return bytes;
    case 'int8': return integer(8, true);
    case 'int16': return integer(16, true);
    case 'int32': return integer(32, true);
    case 'uint8': return integer(8, false);
    case 'uint16': return integer(16, false);
    case 'uint32': return integer(32, false);
    case 'int64':
      return scalar('bigint', (value) =>
        typeof value === 'bigint' && value >= minimumSigned64 &&
          value <= maximumSigned64 ? value : undefined);
    case 'uint64':
      return scalar('decimal', (value) =>
        typeof value === 'bigint' && value >= 0n && value < unsigned64Limit
          ? decimal(value) : undefined);
    case 'float16': case 'float32': case 'float64':
      return scalar('double', (value) =>
        typeof value === 'number' ? value : undefined);
    case 'date32':
      return scalar('date', (value) =>
        typeof value === 'number' ? date(value) : undefined);
    case 'date64':
      return scalar('date', (value) =>
        typeof value === 'bigint' && value % millisecondsPerDayBigInt === 0n
          ? date(Number(value / millisecondsPerDayBigInt)) : undefined);
  }
  const result = type !== null && typeof type === 'object' &&
    parameterized(type);
  if (!result) {
    throw new SqlError(
      'UNSUPPORTED_FEATURE', `Unsupported Arrow type for column ${name}`,
    );
  }
  return result;
}
