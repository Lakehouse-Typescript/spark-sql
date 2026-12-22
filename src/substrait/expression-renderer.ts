import { invalidArgument } from '../shared/errors.ts';
import { renderCall } from './expressions-to-sql.ts';
import {
  array,
  index,
  object,
  unsupported,
  type FieldSql,
  type FunctionMap,
  type WireRelationCompiler,
} from './plan-utils.ts';

function castType(raw: unknown, path: string): string {
  const type = object(raw, `${path}.type`);
  const kind = object(type.kind, `${path}.type.kind`);
  const names: Readonly<Record<string, string>> = {
    bool: 'BOOLEAN',
    i8: 'TINYINT',
    i16: 'SMALLINT',
    i32: 'INTEGER',
    i64: 'BIGINT',
    fp32: 'FLOAT',
    fp64: 'DOUBLE',
    string: 'VARCHAR',
    date: 'DATE',
    timestamp: 'TIMESTAMP',
  };
  if (kind.case === 'decimal') {
    const decimal = object(kind.value, `${path}.type.decimal`);
    const precision = index(decimal.precision, `${path}.precision`);
    const scale = index(decimal.scale, `${path}.scale`);
    if (precision < 1 || precision > 38 || scale > precision) {
      unsupported(`${path} has an invalid decimal type`);
    }
    return `DECIMAL(${precision}, ${scale})`;
  }
  const name = typeof kind.case === 'string' ? names[kind.case] : undefined;
  if (!name) {
    unsupported(`${path} uses unsupported cast type ${String(kind.case)}`);
  }
  return name;
}

function renderDecimalLiteral(
  value: unknown,
  path: string,
): string | undefined {
  const decimal = object(value, `${path}.decimal`);
  const bytes = decimal.value;
  const precision = index(decimal.precision, `${path}.precision`);
  const scale = index(decimal.scale, `${path}.scale`);
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length !== 16 ||
    precision < 1 ||
    precision > 38 ||
    scale > precision
  ) {
    return;
  }
  let unscaled = 0n;
  for (let i = 15; i >= 0; i -= 1) {
    unscaled = (unscaled << 8n) | BigInt(bytes[i]!);
  }
  if (bytes[15]! & 0x80) {
    unscaled -= 1n << 128n;
  }
  const sign = unscaled < 0n ? '-' : '';
  const digits = (unscaled < 0n ? -unscaled : unscaled)
    .toString()
    .padStart(scale + 1, '0');
  const text = scale
    ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
    : digits;
  return `CAST('${sign}${text}' AS DECIMAL(${precision}, ${scale}))`;
}

function renderLiteral(
  literalType: unknown,
  value: unknown,
  path: string,
): string {
  switch (literalType) {
    case 'boolean': {
      if (typeof value === 'boolean') {
        return value ? 'TRUE' : 'FALSE';
      }
      break;
    }
    case 'string': {
      if (typeof value === 'string') {
        return `'${value.replaceAll("'", "''")}'`;
      }
      break;
    }
    case 'i8':
    case 'i16':
    case 'i32':
    case 'i64': {
      if (typeof value === 'bigint') {
        return value.toString();
      }
      if (typeof value === 'number' && Number.isSafeInteger(value)) {
        return String(value);
      }
      break;
    }
    case 'date': {
      if (typeof value === 'number' && Number.isSafeInteger(value)) {
        const date = new Date(value * 86_400_000);
        if (Number.isFinite(date.getTime())) {
          return `DATE '${date.toISOString().slice(0, 10)}'`;
        }
      }
      break;
    }
    case 'decimal': {
      const result = renderDecimalLiteral(value, path);
      if (result !== undefined) {
        return result;
      }
      break;
    }
    case 'fp32':
    case 'fp64': {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
      }
      break;
    }
    case 'null':
      return 'NULL';
  }
  throw invalidArgument(
    `Substrait ${path} has an invalid or unsupported literal`,
  );
}

