import { invalidArgument } from 'spark-typescript/sql-core';
import { renderAggregateCall } from './aggregates-to-sql.ts';
import { renderExpression } from './expression-renderer.ts';
import { buildCrossFilter } from './cross-filter.ts';
import { compileFlatSubquery } from './flat-subquery.ts';
import {
  applyEmit,
  compileRead,
  compileWireRead,
  inputField,
  relationMetadata,
} from './relation-inputs.ts';
import type { CompilerContext } from './relation-compiler-types.ts';
import { compileFetch, compileSort } from './relation-ordering.ts';
import { wireRelationNode } from './wire-relation.ts';
import {
  array,
  fieldFromAlias,
  index,
  object,
  projectedColumns,
  quoteIdentifier,
  type CompiledRelation,
  type FunctionMap,
  type FieldSql,
  type SqlRecord,
  unsupported,
} from './plan-utils.ts';

function compileFilter(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const cross = buildCrossFilter(
    node,
    context,
    path,
    compileRelation,
    compileSubstraitWireRelation,
  );
  if (cross) {
    const columns = cross.fields.map(
      (sql, i) => `${sql} AS ${quoteIdentifier(`__st_c${i}`)}`,
    );
    const where = cross.where.length
      ? ` WHERE ${cross.where.map((sql) => `(${sql})`).join(' AND ')}`
      : '';
    return {
      width: columns.length,
      sql: `SELECT ${columns.join(', ')} FROM ${cross.from}${where}`,
    };
  }
  const input = compileRelation(node.input, context, `${path}.input`);
  const alias = context.prefix + 'filter';
  const condition = renderExpression(
    node.condition,
    inputField(input.width, alias),
    context.functions,
    `${path}.condition`,
    context.outerFields,
    compileSubstraitWireRelation,
  );
  return {
    width: input.width,
    sql: `SELECT ${projectedColumns(input.width, alias)}
      FROM (${input.sql}) AS ${quoteIdentifier(alias)}
      WHERE ${condition}`,
  };
}

function compileProject(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const alias = context.prefix + 'project';
  const expressions = array(node.expressions, `${path}.expressions`);
  if (expressions.length === 0) {
    throw invalidArgument(`Substrait ${path}.expressions cannot be empty`);
  }
  const columns = [
    ...Array.from(
      { length: input.width },
      (_, position) =>
        `${fieldFromAlias(alias, position)} AS ${quoteIdentifier(
          `__st_c${position}`,
        )}`,
    ),
    ...expressions.map((expression, position) => {
      const sql = renderExpression(
        expression,
        inputField(input.width, alias),
        context.functions,
        `${path}.expressions[${position}]`,
        context.outerFields,
        compileSubstraitWireRelation,
      );
      return `${sql} AS ${quoteIdentifier(`__st_c${input.width + position}`)}`;
    }),
  ].join(', ');
  return {
    width: input.width + expressions.length,
    sql: `SELECT ${columns} FROM (${input.sql}) AS ${quoteIdentifier(alias)}`,
  };
}

function joinType(value: unknown, path: string): string {
  const types: Readonly<Record<string, string>> = {
    inner: 'INNER',
    left: 'LEFT',
    right: 'RIGHT',
    outer: 'FULL OUTER',
    'left-semi': 'LEFT SEMI',
    'left-anti': 'LEFT ANTI',
  };
  if (typeof value !== 'string' || !types[value]) {
    unsupported(`${path} join type ${String(value)} is not supported`);
  }
  return types[value];
}

function joinedField(
  leftWidth: number,
  width: number,
  leftAlias: string,
  rightAlias: string,
) {
  return (column: number, path: string): string => {
    if (column >= width) {
      throw invalidArgument(
        `Substrait ${path} references field ${column} outside the join input`,
      );
    }
    return column < leftWidth
      ? fieldFromAlias(leftAlias, column)
      : fieldFromAlias(rightAlias, column - leftWidth);
  };
}

