import type {
  Expr,
  ExprCall,
  Pivot,
  SelectFromStatement,
} from '../parser/ast.ts';
import { expressionReferences } from '../parser/expression-children.ts';
import {
  columnAccess,
  compileExpression,
  expressionType,
  isConstant,
} from '../expression/expression.ts';
import type { ScopeColumn } from '../expression/expression.ts';
import { aggregateName } from '../query/aggregate/aggregate-functions.ts';
import { expandColumns } from '../query/select/select.ts';
import { invalidArgument, SqlError } from '../shared/errors.ts';
import { requireValue } from '../shared/require-value.ts';
import { sqlString } from '../values/values.ts';
import type { SqlRow } from '../values/values.ts';

function and(left: Expr, right: Expr): Expr {
  return { type: 'binary', op: 'AND', left, right };
}

function pivotCondition(
  keys: readonly Expr[],
  values: readonly Expr[],
): Expr {
  const conditions = keys.map((left, index): Expr => ({
    type: 'binary',
    op: 'IS NOT DISTINCT FROM',
    left,
    right: requireValue(values[index], 'Missing PIVOT value'),
  }));
  if (!conditions.length) {throw invalidArgument('PIVOT requires keys');}
  return conditions.reduce(and);
}

function rewriteComposite(
  current: Expr,
  rewrite: (expression: Expr) => Expr,
): Expr | undefined {
  switch (current.type) {
    case 'case':
      return {
        ...current,
        ...(current.value && { value: rewrite(current.value) }),
        whens: current.whens.map(({ when, value }) => ({
          when: rewrite(when),
          value: rewrite(value),
        })),
        ...(current.else && { else: rewrite(current.else) }),
      };
    case 'ternary':
      return {
        ...current,
        value: rewrite(current.value),
        lo: rewrite(current.lo),
        hi: rewrite(current.hi),
      };
    case 'field':
      return { ...current, value: rewrite(current.value) };
    case 'subscript':
      return {
        ...current,
        value: rewrite(current.value),
        index: rewrite(current.index),
      };
    case 'extract':
      return { ...current, from: rewrite(current.from) };
    case 'substring':
      return {
        ...current,
        value: rewrite(current.value),
        ...(current.from && { from: rewrite(current.from) }),
        ...(current.for && { for: rewrite(current.for) }),
      };
    case 'list':
      return { ...current, expressions: current.expressions.map(rewrite) };
    default:
      return undefined;
  }
}

function filteredAggregate(
  expression: Expr,
  condition: Expr,
): { expression: Expr; count: number } {
  let count = 0;
  function rewrite(current: Expr): Expr {
    if (
      current.type === 'call' &&
      aggregateName(current.function.name) &&
      !current.over
    ) {
      count++;
      return {
        ...current,
        filter: current.filter ? and(condition, current.filter) : condition,
      };
    }
    const composite = rewriteComposite(current, rewrite);
    if (composite) {
      return composite;
    }
    switch (current.type) {
      case 'call':
        if (current.over || current.filter) {
          break;
        }
        return { ...current, args: current.args.map(rewrite) };
      case 'binary':
        return {
          ...current,
          left: rewrite(current.left),
          right: rewrite(current.right),
          ...(current.escape && { escape: rewrite(current.escape) }),
        };
      case 'unary':
      case 'cast':
        return { ...current, operand: rewrite(current.operand) };
      case 'integer':
      case 'double':
      case 'numeric':
      case 'string':
      case 'boolean':
      case 'null':
      case 'interval':
      case 'parameter':
        return current;
    }
    throw invalidArgument(
      'PIVOT aggregate expressions cannot reference columns ' +
      'outside an aggregate',
    );
  }
  return { expression: rewrite(expression), count };
}

