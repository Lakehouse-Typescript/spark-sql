import { quoteSqlIdentifier } from '../shared/format.ts';
import type { Comparison, Literal } from './scan-literal.ts';

export type ScanPredicate =
  | { op: 'runtime'; evaluate: (row: unknown) => boolean }
  | { op: 'and' | 'or'; predicates: ScanPredicate[] }
  | { op: Comparison; column: readonly string[]; value: Literal }
  | { op: 'in'; column: readonly string[]; values: readonly Literal[] }
  | { op: 'is-null'; column: readonly string[] }
  | { op: 'not-null'; column: readonly string[] };

export function explainPredicate(predicate: ScanPredicate): string {
  if (predicate.op === 'runtime') {
    return '<residual predicate>';
  }
  if ('predicates' in predicate) {
    const join = ` ${predicate.op.toUpperCase()} `;
    return `(${predicate.predicates.map(explainPredicate).join(join)})`;
  }
  const column = predicate.column
    .map(quoteSqlIdentifier)
    .join('.');
  if (predicate.op === 'is-null') {
    return `${column} IS NULL`;
  }
  if (predicate.op === 'not-null') {
    return `${column} IS NOT NULL`;
  }
  const display = (value: Literal) =>
    typeof value === 'string'
      ? '"' + value.replaceAll('"', '""') + '"'
      : String(value);
  if (predicate.op === 'in') {
    return `${column} IN (${predicate.values.map(display).join(', ')})`;
  }
  const comparison = {
    eq: '=',
    neq: '<>',
    lt: '<',
    lte: '<=',
    gt: '>',
    gte: '>=',
  };
  return `${column} ${comparison[predicate.op]} ${display(predicate.value)}`;
}