function compileJoin(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
  cross: boolean,
): CompiledRelation {
  const left = compileRelation(node.left, context, `${path}.left`);
  const right = compileRelation(node.right, context, `${path}.right`);
  const leftAlias = context.prefix + 'left';
  const rightAlias = context.prefix + 'right';
  const width = left.width + right.width;
  const leftOnly =
    node.joinType === 'left-semi' || node.joinType === 'left-anti';
  const outputWidth = leftOnly ? left.width : width;
  const columns = [
    ...Array.from({ length: left.width }, (_, position) => {
      const field = fieldFromAlias(leftAlias, position);
      const output = quoteIdentifier(`__st_c${position}`);
      return `${field} AS ${output}`;
    }),
    ...Array.from({ length: leftOnly ? 0 : right.width }, (_, position) => {
      const field = fieldFromAlias(rightAlias, position);
      const output = quoteIdentifier(`__st_c${left.width + position}`);
      return `${field} AS ${output}`;
    }),
  ].join(', ');
  const join = cross ? 'CROSS JOIN' : `${joinType(node.joinType, path)} JOIN`;
  const from = `(${left.sql}) AS ${quoteIdentifier(leftAlias)}
    ${join} (${right.sql}) AS ${quoteIdentifier(rightAlias)}`;
  let suffix = '';
  if (!cross) {
    const condition = renderExpression(
      node.condition,
      joinedField(left.width, width, leftAlias, rightAlias),
      context.functions,
      `${path}.condition`,
      context.outerFields,
      compileSubstraitWireRelation,
    );
    suffix = ` ON ${condition}`;
  }
  if (node.postJoinFilter !== undefined && node.postJoinFilter !== null) {
    const postJoinField = leftOnly
      ? inputField(left.width, leftAlias)
      : joinedField(left.width, width, leftAlias, rightAlias);
    const condition = renderExpression(
      node.postJoinFilter,
      postJoinField,
      context.functions,
      `${path}.postJoinFilter`,
      context.outerFields,
      compileSubstraitWireRelation,
    );
    suffix += ` WHERE ${condition}`;
  }
  return {
    width: outputWidth,
    sql: `SELECT ${columns} FROM ${from}${suffix}`,
  };
}

function compileAggregate(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const groupExpressions = array(
    node.groupingExpressions ?? [],
    `${path}.groupingExpressions`,
  );
  const groupings = array(node.groupings ?? [], `${path}.groupings`);
  if (groupings.length > 1) {
    unsupported(`${path} uses multiple grouping sets`);
  }
  const grouping =
    groupings.length === 0 ? [] : array(groupings[0], `${path}.groupings[0]`);
  const alias = context.prefix + 'aggregate';
  const field = inputField(input.width, alias);
  const keys = grouping.map((rawReference, position) => {
    const reference = index(rawReference, `${path}.groupings[0][${position}]`);
    const expression = groupExpressions[reference];
    if (expression === undefined) {
      throw invalidArgument(
        `Substrait ${path} references missing grouping expression ${reference}`,
      );
    }
    return renderExpression(
      expression,
      field,
      context.functions,
      `${path}.groupingExpressions[${reference}]`,
      context.outerFields,
      compileSubstraitWireRelation,
    );
  });
  const measures = array(node.measures, `${path}.measures`);
  if (keys.length === 0 && measures.length === 0) {
    throw invalidArgument(
      `Substrait ${path} must contain a grouping key or measure`,
    );
  }
  const outputs = [
    ...keys.map(
      (expression, position) =>
        `${expression} AS ${quoteIdentifier(`__st_c${position}`)}`,
    ),
    ...measures.map((rawMeasure, position) => {
      const measure = object(rawMeasure, `${path}.measures[${position}]`);
      const fn = object(
        measure.function,
        `${path}.measures[${position}].function`,
      );
      let sql = renderAggregateCall(
        fn,
        field,
        context.functions,
        `${path}.measures[${position}]`,
        context.outerFields,
        compileSubstraitWireRelation,
      );
      if (measure.filter !== undefined && measure.filter !== null) {
        sql += ` FILTER (WHERE ${renderExpression(
          measure.filter,
          field,
          context.functions,
          `${path}.measures[${position}].filter`,
          context.outerFields,
          compileSubstraitWireRelation,
        )})`;
      }
      return `${sql} AS ${quoteIdentifier(`__st_c${keys.length + position}`)}`;
    }),
  ];
  const groupBy = keys.length > 0 ? ` GROUP BY ${keys.join(', ')}` : '';
  return {
    width: outputs.length,
    sql: `SELECT ${outputs.join(', ')}
      FROM (${input.sql}) AS ${quoteIdentifier(alias)}${groupBy}`,
  };
}