function expressionName(expression: Expr): string {
  switch (expression.type) {
    case 'ref':
      return expression.name === '*' ? '1' : expression.name;
    case 'integer':
    case 'double':
    case 'numeric':
      return expression.value;
    case 'string':
      return `'${expression.value.replaceAll("'", "''")}'`;
    case 'boolean':
      return String(expression.value);
    case 'null':
      return 'NULL';
    case 'call': {
      const args = expression.args.map(expressionName).join(', ');
      return `${expression.function.name}(${args})`;
    }
    case 'binary': {
      const left = expressionName(expression.left);
      const right = expressionName(expression.right);
      return `(${left} ${expression.op} ${right})`;
    }
    case 'unary':
      return `${expression.op} ${expressionName(expression.operand)}`;
    default:
      throw invalidArgument(
        'Use an alias for this PIVOT aggregate expression',
      );
  }
}

function valueName(expressions: readonly Expr[], parameters: SqlRow): string {
  const context = { columns: [], parameters };
  return expressions
    .map((expression) => {
      if (!isConstant(expression, context)) {
        throw invalidArgument('PIVOT values must be constant expressions');
      }
      const value = compileExpression(expression, context)([]);
      return value === null ? 'null' : sqlString(value);
    })
    .join('_');
}

export function lowerPivot(
  pivot: Pivot,
  columns: readonly ScopeColumn[],
  parameters: SqlRow,
): SelectFromStatement {
  const context = { columns, parameters };
  const used = new Set<number>();
  for (const expression of [
    ...pivot.keys,
    ...pivot.aggregates.map(({ expr }) => expr),
  ]) {
    for (const reference of expressionReferences(expression)) {
      if (reference.name !== '*') {
        used.add(columnAccess(columns, reference).index);
      }
    }
  }
  const grouping = expandColumns(
    [{ expr: { type: 'ref', name: '*' } }],
    columns,
  )
    .flatMap(({ expr, sourceSlot }) => {
      if (sourceSlot === undefined || used.has(sourceSlot)) {return [];}
      const column = requireValue(columns[sourceSlot], 'Missing PIVOT column');
      return [{ expr, alias: { name: column.name } }];
    });
  const aggregates = pivot.aggregates.map(({ expr, alias, aliases }) => {
    if (aliases) {
      throw invalidArgument('PIVOT aggregates require a single alias');
    }
    return { expr, alias };
  });
  const output: SelectFromStatement['columns'] = [];
  for (const value of pivot.values) {
    const defaultName = valueName(value.expressions, parameters);
    const name = value.alias?.name ?? defaultName;
    const condition = pivotCondition(pivot.keys, value.expressions);
    for (const aggregate of aggregates) {
      const filtered = filteredAggregate(aggregate.expr, condition);
      if (!filtered.count) {
        throw invalidArgument('PIVOT requires an aggregate expression');
      }
      const type = expressionType(aggregate.expr, context);
      const count: ExprCall = {
        type: 'call',
        function: { name: 'count' },
        args: [{ type: 'ref', name: '*' }],
        filter: condition,
      };
      const expression: Expr =
        type === 'list' || type === 'map'
          ? filtered.expression
          : {
              type: 'case',
              whens: [
                {
                  when: {
                    type: 'binary',
                    op: '>',
                    left: count,
                    right: { type: 'integer', value: '0' },
                  },
                  value: filtered.expression,
                },
              ],
            };
      let outputName = name;
      if (aggregates.length > 1) {
        const aggregateName =
          aggregate.alias?.name ?? expressionName(aggregate.expr);
        outputName = `${name}_${aggregateName}`;
      }
      output.push({ expr: expression, alias: { name: outputName } });
    }
  }
  if (!pivot.keys.length || !pivot.values.length || !aggregates.length) {
    throw new SqlError(
      'INVALID_ARGUMENT',
      'PIVOT requires aggregates, keys and values',
    );
  }
  return {
    type: 'select',
    columns: [...grouping, ...output],
    ...(grouping.length && {
      groupBy: { items: grouping.map(({ expr }) => expr) },
    }),
  };
}
