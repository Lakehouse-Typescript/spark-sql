import { toJson } from '../expression/json-support.ts';
import type { SqlRow } from './values-core.ts';

/** Serializes rows as JSON arrays using SQL TO_JSON value semantics. */
export function stringifySqlRows(rows: readonly SqlRow[]): string {
  return '[' + rows.map((row) =>
    '[' + row.map((value) => toJson(value) ?? 'null').join(',') + ']',
  ).join(',') + ']';
}
