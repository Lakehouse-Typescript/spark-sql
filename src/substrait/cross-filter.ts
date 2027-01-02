import { invalidArgument } from 'spark-typescript/sql-core';
import { renderExpression } from './expression-renderer.ts';
import {
  array,
  fieldFromAlias,
  hasMeaningfulValue,
  index,
  object,
  quoteIdentifier,
  string,
  type FieldSql,
  type SqlRecord,
  type WireRelationCompiler,
} from './plan-utils.ts';
import type {
  CompilerContext,
  RelationCompiler,
} from './relation-compiler-types.ts';

interface CrossFilter {
  readonly from: string;
  readonly fields: string[];
  readonly where: string[];
}

function readColumns(leaf: SqlRecord, leafPath: string): string[] {
  const schema = object(leaf.schema, `${leafPath}.schema`);
  let columns = array(schema.fields, `${leafPath}.schema.fields`).map((raw) =>
    string(object(raw, leafPath).name, leafPath),
  );
  if (leaf.common != null) {
    const common = object(leaf.common, `${leafPath}.common`);
    if (common.emitKind != null) {
      const emit = object(common.emitKind, `${leafPath}.common.emitKind`);
      if (emit.case === 'emit') {
        const mapping = array(
          object(emit.value, leafPath).outputMapping,
          leafPath,
        );
        columns = mapping.map(raw => {
          const column = columns[index(raw, leafPath)];
          if (column === undefined) {
            throw invalidArgument('Substrait field index is out of range');
          }
          return column;
        });
      }
    }
  }
  return columns;
}

export function buildCrossFilter(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
  compileRelation: RelationCompiler,
  compileSubquery: WireRelationCompiler,
): CrossFilter | undefined {
  const input = object(node.input, `${path}.input`);
  if (input.kind !== 'cross') {
    return;
  }
  const leaves: SqlRecord[] = [];
  const active = new Set<SqlRecord>();
  const collect = (current: SqlRecord): boolean => {
    if (current.kind !== 'cross') {
      leaves.push(current);
      return true;
    }
    const common =
      current.common == null
        ? undefined
        : object(current.common, `${path}.input.common`);
    const emit =
      common?.emitKind == null
        ? undefined
        : object(common.emitKind, `${path}.input.common.emitKind`);
    if (
      hasMeaningfulValue(current.advancedExtension) ||
      (emit?.case !== undefined && emit.case !== 'direct')
    ) {
      return false;
    }
    if (
      common &&
      Object.entries(common).some(
        ([key, value]) =>
          key !== 'emitKind' &&
          !key.startsWith('$') &&
          hasMeaningfulValue(value),
      )
    ) {
      return false;
    }
    if (active.has(current)) {
      return false;
    }
    active.add(current);
    try {
      return (
        collect(object(current.left, `${path}.input.left`)) &&
        collect(object(current.right, `${path}.input.right`))
      );
    } finally {
      active.delete(current);
    }
  };
  if (!collect(input)) {
    return;
  }

  const sources: string[] = [];
  const fields: string[] = [];
  for (const [i, leaf] of leaves.entries()) {
    const leafPath = `${path}.input.source[${i}]`;
    const relation = compileRelation(leaf, context, leafPath);
    const alias = `${context.prefix}join${i}`;
    if (leaf.kind === 'read') {
      const names = array(leaf.tableNames, `${leafPath}.tableNames`)
        .map((name) => quoteIdentifier(string(name, leafPath)))
        .join('.');
      const columns = readColumns(leaf, leafPath);
      sources.push(`${names} AS ${quoteIdentifier(alias)}`);
      for (const column of columns) {
        fields.push(`${quoteIdentifier(alias)}.${quoteIdentifier(column)}`);
      }
    } else {
      sources.push(`(${relation.sql}) AS ${quoteIdentifier(alias)}`);
      for (let column = 0; column < relation.width; column += 1) {
        fields.push(fieldFromAlias(alias, column));
      }
    }
  }
  const field: FieldSql = (i, fieldPath) => {
    const result = fields[i];
    if (result === undefined) {
      throw invalidArgument(
        `Substrait ${fieldPath} references field ${i} outside the input`,
      );
    }
    return result;
  };
  // Let the SQL planner choose the join order using the registered tables.
  const condition = renderExpression(
    node.condition,
    field,
    context.functions,
    `${path}.condition`,
    context.outerFields,
    compileSubquery,
  );
  return { from: sources.join(' CROSS JOIN '), fields, where: [condition] };
}
