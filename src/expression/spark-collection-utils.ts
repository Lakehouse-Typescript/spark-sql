import { invalidArgument } from '../shared/errors.ts';
import { SqlLimitError } from '../runtime/limits.ts';
import { exactInteger, isList } from '../values/values.ts';
import type { SqlList, SqlType, SqlValue } from '../values/values.ts';
import { arity, requireType } from './scalar-signature.ts';

export const listTypes = new Set<SqlType>(['list', 'unknown']);

export function array(value: SqlValue): SqlList {
  if (!isList(value)) {
    throw invalidArgument('Expected an array');
  }
  return value;
}

export function list(elements: readonly SqlValue[]): SqlList {
  return { kind: 'list', elements };
}

export function index(value: SqlValue): number {
  const integer = exactInteger(value);
  if (integer < BigInt(Number.MIN_SAFE_INTEGER)) {
    return Number.MIN_SAFE_INTEGER;
  }
  if (integer > BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Number(integer);
}

export function requireArrays(
  name: string,
  args: readonly SqlType[],
  count: number,
): void {
  arity(name, args, count);
  requireType(name, args, listTypes, 'array');
}

export function sequenceLength(
  length: number,
  maximum: number,
  name: string,
): void {
  if (length > maximum) {
    throw new SqlLimitError(
      'maxSequenceLength',
      maximum,
      length,
      `${name.toUpperCase()} exceeds maxSequenceLength ${maximum}`,
      name,
    );
  }
}

export function insert(
  value: SqlList,
  position: number,
  item: SqlValue,
  maximum: number,
): SqlList {
  if (position === 0) {
    throw invalidArgument('ARRAY_INSERT index cannot be zero');
  }
  const elements = value.elements;
  const padding =
    position > 0
      ? Math.max(0, position - elements.length - 1)
      : Math.max(0, -position - elements.length - 1);
  sequenceLength(elements.length + padding + 1, maximum, 'array_insert');
  if (position > 0) {
    const offset = Math.min(position - 1, elements.length);
    return list([
      ...elements.slice(0, offset),
      ...Array<null>(padding).fill(null),
      item,
      ...elements.slice(offset),
    ]);
  }
  const offset = Math.max(0, elements.length + position + 1);
  return list([
    ...elements.slice(0, offset),
    item,
    ...Array<null>(padding).fill(null),
    ...elements.slice(offset),
  ]);
}
