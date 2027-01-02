import { invalidArgument } from 'spark-typescript/sql-core';
import { renderExpression } from './expression-renderer.ts';
import {
  array,
  object,
  projectedColumns,
  quoteIdentifier,
  unsupported,
  type CompiledRelation,
  type SqlRecord,
  type WireRelationCompiler,
} from './plan-utils.ts';
import type {
  CompilerContext,
  RelationCompiler,
} from './relation-compiler-types.ts';
import { inputField } from './relation-inputs.ts';

export function compileSort(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
  compileRelation: RelationCompiler,
  compileSubquery: WireRelationCompiler,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const alias = context.prefix + 'sort';
  const sorts = array(node.sorts, `${path}.sorts`).map((rawSort, position) => {
    const sortField = object(rawSort, `${path}.sorts[${position}]`);
    const expression = renderExpression(
      sortField.expression,
      inputField(input.width, alias),
      context.functions,
      `${path}.sorts[${position}].expression`,
      context.outerFields,
      compileSubquery,
    );
    const ordering: Readonly<Record<string, string>> = {
      'ascending-null-first': 'ASC NULLS FIRST',
      'ascending-null-last': 'ASC NULLS LAST',
      'descending-null-first': 'DESC NULLS FIRST',
      'descending-null-last': 'DESC NULLS LAST',
      unspecified: 'ASC NULLS FIRST',
    };
    const direction = sortField.direction;
    const order =
      typeof direction === 'string' ? ordering[direction] : undefined;
    if (!order) {
      unsupported(`sort direction ${String(direction)} is not supported`);
    }
    return `${expression} ${order}`;
  });
  const suffix = sorts.length > 0 ? ` ORDER BY ${sorts.join(', ')}` : '';
  return {
    width: input.width,
    sql: `SELECT ${projectedColumns(input.width, alias)}
      FROM (${input.sql}) AS ${quoteIdentifier(alias)}${suffix}`,
  };
}

function renderLimit(
  value: unknown,
  path: string,
  nullFallback: string | undefined,
): string | undefined {
  const expression = object(value, path);
  if (expression.kind === 'literal' && expression.literalType === 'null') {
    return nullFallback;
  }
  if (expression.kind !== 'literal') {
    unsupported(`${path} must be an integer literal`);
  }
  const type = expression.literalType;
  if (type !== 'i8' && type !== 'i16' && type !== 'i32' && type !== 'i64') {
    throw invalidArgument(`Substrait ${path} must be an integer literal`);
  }
  let rendered: string | undefined;
  if (typeof expression.value === 'bigint') {
    rendered = expression.value.toString();
  } else if (
    typeof expression.value === 'number' &&
    Number.isSafeInteger(expression.value)
  ) {
    rendered = String(expression.value);
  }
  if (rendered === undefined) {
    throw invalidArgument(`Substrait ${path} has an invalid integer literal`);
  }
  if (BigInt(rendered) < 0n) {
    throw invalidArgument(`Substrait ${path} cannot be negative`);
  }
  return rendered;
}

export function compileFetch(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
  compileRelation: RelationCompiler,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const count =
    node.count === undefined || node.count === null
      ? undefined
      : renderLimit(node.count, `${path}.count`, undefined);
  const offset =
    node.offset === undefined || node.offset === null
      ? undefined
      : renderLimit(node.offset, `${path}.offset`, '0');
  if (count === undefined && (offset === undefined || offset === '0')) {
    return input;
  }
  const alias = context.prefix + 'fetch';
  let suffix: string;
  if (count === undefined) {
    suffix = ` LIMIT ALL OFFSET ${offset}`;
  } else if (offset === undefined) {
    suffix = ` LIMIT ${count}`;
  } else {
    suffix = ` LIMIT ${count} OFFSET ${offset}`;
  }
  return {
    width: input.width,
    sql: `SELECT ${projectedColumns(input.width, alias)}
      FROM (${input.sql}) AS ${quoteIdentifier(alias)}${suffix}`,
  };
}
