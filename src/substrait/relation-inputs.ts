import { invalidArgument } from 'spark-typescript/sql-core';
import {
  array,
  fieldFromAlias,
  hasMeaningfulValue,
  index,
  object,
  quoteIdentifier,
  string,
  unsupported,
  type CompiledRelation,
  type SqlRecord,
} from './plan-utils.ts';

export function relationMetadata(node: SqlRecord, path: string): void {
  if (hasMeaningfulValue(node.advancedExtension)) {
    unsupported(`${path}.advancedExtension is not supported`);
  }
}

export function applyEmit(
  relation: CompiledRelation,
  common: unknown,
  path: string,
  prefix: string,
): CompiledRelation {
  if (common === undefined || common === null) {
    return relation;
  }
  const metadata = object(common, `${path}.common`);
  for (const [name, value] of Object.entries(metadata)) {
    if (
      name !== 'emitKind' &&
      !name.startsWith('$') &&
      hasMeaningfulValue(value)
    ) {
      unsupported(`${path}.common.${name} is not supported`);
    }
  }
  if (!metadata.emitKind) {
    return relation;
  }
  const emit = object(metadata.emitKind, `${path}.common.emitKind`);
  if (emit.case === undefined || emit.case === 'direct') {
    return relation;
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
  const alias = prefix + 'emit';
  const field = inputField(relation.width, alias);
  const columns = mapping
    .map((raw, position) => {
      const ordinal = index(
        raw,
        `${path}.common.emit.outputMapping[${position}]`,
      );
      const name = quoteIdentifier(`__st_c${position}`);
      return `${field(ordinal, path)} AS ${name}`;
    })
    .join(', ');
  return {
    width: mapping.length,
    sql:
      `SELECT ${columns} FROM (${relation.sql}) ` +
      `AS ${quoteIdentifier(alias)}`,
  };
}

export function inputField(width: number, alias: string) {
  return (column: number, path: string): string => {
    if (column >= width) {
      throw invalidArgument(
        `Substrait ${path} references field ${column} outside the input`,
      );
    }
    return fieldFromAlias(alias, column);
  };
}

export function compileRead(node: SqlRecord, path: string): CompiledRelation {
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
  const columns = fields
    .map((name, position) => {
      const field = `${quoteIdentifier(source)}.${quoteIdentifier(name)}`;
      const output = quoteIdentifier(`__st_c${position}`);
      return `${field} AS ${output}`;
    })
    .join(', ');
  const table = names.map(quoteIdentifier).join('.');
  return {
    width: fields.length,
    sql: `SELECT ${columns}
      FROM ${table} AS ${quoteIdentifier(source)}`,
  };
}

export function compileWireRead(
  node: SqlRecord,
  path: string,
): CompiledRelation {
  const read = object(node.value, `${path}.value`);
  const table = object(read.readType, `${path}.readType`);
  if (
    table.case !== 'namedTable' ||
    hasMeaningfulValue(read.filter) ||
    hasMeaningfulValue(read.bestEffortFilter) ||
    hasMeaningfulValue(read.advancedExtension)
  ) {
    unsupported(`${path} uses an unsupported read type or filter`);
  }
  const named = object(table.value, `${path}.namedTable`);
  const schema = object(read.baseSchema, `${path}.baseSchema`);
  const names = array(schema.names, `${path}.baseSchema.names`);
  const struct = object(schema.struct, `${path}.baseSchema.struct`);
  const types = array(struct.types, `${path}.baseSchema.struct.types`);
  if (names.length !== types.length) {
    unsupported(`${path} uses nested read fields`);
  }
  let fields = names.map((name, position) => ({
    name: string(name, `${path}.names[${position}]`),
  }));
  if (read.projection) {
    const projection = object(read.projection, `${path}.projection`);
    const selection = object(projection.select, `${path}.projection.select`);
    fields = array(selection.structItems, `${path}.projection.structItems`).map(
      (item, position) => {
        const entry = object(
          item,
          `${path}.projection.structItems[${position}]`,
        );
        if (hasMeaningfulValue(entry.child)) {
          unsupported(`${path} uses a nested read projection`);
        }
        const ordinal = index(
          entry.field ?? 0,
          `${path}.projection.structItems[${position}].field`,
        );
        const field = fields[ordinal];
        if (!field) {
          throw invalidArgument(
            `Substrait ${path} projects field ${ordinal} outside the read`,
          );
        }
        return field;
      },
    );
  }
  return compileRead(
    {
      tableNames: named.names,
      schema: { fields },
      tableAdvancedExtension: named.advancedExtension,
    },
    path,
  );
}
