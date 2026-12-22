import {
  array,
  index,
  object,
  unsupported,
  type SqlRecord,
} from './plan-utils.ts';

function expression(value: unknown) {
  return { kind: 'proto', value };
}

function literal(value: unknown, path: string) {
  const node = object(value, path);
  const rex = object(node.rexType, `${path}.rexType`);
  if (rex.case !== 'literal') {
    unsupported(`${path} must be an integer literal`);
  }
  const literal = object(
    object(rex.value, path).literalType,
    `${path}.literalType`,
  );
  return { kind: 'literal', literalType: literal.case, value: literal.value };
}

function sortFields(node: SqlRecord, path: string) {
  const directions: Readonly<Record<number, string>> = {
    0: 'unspecified',
    1: 'ascending-null-first',
    2: 'ascending-null-last',
    3: 'descending-null-first',
    4: 'descending-null-last',
  };
  const sorts = array(node.sorts, `${path}.sorts`).map((rawSort, position) => {
    const sort = object(rawSort, `${path}.sorts[${position}]`);
    const kind = object(sort.sortKind, `${path}.sortKind`);
    const direction =
      kind.case === 'direction' && directions[index(kind.value, path)];
    if (!direction) {
      unsupported(`${path} uses an unsupported sort direction`);
    }
    return { expression: expression(sort.expr), direction };
  });
  return sorts;
}

function aggregateFields(node: SqlRecord, path: string) {
  const expressions = array(
    node.groupingExpressions ?? [],
    `${path}.groupingExpressions`,
  ).map(expression);
  const groupings = array(node.groupings ?? [], `${path}.groupings`).map(
    (rawGrouping, position) => {
      const grouping = object(rawGrouping, `${path}.groupings[${position}]`);
      const references = array(
        grouping.expressionReferences ?? [],
        `${path}.expressionReferences`,
      );
      if (references.length) {
        return [...references];
      }
      return array(
        grouping.groupingExpressions ?? [],
        `${path}.groupingExpressions`,
      ).map((value) => {
        const reference = expressions.length;
        expressions.push(expression(value));
        return reference;
      });
    },
  );
  const measures = array(node.measures ?? [], `${path}.measures`).map(
    (rawMeasure) => {
      const measure = object(rawMeasure, `${path}.measure`);
      return {
        function: measure.measure,
        filter: measure.filter == null ? undefined : expression(measure.filter),
      };
    },
  );
  return { groupings, groupingExpressions: expressions, measures };
}

export function wireRelationNode(
  raw: unknown,
  path: string,
  depth = 0,
): SqlRecord {
  if (depth > 512) {
    unsupported(`${path} exceeds the relation depth limit`);
  }
  const relation = object(raw, path);
  const type = object(relation.relType, `${path}.relType`);
  const node = object(type.value, `${path}.value`);
  const options = {
    common: node.common,
    advancedExtension: node.advancedExtension,
  };
  const child = (value: unknown, name: string) =>
    wireRelationNode(value, `${path}.${name}`, depth + 1);
  switch (type.case) {
    case 'read':
      return { kind: 'wire:read', value: node };
    case 'filter':
      return {
        kind: 'filter',
        input: child(node.input, 'input'),
        condition: expression(node.condition),
        ...options,
      };
    case 'project':
      return {
        kind: 'project',
        input: child(node.input, 'input'),
        expressions: array(node.expressions, `${path}.expressions`).map(
          expression,
        ),
        ...options,
      };
    case 'fetch':
      return {
        kind: 'fetch',
        input: child(node.input, 'input'),
        offset:
          node.offsetExpr == null
            ? undefined
            : literal(node.offsetExpr, `${path}.offset`),
        count:
          node.countExpr == null
            ? undefined
            : literal(node.countExpr, `${path}.count`),
        ...options,
      };
    case 'join': {
      const types: Readonly<Record<number, string>> = {
        1: 'inner',
        2: 'outer',
        3: 'left',
        4: 'right',
        5: 'left-semi',
        6: 'left-anti',
      };
      const joinType = types[index(node.type, `${path}.type`)];
      if (!joinType) {
        unsupported(`${path} uses an unsupported join type`);
      }
      return {
        kind: 'join',
        left: child(node.left, 'left'),
        right: child(node.right, 'right'),
        joinType,
        condition: expression(node.expression),
        postJoinFilter:
          node.postJoinFilter == null
            ? undefined
            : expression(node.postJoinFilter),
        ...options,
      };
    }
    case 'cross':
      return {
        kind: 'cross',
        left: child(node.left, 'left'),
        right: child(node.right, 'right'),
        ...options,
      };
    case 'sort':
      return {
        kind: 'sort',
        input: child(node.input, 'input'),
        sorts: sortFields(node, path),
        ...options,
      };
    case 'aggregate':
      return {
        kind: 'aggregate',
        input: child(node.input, 'input'),
        ...aggregateFields(node, path),
        ...options,
      };
    default:
      unsupported(`${path} uses unsupported relation ${String(type.case)}`);
  }
}