function renderSubquery(
  value: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
  outerFields: readonly FieldSql[],
  compileSubquery: WireRelationCompiler,
): string {
  const subquery = object(value, `${path}.subquery`);
  const type = object(subquery.subqueryType, `${path}.subqueryType`);
  const node = object(type.value, `${path}.subqueryType.value`);
  const relation = (raw: unknown) =>
    compileSubquery(
      raw,
      functions,
      [field, ...outerFields],
      `${path}.subquery`,
    );
  if (type.case === 'scalar') {
    const result = relation(node.input);
    if (result.width !== 1) {
      unsupported(`${path} scalar subquery must return one column`);
    }
    return `(${result.sql})`;
  }
  if (type.case === 'setPredicate' && node.predicateOp === 1) {
    return `EXISTS (${relation(node.tuples).sql})`;
  }
  if (type.case === 'inPredicate') {
    const needles = array(node.needles, `${path}.needles`);
    if (needles.length !== 1) {
      unsupported(`${path} only single-column IN subqueries are supported`);
    }
    const needle = renderProtoExpression(
      needles[0],
      field,
      functions,
      `${path}.needle`,
      outerFields,
      compileSubquery,
    );
    const result = relation(node.haystack);
    if (result.width !== 1) {
      unsupported(`${path} IN subquery must return one column`);
    }
    return `(${needle} IN (${result.sql}))`;
  }
  unsupported(`${path} uses an unsupported subquery type`);
}

function renderConditional(
  value: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
  outerFields: readonly FieldSql[],
  compileSubquery?: WireRelationCompiler,
): string {
  const conditional = object(value, `${path}.ifThen`);
  const render = (expr: unknown, suffix: string) =>
    renderProtoExpression(
      expr,
      field,
      functions,
      `${path}.${suffix}`,
      outerFields,
      compileSubquery,
    );
  const branches = array(conditional.ifs ?? [], `${path}.ifs`).map((raw, i) => {
    const branch = object(raw, `${path}.ifs[${i}]`);
    const condition = render(branch.if, `ifs[${i}].if`);
    const result = render(branch.then, `ifs[${i}].then`);
    return `WHEN ${condition} THEN ${result}`;
  });
  if (!branches.length) {
    throw invalidArgument(`Substrait ${path} has no conditional branches`);
  }
  const otherwise =
    conditional.else == null ? 'NULL' : render(conditional.else, 'else');
  return `(CASE ${branches.join(' ')} ELSE ${otherwise} END)`;
}

function renderList(
  value: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
  outerFields: readonly FieldSql[],
  compileSubquery?: WireRelationCompiler,
): string {
  const list = object(value, `${path}.singularOrList`);
  const render = (expr: unknown, suffix: string) =>
    renderProtoExpression(
      expr,
      field,
      functions,
      `${path}.${suffix}`,
      outerFields,
      compileSubquery,
    );
  const input = render(list.value, 'value');
  const options = array(list.options ?? [], `${path}.options`).map(
    (option, i) => render(option, `options[${i}]`),
  );
  return options.length ? `(${input} IN (${options.join(', ')}))` : 'FALSE';
}

export function renderProtoExpression(
  rawExpression: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
  outerFields: readonly FieldSql[] = [],
  compileSubquery?: WireRelationCompiler,
): string {
  const expression = object(rawExpression, path);
  const rex = object(expression.rexType, `${path}.rexType`);
  if (rex.case === 'selection') {
    return renderProtoSelection(rex.value, field, path, outerFields);
  }
  if (rex.case === 'literal') {
    const literal = object(rex.value, `${path}.literal`);
    const type = object(literal.literalType, `${path}.literalType`);
    return renderLiteral(type.case, type.value, path);
  }
  if (rex.case === 'cast') {
    const cast = object(rex.value, `${path}.cast`);
    const type = castType(cast.type, path);
    const input = renderProtoExpression(
      cast.input,
      field,
      functions,
      `${path}.input`,
      outerFields,
      compileSubquery,
    );
    if (cast.failureBehavior === 1) {
      return `TRY_CAST(${input} AS ${type})`;
    }
    if (
      cast.failureBehavior !== undefined &&
      cast.failureBehavior !== 0 &&
      cast.failureBehavior !== 2
    ) {
      unsupported(`${path} uses an unknown cast failure behavior`);
    }
    return `CAST(${input} AS ${type})`;
  }
  if (rex.case === 'ifThen') {
    return renderConditional(
      rex.value,
      field,
      functions,
      path,
      outerFields,
      compileSubquery,
    );
  }
  if (rex.case === 'singularOrList') {
    return renderList(
      rex.value,
      field,
      functions,
      path,
      outerFields,
      compileSubquery,
    );
  }
  if (rex.case === 'subquery') {
    if (!compileSubquery) {
      unsupported(`${path} subqueries are unavailable in this context`);
    }
    return renderSubquery(
      rex.value,
      field,
      functions,
      path,
      outerFields,
      compileSubquery,
    );
  }
  if (rex.case === 'scalarFunction') {
    const call = object(rex.value, `${path}.scalarFunction`);
    const args = array(call.arguments ?? [], `${path}.arguments`).map(
      (rawArgument, position) => {
        const argumentPath = `${path}.arguments[${position}]`;
        const argument = object(rawArgument, argumentPath);
        const argType = object(argument.argType, `${argumentPath}.argType`);
        if (argType.case !== 'value') {
          unsupported(`${path} uses a non-value function argument`);
        }
        return renderProtoExpression(
          argType.value,
          field,
          functions,
          argumentPath,
          outerFields,
          compileSubquery,
        );
      },
    );
    return renderCall(
      call.functionReference,
      args,
      functions,
      path,
      call.options,
      call.outputType,
    );
  }
  unsupported(`${path} uses unsupported wire expression ${String(rex.case)}`);
}

