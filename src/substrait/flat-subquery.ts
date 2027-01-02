import { invalidArgument } from 'spark-typescript/sql-core';
import { renderAggregateCall } from './aggregates-to-sql.ts';
import { buildCrossFilter } from './cross-filter.ts';
import { renderExpression } from './expression-renderer.ts';
import {
  array,
  fieldFromAlias,
  hasMeaningfulValue,
  index,
  object,
  quoteIdentifier,
  unsupported,
  type CompiledRelation,
  type FieldSql,
  type SqlRecord,
  type WireRelationCompiler,
} from './plan-utils.ts';
import type {
  CompilerContext,
  RelationCompiler,
} from './relation-compiler-types.ts';
import { relationMetadata } from './relation-inputs.ts';

function fieldFromFields(fields: string[]): FieldSql {
  return (index, path) => {
    const field = fields[index];
    if (field === undefined) {
      throw invalidArgument(
        `Substrait ${path} references field ${index} outside the input`,
      );
    }
    return field;
  };
}

function applyFlatEmit(
  fields: string[],
  rawCommon: unknown,
  path: string,
): string[] {
  if (rawCommon == null) {
    return fields;
  }
  const common = object(rawCommon, `${path}.common`);
  for (const [name, value] of Object.entries(common)) {
    if (
      name !== 'emitKind' &&
      !name.startsWith('$') &&
      hasMeaningfulValue(value)
    ) {
      unsupported(`${path}.common.${name} is not supported`);
    }
  }
  if (!common.emitKind) {
    return fields;
  }
  const emit = object(common.emitKind, `${path}.common.emitKind`);
  if (emit.case === undefined || emit.case === 'direct') {
    return fields;
  }
  if (emit.case !== 'emit') {
    unsupported(`${path} uses an unknown output mapping`);
  }
  const mapping = array(
    object(emit.value, `${path}.common.emit`).outputMapping,
    `${path}.common.emit.outputMapping`,
  );
  if (!mapping.length) {
    unsupported(`${path} uses an empty output mapping`);
  }
  const field = fieldFromFields(fields);
  return mapping.map((raw, i) =>
    field(index(raw, `${path}.common.emit.outputMapping[${i}]`), path),
  );
}

function compileFlatAggregate(
  node: SqlRecord,
  field: FieldSql,
  context: CompilerContext,
  path: string,
  compileSubquery: WireRelationCompiler,
): { keys: string[]; measures: string[] } {
  const expressions = array(
    node.groupingExpressions,
    `${path}.groupingExpressions`,
  );
  const groupings = array(node.groupings, `${path}.groupings`);
  if (groupings.length > 1) {
    unsupported(`${path} uses multiple grouping sets`);
  }
  const grouping = groupings.length
    ? array(groupings[0], `${path}.groupings[0]`)
    : [];
  const keys = grouping.map((raw, i) => {
    const reference = index(raw, `${path}.groupings[0][${i}]`);
    if (expressions[reference] === undefined) {
      throw invalidArgument(
        `Substrait ${path} references missing grouping expression ${reference}`,
      );
    }
    return renderExpression(
      expressions[reference],
      field,
      context.functions,
      `${path}.groupingExpressions[${reference}]`,
      context.outerFields,
      compileSubquery,
    );
  });
  const measures = array(node.measures, `${path}.measures`).map((raw, i) => {
    const measure = object(raw, `${path}.measures[${i}]`);
    const fn = object(measure.function, `${path}.measures[${i}].function`);
    let sql = renderAggregateCall(
      fn,
      field,
      context.functions,
      `${path}.measures[${i}]`,
      context.outerFields,
      compileSubquery,
    );
    if (measure.filter != null) {
      const filter = renderExpression(
        measure.filter,
        field,
        context.functions,
        `${path}.measures[${i}].filter`,
        context.outerFields,
        compileSubquery,
      );
      sql += ` FILTER (WHERE ${filter})`;
    }
    return sql;
  });
  if (!keys.length && !measures.length) {
    throw invalidArgument(
      `Substrait ${path} must contain a grouping key or measure`,
    );
  }
  return { keys, measures };
}

