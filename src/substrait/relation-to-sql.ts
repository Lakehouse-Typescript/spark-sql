import { invalidArgument } from '../shared/errors.ts';
import { renderAggregateCall } from './aggregates-to-sql.ts';
import { renderExpression } from './expressions-to-sql.ts';
import {
  array,
  fieldFromAlias,
  hasMeaningfulValue,
  index,
  object,
  projectedColumns,
  quoteIdentifier,
  string,
  type CompiledRelation,
  type FunctionMap,
  type SqlRecord,
  unsupported,
} from './plan-utils.ts';

interface CompilerContext {
  readonly functions: FunctionMap;
  readonly active: Set<object>;
}

function relationMetadata(node: SqlRecord, path: string): void {
  if (hasMeaningfulValue(node.advancedExtension)) {
    unsupported(`${path}.advancedExtension is not supported`);
  }
  if (hasMeaningfulValue(node.common)) {
    unsupported(`${path}.common metadata is not supported`);
  }
}

function inputField(width: number, alias: string) {
  return (column: number, path: string): string => {
    if (column >= width) {
      throw invalidArgument(
        `Substrait ${path} references field ${column} outside the input`,
      );
    }
    return fieldFromAlias(alias, column);
  };
}

function compileRead(node: SqlRecord, path: string): CompiledRelation {
  const names = array(node.tableNames, `${path}.tableNames`).map(
    (part, position) => string(part, `${path}.tableNames[${position}]`),
  );
  if (names.length === 0) {
    throw invalidArgument(`Substrait ${path}.tableNames cannot be empty`);
  }
  if (hasMeaningfulValue(node.tableAdvancedExtension)) {
    unsupported(`${path}.tableAdvancedExtension is not supported`);
  }
  const schema = object(node.schema, `${path}.schema`);
  const fields = array(schema.fields, `${path}.schema.fields`).map(
    (rawField, position) => {
      const fieldPath = `${path}.schema.fields[${position}]`;
      const schemaField = object(rawField, fieldPath);
      return string(schemaField.name, `${fieldPath}.name`);
    },
  );
  if (fields.length === 0) {
    throw invalidArgument(`Substrait ${path}.schema.fields cannot be empty`);
  }
  const source = '__st_source';
  const columns = fields.map((name, position) => {
    const field = `${quoteIdentifier(source)}.${quoteIdentifier(name)}`;
    const output = quoteIdentifier(`__st_c${position}`);
    return `${field} AS ${output}`;
  }).join(', ');
  const table = names.map(quoteIdentifier).join('.');
  return {
    width: fields.length,
    sql: `SELECT ${columns}
      FROM ${table} AS ${quoteIdentifier(source)}`,
  };
}

function compileFilter(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const alias = '__st_filter';
  const condition = renderExpression(
    node.condition,
    inputField(input.width, alias),
    context.functions,
    `${path}.condition`,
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
  const alias = '__st_project';
  const expressions = array(node.expressions, `${path}.expressions`);
  if (expressions.length === 0) {
    throw invalidArgument(`Substrait ${path}.expressions cannot be empty`);
  }
  const columns = [
    ...Array.from({ length: input.width }, (_, position) =>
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
      );
      return `${sql} AS ${quoteIdentifier(
        `__st_c${input.width + position}`,
      )}`;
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
  const leftAlias = '__st_left';
  const rightAlias = '__st_right';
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
    node.groupingExpressions ?? [], `${path}.groupingExpressions`,
  );
  const groupings = array(node.groupings ?? [], `${path}.groupings`);
  if (groupings.length > 1) {
    unsupported(`${path} uses multiple grouping sets`);
  }
  const grouping = groupings.length === 0
    ? [] : array(groupings[0], `${path}.groupings[0]`);
  const alias = '__st_aggregate';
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
    );
  });
  const measures = array(node.measures, `${path}.measures`);
  if (keys.length === 0 && measures.length === 0) {
    throw invalidArgument(
      `Substrait ${path} must contain a grouping key or measure`,
    );
  }
  const outputs = [
    ...keys.map((expression, position) =>
      `${expression} AS ${quoteIdentifier(`__st_c${position}`)}`,
    ),
    ...measures.map((rawMeasure, position) => {
      const measure = object(rawMeasure, `${path}.measures[${position}]`);
      const fn = object(
        measure.function, `${path}.measures[${position}].function`,
      );
      let sql = renderAggregateCall(
        fn,
        field,
        context.functions,
        `${path}.measures[${position}]`,
      );
      if (measure.filter !== undefined && measure.filter !== null) {
        sql += ` FILTER (WHERE ${renderExpression(
          measure.filter,
          field,
          context.functions,
          `${path}.measures[${position}].filter`,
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

function compileSort(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const alias = '__st_sort';
  const sorts = array(node.sorts, `${path}.sorts`).map((rawSort, position) => {
    const sortField = object(rawSort, `${path}.sorts[${position}]`);
    const expression = renderExpression(
      sortField.expression,
      inputField(input.width, alias),
      context.functions,
      `${path}.sorts[${position}].expression`,
    );
    const ordering: Readonly<Record<string, string>> = {
      'ascending-null-first': 'ASC NULLS FIRST',
      'ascending-null-last': 'ASC NULLS LAST',
      'descending-null-first': 'DESC NULLS FIRST',
      'descending-null-last': 'DESC NULLS LAST',
      unspecified: 'ASC NULLS FIRST',
    };
    const direction = sortField.direction;
    const order = typeof direction === 'string'
      ? ordering[direction] : undefined;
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

function compileFetch(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
): CompiledRelation {
  const input = compileRelation(node.input, context, `${path}.input`);
  const count = node.count === undefined || node.count === null
    ? undefined : renderLimit(node.count, `${path}.count`, undefined);
  const offset = node.offset === undefined || node.offset === null
    ? undefined : renderLimit(node.offset, `${path}.offset`, '0');
  if (count === undefined && (offset === undefined || offset === '0')) {
    return input;
  }
  const alias = '__st_fetch';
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
  const sqlOperator = typeof operation === 'string'
    ? operator[operation] : undefined;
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
    switch (node.kind) {
      case 'read': return compileRead(node, path);
      case 'filter': return compileFilter(node, context, path);
      case 'project': return compileProject(node, context, path);
      case 'join': return compileJoin(node, context, path, false);
      case 'cross': return compileJoin(node, context, path, true);
      case 'aggregate': return compileAggregate(node, context, path);
      case 'sort': return compileSort(node, context, path);
      case 'fetch': return compileFetch(node, context, path);
      case 'set': return compileSet(node, context, path);
      default: unsupported(`${path} relation ${node.kind} is not supported`);
    }
  } finally {
    context.active.delete(node);
  }
}

export function compileSubstraitRelation(
  rawRelation: unknown,
  functions: FunctionMap,
): CompiledRelation {
  return compileRelation(
    rawRelation, { functions, active: new Set() }, 'root.input',
  );
}
