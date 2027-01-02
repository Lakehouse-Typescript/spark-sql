import { identifierKey } from 'spark-typescript/sql-core/adapters';
import { invalidArgument, SqlError } from 'spark-typescript/sql-core';
import { arrowBinding, type ArrowBinding } from './apache-arrow.ts';
import { arrowScalar } from './arrow-scalar.ts';
import type { TableProviderWithCapabilities } from 'spark-typescript/sql-core';

/** Table and record batch subset for arrow-typescript and Apache Arrow JS. */
export interface ArrowSourceInput {
  readonly numRows: number;
  readonly schema: {
    readonly fields: readonly {
      readonly name: string;
      readonly type: unknown;
      readonly nullable?: boolean;
    }[];
  };
  getChildAt(index: number): {
    readonly length: number;
    get(index: number): unknown;
  } | null;
}

/** Borrow a table's projected vectors for repeatable local SQL scans. */
export function arrowSource(
  table: ArrowSourceInput,
  batchSize = 4_096,
): TableProviderWithCapabilities {
  const { numRows, schema } = table;
  if (!Number.isSafeInteger(numRows) || numRows < 0) {
    throw invalidArgument('Arrow row count must be a nonnegative integer');
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw invalidArgument('Batch size must be a positive integer');
  }
  const fields = new Map<string, {
    index: number;
    read: ReturnType<typeof arrowScalar>['read'];
    nullable: boolean;
    bind: ArrowBinding['bind'];
  }>();
  const columns = schema.fields.map((field, index) => {
    const { name, type, nullable = true } = field;
    const key = identifierKey(name);
    if (fields.has(key)) {
      throw invalidArgument(`Duplicate Arrow column ${name}`);
    }
    const binding = arrowBinding(type, name);
    const scalar = arrowScalar(binding.type, name);
    fields.set(key, { index, read: scalar.read, nullable, bind: binding.bind });
    return { name, type: scalar.type, nullable };
  });
  return {
    columns,
    estimatedRows: numRows,
    async countRows({ where, signal }) {
      signal?.throwIfAborted();
      if (where) {
        throw new SqlError(
          'UNSUPPORTED_FEATURE', 'Arrow row counts require an unfiltered scan',
        );
      }
      return BigInt(numRows);
    },
    async *scan({ columns: requested, signal }) {
      signal?.throwIfAborted();
      const projection = requested.map(({ name }) => {
        const field = fields.get(identifierKey(name));
        if (!field) {
          throw new SqlError('COLUMN_NOT_FOUND', `Unknown column ${name}`);
        }
        const vector = table.getChildAt(field.index);
        if (!vector || vector.length !== numRows) {
          throw invalidArgument(`Invalid Arrow vector for column ${name}`);
        }
        const read = field.bind?.(vector);
        return (index: number) => {
          const raw = read ? read(index) : vector.get(index);
          if (raw === null && field.nullable) {
            return null;
          }
          const value = field.read(raw);
          if (value === undefined) {
            throw invalidArgument(
              `Invalid Arrow value in column ${name} at row ${index}`,
            );
          }
          return value;
        };
      });
      for (let start = 0; start < numRows; start += batchSize) {
        signal?.throwIfAborted();
        const offset = start;
        yield {
          rowCount: Math.min(batchSize, numRows - start),
          vectors: projection.map((read) => ({
            get: (index) => read(offset + index),
          })),
        };
      }
    },
  };
}
