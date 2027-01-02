import { invalidArgument, SqlError } from 'spark-typescript/sql-core';

/** Top-level structure accepted by SqlSession.querySubstrait. */
export interface SubstraitPlanLike {
  readonly version?: unknown;
  readonly relations: readonly unknown[];
  readonly extensionUrns?: readonly unknown[] | undefined;
  readonly extensions?: readonly unknown[] | undefined;
  readonly advancedExtensions?: unknown;
  readonly expectedTypeUrls?: readonly unknown[] | undefined;
  readonly parameterBindings?: readonly unknown[] | undefined;
  readonly typeAliases?: readonly unknown[] | undefined;
  readonly executionBehavior?: unknown;
  readonly namedLambdas?: readonly unknown[] | undefined;
}

export interface CompiledRelation {
  readonly sql: string;
  readonly width: number;
}

export interface ExtensionFunction {
  readonly name: string;
  readonly urn: string;
  readonly dataFusion?: true;
}

export type FieldSql = (index: number, path: string) => string;
export type FunctionMap = ReadonlyMap<number, ExtensionFunction>;
export type WireRelationCompiler = (
  relation: unknown,
  functions: FunctionMap,
  outerFields: readonly FieldSql[],
  path: string,
) => CompiledRelation;
export type SqlRecord = Record<string, unknown>;

function isSqlRecord(value: unknown): value is SqlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function object(value: unknown, path: string): SqlRecord {
  if (!isSqlRecord(value)) {
    throw invalidArgument(`Substrait ${path} must be an object`);
  }
  return value;
}

export function array(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw invalidArgument(`Substrait ${path} must be an array`);
  }
  return value;
}

export function string(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidArgument(`Substrait ${path} must be a non-empty string`);
  }
  return value;
}

export function index(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidArgument(`Substrait ${path} must be a non-negative integer`);
  }
  return value;
}

export function unsupported(message: string): never {
  throw new SqlError('UNSUPPORTED_FEATURE', `Substrait plan: ${message}`);
}

export function quoteIdentifier(value: string): string {
  return `\`${value.replaceAll('`', '``')}\``;
}

export function hasMeaningfulValue(value: unknown): boolean {
  if (
    value === undefined ||
    value === null ||
    value === false ||
    value === 0 ||
    value === ''
  ) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (!isSqlRecord(value)) {
    return true;
  }
  return Object.entries(value).some(
    ([key, child]) => !key.startsWith('$') && hasMeaningfulValue(child),
  );
}

export function fieldFromAlias(alias: string, position: number): string {
  return `${quoteIdentifier(alias)}.${quoteIdentifier(`__st_c${position}`)}`;
}

export function projectedColumns(width: number, alias: string): string {
  return Array.from(
    { length: width },
    (_, position) =>
      `${fieldFromAlias(alias, position)} AS ${quoteIdentifier(
        `__st_c${position}`,
      )}`,
  ).join(', ');
}
