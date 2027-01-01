import type { SqlLimits } from './runtime/limits.ts';

const codes = {
  ACCESS_DENIED: true,
  AMBIGUOUS_COLUMN: true,
  CARDINALITY_VIOLATION: true,
  CATALOG_NOT_FOUND: true,
  COLUMN_NOT_FOUND: true,
  COMMIT_STATE_UNKNOWN: true,
  DIVISION_BY_ZERO: true,
  INTERNAL_ERROR: true,
  INVALID_ARGUMENT: true,
  INVALID_ARRAY_INDEX: true,
  INVALID_OPERATION: true,
  INVALID_RESPONSE: true,
  LIMIT_EXCEEDED: true,
  MISSING_PARAMETER: true,
  NUMERIC_OUT_OF_RANGE: true,
  SNAPSHOT_NOT_FOUND: true,
  SYNTAX_ERROR: true,
  TABLE_NOT_FOUND: true,
  UNSUPPORTED_FEATURE: true,
};

export type SqlErrorCode = keyof typeof codes;

function isSqlErrorCode(value: unknown): value is SqlErrorCode {
  return typeof value === 'string' && Object.hasOwn(codes, value);
}

export class SqlError<Code extends SqlErrorCode = SqlErrorCode> extends Error {
  readonly sqlCode: Code;

  constructor(code: Code, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SqlError';
    this.sqlCode = code;
  }
}

export function invalidArgument(
  message: string,
  options?: ErrorOptions,
): SqlError<'INVALID_ARGUMENT'> {
  return new SqlError('INVALID_ARGUMENT', message, options);
}

export class SqlSyntaxError extends SyntaxError {
  readonly sqlCode = 'SYNTAX_ERROR';
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly endOffset: number;
  readonly endLine: number;
  readonly endColumn: number;

  constructor(sql: string, offset: number, message: string, end = offset) {
    const [line, column] = sourcePosition(sql, offset);
    super(`${message} at line ${line}, column ${column}`);
    this.name = 'SqlSyntaxError';
    this.offset = offset;
    this.line = line;
    this.column = column;
    this.endOffset = end;
    [this.endLine, this.endColumn] =
      end === offset ? [line, column] : sourcePosition(sql, end);
  }
}

function sourcePosition(sql: string, offset: number): [number, number] {
  let line = 1;
  let lineStart = 0;
  for (const match of sql.matchAll(/\r\n?|\n/g)) {
    const end = match.index + match[0].length;
    if (end > offset) {
      break;
    }
    line++;
    lineStart = end;
  }
  return [line, offset - lineStart + 1];
}

/** Reads the outer SQL code or Iceberg's unknown commit classification. */
export function getSqlErrorCode(error: unknown): SqlErrorCode | undefined {
  if (typeof error !== 'object' || error === null) {
    return;
  }
  try {
    const code: unknown = Object.getOwnPropertyDescriptor(
      error,
      'sqlCode',
    )?.value;
    if (isSqlErrorCode(code)) {
      return code;
    }
    const icebergCode: unknown = Object.getOwnPropertyDescriptor(
      error,
      'icebergCode',
    )?.value;
    if (icebergCode === 'COMMIT_STATE_UNKNOWN') {
      return icebergCode;
    }
  } catch {
    // An arbitrary thrown value can be a proxy with a throwing trap.
  }
}

export function isInvalidValueError(error: unknown): boolean {
  const code = getSqlErrorCode(error);
  return code === 'INVALID_ARGUMENT' || code === 'NUMERIC_OUT_OF_RANGE';
}

export const sqlLimitUnits = Object.freeze({
  maxRecursionLevel: 'levels',
  maxRecursionRows: 'rows',
  maxCollectedRows: 'rows',
  maxResultRows: 'rows',
  maxAggregateSpillBytes: 'bytes',
  maxJoinSpillBytes: 'bytes',
  maxSortSpillBytes: 'bytes',
  maxWorkingMemoryBytes: 'bytes',
  maxSqlLength: 'UTF-16 code units',
  maxSqlTokens: 'tokens',
  maxScannedRows: 'rows',
  maxStringLength: 'UTF-16 code units',
  maxSequenceLength: 'elements',
}) satisfies Record<keyof SqlLimits, string>;

export type SqlLimitName = keyof SqlLimits;
export type SqlLimitUnit = (typeof sqlLimitUnits)[SqlLimitName];

export class SqlLimitError extends SqlError<'LIMIT_EXCEEDED'> {
  readonly limitName: SqlLimitName;
  readonly unit: SqlLimitUnit;
  readonly limit: number;
  readonly actual: number;
  declare readonly operator?: string;

  constructor(
    limitName: SqlLimitName,
    limit: number,
    actual: number,
    message: string,
    operator?: string,
  ) {
    super('LIMIT_EXCEEDED', message);
    this.name = 'SqlLimitError';
    this.limitName = limitName;
    this.unit = sqlLimitUnits[limitName];
    this.limit = limit;
    this.actual = actual;
    if (operator !== undefined) {
      this.operator = operator;
    }
  }
}

/** Narrow to a measured failure, optionally for specific settings. */
export function isSqlLimitError<Name extends SqlLimitName>(
  error: unknown, name: Name, ...others: Name[]
): error is SqlLimitError & {
  readonly limitName: Name;
  readonly unit: (typeof sqlLimitUnits)[Name];
};
export function isSqlLimitError(
  error: unknown, ...names: SqlLimitName[]
): error is SqlLimitError;
export function isSqlLimitError(
  error: unknown, ...names: SqlLimitName[]
): error is SqlLimitError {
  return error instanceof SqlLimitError &&
    (names.length === 0 || names.includes(error.limitName));
}

/** Match SqlError and optionally narrow its sqlCode. */
export function isSqlError<
  Value extends SqlError['sqlCode'],
>(
  error: unknown, code: Value, ...others: Value[]
): error is SqlError & { readonly sqlCode: Value };
export function isSqlError(
  error: unknown, ...codes: SqlError['sqlCode'][]
): error is SqlError;
export function isSqlError(
  error: unknown, ...codes: SqlError['sqlCode'][]
): error is SqlError {
  if (!(error instanceof SqlError)) {
    return false;
  }
  const failure: SqlError = error;
  return codes.length === 0 || codes.includes(failure.sqlCode);
}
