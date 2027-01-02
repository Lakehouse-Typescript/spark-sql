import { toJson } from 'spark-typescript/sql-core/adapters';
import type { SqlRow } from 'spark-typescript/sql-core';

/** Serializes rows as JSON arrays using SQL TO_JSON value semantics. */
export function stringifySqlRows(rows: readonly SqlRow[]): string {
  return '[' + rows.map((row) =>
    '[' + row.map((value) => toJson(value) ?? 'null').join(',') + ']',
  ).join(',') + ']';
}