function compileSet(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const inputs = array(node.inputs, `${path}.inputs`);
  if (inputs.length < 2) {
    throw invalidArgument(
      `Substrait ${path}.inputs requires at least two relations`,
    );
  }
  const compiled = inputs.map((input, position) =>
    compileRelation(input, context, `${path}.inputs[${position}]`),
  );
  const width = compiled[0]?.width ?? 0;
  if (compiled.some((input) => input.width !== width)) {
    throw invalidArgument(
      `Substrait ${path}.inputs have different column counts`,
    );
  }
  const operator: Readonly<Record<string, string>> = {
    'intersection-multiset': 'INTERSECT',
    'intersection-multiset-all': 'INTERSECT ALL',
    'minus-primary': 'EXCEPT',
    'minus-primary-all': 'EXCEPT ALL',
    'union-all': 'UNION ALL',
    'union-distinct': 'UNION',
  };
  const operation = node.operation;
  const sqlOperator =
    typeof operation === 'string' ? operator[operation] : undefined;
  if (!sqlOperator) {
    unsupported(`set operation ${String(operation)} is not supported`);
  }
  return {
    sql: compiled.map((input) => `(${input.sql})`).join(` ${sqlOperator} `),
    width,
  };
}

function compileRelation(
  rawRelation: unknown,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const node = object(rawRelation, path);
  if (context.active.has(node)) {
    throw invalidArgument(`Substrait ${path} contains a relation cycle`);
  }
  context.active.add(node);
  try {
    if (typeof node.kind !== 'string') {
      throw invalidArgument(`Substrait ${path}.kind must be a string`);
    }
    relationMetadata(node, path);
    const result = compileRelationBody(node, context, path);
    const common =
      node.kind === 'wire:read'
        ? object(node.value, `${path}.value`).common
        : node.common;
    return applyEmit(result, common, path, context.prefix);
  } finally {
    context.active.delete(node);
  }
}

function compileRelationBody(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  switch (node.kind) {
    case 'read':
      return compileRead(node, path);
    case 'wire:read':
      return compileWireRead(node, path);
    case 'filter':
      return compileFilter(node, context, path);
    case 'project':
      return compileProject(node, context, path);
    case 'join':
      return compileJoin(node, context, path, false);
    case 'cross':
      return compileJoin(node, context, path, true);
    case 'aggregate':
      return compileAggregate(node, context, path);
    case 'sort':
      return compileSort(
        node,
        context,
        path,
        compileRelation,
        compileSubstraitWireRelation,
      );
    case 'fetch':
      return compileFetch(
        node,
        context,
        path,
        compileRelation,
      );
    case 'set':
      return compileSet(node, context, path);
    default:
      unsupported(`${path} relation ${String(node.kind)} is not supported`);
  }
}

export function compileSubstraitRelation(
  rawRelation: unknown,
  functions: FunctionMap,
): CompiledRelation {
  return compileRelation(
    rawRelation,
    { functions, active: new Set(), outerFields: [], prefix: '__st_' },
    'root.input',
  );
}

export function compileSubstraitWireRelation(
  relation: unknown,
  functions: FunctionMap,
  outerFields: readonly FieldSql[],
  path: string,
): CompiledRelation {
  const node = wireRelationNode(relation, path);
  const context: CompilerContext = {
    functions,
    active: new Set(),
    outerFields,
    prefix: `__st_sub${outerFields.length}_`,
  };
  return (
    compileFlatSubquery(
      node,
      context,
      path,
      compileRelation,
      compileSubstraitWireRelation,
    ) ?? compileRelation(node, context, path)
  );
}