function renderProtoSelection(
  value: unknown,
  field: FieldSql,
  path: string,
  outerFields: readonly FieldSql[],
): string {
  const selection = object(value, `${path}.selection`);
  const root = object(selection.rootType, `${path}.rootType`);
  const reference = object(selection.referenceType, `${path}.referenceType`);
  let resolve = field;
  if (root.case === 'outerReference') {
    const outer = object(root.value, `${path}.outerReference`);
    const steps = object(
      outer.outerReferenceType,
      `${path}.outerReferenceType`,
    );
    if (steps.case !== 'stepsOut') {
      unsupported(`${path} uses an anchored outer reference`);
    }
    const depth = index(steps.value, `${path}.stepsOut`);
    const outerField = depth > 0 ? outerFields[depth - 1] : undefined;
    if (!outerField) {
      unsupported(`${path} references an unavailable outer scope`);
    }
    resolve = outerField;
  } else if (root.case !== 'rootReference') {
    unsupported(`${path} uses an unsupported field reference`);
  }
  if (reference.case !== 'directReference') {
    unsupported(`${path} uses a masked field reference`);
  }
  const segment = object(reference.value, `${path}.directReference`);
  const fieldSegment = object(
    segment.referenceType,
    `${path}.referenceSegment`,
  );
  if (fieldSegment.case !== 'structField') {
    unsupported(`${path} uses a non-struct field reference`);
  }
  const structField = object(fieldSegment.value, `${path}.structField`);
  if (structField.child !== undefined && structField.child !== null) {
    unsupported(`${path} uses a nested field reference`);
  }
  return resolve(index(structField.field, `${path}.field`), path);
}

export function renderExpression(
  rawExpression: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
  outerFields: readonly FieldSql[] = [],
  compileSubquery?: WireRelationCompiler,
): string {
  const expression = object(rawExpression, path);
  const kind = expression.kind;
  if (kind === 'field') {
    return field(index(expression.index, `${path}.index`), path);
  }
  if (kind === 'literal') {
    if (expression.literalType === 'null') {
      return 'NULL';
    }
    return renderLiteral(expression.literalType, expression.value, path);
  }
  if (kind === 'scalar-function') {
    const args = array(expression.arguments, `${path}.arguments`).map(
      (argument, position) =>
        renderExpression(
          argument,
          field,
          functions,
          `${path}.arguments[${position}]`,
          outerFields,
          compileSubquery,
        ),
    );
    return renderCall(
      expression.functionReference,
      args,
      functions,
      path,
      expression.options,
      expression.outputType,
    );
  }
  if (kind === 'proto') {
    return renderProtoExpression(
      expression.value,
      field,
      functions,
      path,
      outerFields,
      compileSubquery,
    );
  }
  if (typeof kind === 'string' && kind.startsWith('wire:')) {
    if (
      [
        'wire:selection',
        'wire:literal',
        'wire:scalarFunction',
        'wire:cast',
        'wire:ifThen',
        'wire:singularOrList',
        'wire:subquery',
      ].includes(kind)
    ) {
      return renderProtoExpression(
        {
          rexType: {
            case: kind.slice('wire:'.length),
            value: expression.value,
          },
        },
        field,
        functions,
        path,
        outerFields,
        compileSubquery,
      );
    }
  }
  unsupported(`${path} uses unsupported expression ${String(kind)}`);
}