function flatSubqueryInput(node: SqlRecord): boolean {
  if (node.kind === 'wire:read') {
    return true;
  }
  if (node.kind === 'cross') {
    return flatCrossInput(node);
  }
  if (
    node.kind !== 'filter' &&
    node.kind !== 'project' &&
    node.kind !== 'aggregate'
  ) {
    return false;
  }
  if (
    node.kind === 'aggregate' &&
    hasAggregateInput(object(node.input, 'subquery.input'))
  ) {
    return false;
  }
  return flatSubqueryInput(object(node.input, 'subquery.input'));
}

function flatCrossInput(node: SqlRecord): boolean {
  if (node.kind === 'wire:read') {
    return true;
  }
  if (node.kind !== 'cross') {
    return false;
  }
  return (
    flatCrossInput(object(node.left, 'subquery.left')) &&
    flatCrossInput(object(node.right, 'subquery.right'))
  );
}

function hasAggregateInput(node: SqlRecord): boolean {
  if (node.kind === 'aggregate') {
    return true;
  }
  if (node.kind === 'filter' || node.kind === 'project') {
    return hasAggregateInput(object(node.input, 'subquery.input'));
  }
  return false;
}

export function compileFlatSubquery(
  node: SqlRecord,
  context: CompilerContext,
  path: string,
  compileRelation: RelationCompiler,
  compileSubquery: WireRelationCompiler,
): CompiledRelation | undefined {
  if (!flatSubqueryInput(node)) {
    return;
  }
  const alias = context.prefix + 'scan';
  const predicates: string[] = [];
  const having: string[] = [];
  let keys: string[] = [];
  let aggregated = false;
  let source = '';
  const visit = (current: SqlRecord, currentPath: string): string[] => {
    relationMetadata(current, currentPath);
    if (current.kind === 'wire:read' || current.kind === 'cross') {
      const input = compileRelation(current, context, currentPath);
      source = `(${input.sql}) AS ${quoteIdentifier(alias)}`;
      return Array.from({ length: input.width }, (_, i) =>
        fieldFromAlias(alias, i),
      );
    }
    const cross =
      current.kind === 'filter'
        ? buildCrossFilter(
            current,
            context,
            currentPath,
            compileRelation,
            compileSubquery,
          )
        : undefined;
    let fields: string[];
    if (cross) {
      source = cross.from;
      fields = cross.fields;
      for (const condition of cross.where) {
        predicates.push(condition);
      }
    } else {
      fields = visit(
        object(current.input, `${currentPath}.input`),
        `${currentPath}.input`,
      );
    }
    const field = fieldFromFields(fields);
    if (current.kind === 'filter' && !cross) {
      const condition = renderExpression(
        current.condition,
        field,
        context.functions,
        `${currentPath}.condition`,
        context.outerFields,
        compileSubquery,
      );
      (aggregated ? having : predicates).push(condition);
    } else if (current.kind === 'project') {
      const expressions = array(
        current.expressions,
        `${currentPath}.expressions`,
      );
      if (!expressions.length) {
        throw invalidArgument(
          `Substrait ${currentPath}.expressions cannot be empty`,
        );
      }
      fields = [
        ...fields,
        ...expressions.map((expr, i) =>
          renderExpression(
            expr,
            field,
            context.functions,
            `${currentPath}.expressions[${i}]`,
            context.outerFields,
            compileSubquery,
          ),
        ),
      ];
    } else if (current.kind === 'aggregate') {
      const aggregate = compileFlatAggregate(
        current,
        field,
        context,
        currentPath,
        compileSubquery,
      );
      keys = aggregate.keys;
      fields = [...keys, ...aggregate.measures];
      aggregated = true;
    }
    fields = applyFlatEmit(fields, current.common, currentPath);
    return fields;
  };
  const fields = visit(node, path);
  const columns = fields.map(
    (field, i) => `${field} AS ${quoteIdentifier(`__st_c${i}`)}`,
  );
  const where = predicates.length
    ? ` WHERE ${predicates.map((predicate) => `(${predicate})`).join(' AND ')}`
    : '';
  const group = keys.length ? ` GROUP BY ${keys.join(', ')}` : '';
  const post = having.length
    ? ` HAVING ${having.map((predicate) => `(${predicate})`).join(' AND ')}`
    : '';
  return {
    width: fields.length,
    sql: `SELECT ${columns.join(', ')} FROM ${source}${where}${group}${post}`,
  };
}
