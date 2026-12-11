import { invalidArgument } from '../shared/errors.ts';
import {
  array,
  hasMeaningfulValue,
  index,
  object,
  type FieldSql,
  type FunctionMap,
  unsupported,
} from './plan-utils.ts';

export interface FunctionDetails {
  readonly name: string;
  readonly signature: string;
  readonly urn: string;
}

interface FunctionUrns {
  readonly arithmetic: string;
  readonly arithmeticDecimal: string;
  readonly aggregate: string;
  readonly boolean: string;
  readonly comparison: string;
  readonly rounding: string;
  readonly roundingDecimal: string;
  readonly string: string;
}

export const functionUrn: FunctionUrns = {
  arithmetic: 'extension:io.substrait:functions_arithmetic',
  arithmeticDecimal: 'extension:io.substrait:functions_arithmetic_decimal',
  aggregate: 'extension:io.substrait:functions_aggregate_generic',
  boolean: 'extension:io.substrait:functions_boolean',
  comparison: 'extension:io.substrait:functions_comparison',
  rounding: 'extension:io.substrait:functions_rounding',
  roundingDecimal: 'extension:io.substrait:functions_rounding_decimal',
  string: 'extension:io.substrait:functions_string',
};

const arithmeticOperators: Readonly<Record<string, string>> = {
  add: '+',
  multiply: '*',
  subtract: '-',
};

const comparisonOperators: Readonly<Record<string, string>> = {
  equal: '=',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  not_equal: '<>',
};

export function functionDetails(
  reference: unknown,
  functions: FunctionMap,
  path: string,
): FunctionDetails {
  const anchor = index(reference, `${path}.functionReference`);
  const fn = functions.get(anchor);
  if (!fn) {
    throw invalidArgument(
      `Substrait ${path} references undeclared function ${anchor}`,
    );
  }
  const separator = fn.name.indexOf(':');
  return {
    name: separator === -1 ? fn.name : fn.name.slice(0, separator),
    signature: separator === -1
      ? ''
      : fn.name.slice(separator + 1),
    urn: fn.urn,
  };
}

export function requireUrn(
  fn: FunctionDetails,
  allowed: readonly string[],
  path: string,
): void {
  if (!allowed.includes(fn.urn)) {
    unsupported(
      `${path} function ${fn.name} uses unsupported extension ${fn.urn}`,
    );
  }
}

function renderDivision(
  signature: string,
  args: readonly string[],
  path: string,
): string {
  if (args.length !== 2) {
    throw invalidArgument(
      `Substrait ${path} function divide requires two arguments`,
    );
  }
  switch (signature) {
    case 'i32_i32':
      return `CAST((${args[0]} DIV ${args[1]}) AS INTEGER)`;
    case 'i64_i64':
      return `CAST((${args[0]} DIV ${args[1]}) AS BIGINT)`;
    case 'fp32_fp32': {
      const left = `CAST(${args[0]} AS FLOAT)`;
      const right = `CAST(${args[1]} AS FLOAT)`;
      return `CAST((${left} / ${right}) AS FLOAT)`;
    }
    case 'fp64_fp64':
      return `(${args[0]} / ${args[1]})`;
    default:
      unsupported(
        `${path} divide signature ${signature || '(missing)'} is not supported`,
      );
  }
}

function renderModulus(
  signature: string,
  args: readonly string[],
  path: string,
): string {
  if (args.length !== 2) {
    throw invalidArgument(
      `Substrait ${path} function modulus requires two arguments`,
    );
  }
  switch (signature) {
    case 'i32_i32':
      return `CAST((${args[0]} % ${args[1]}) AS INTEGER)`;
    case 'i64_i64':
      return `CAST((${args[0]} % ${args[1]}) AS BIGINT)`;
    default:
      unsupported(
        `${path} modulus signature ${signature || '(missing)'} is unsupported`,
      );
  }
}

type ScalarRenderer = (
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
) => string;

function renderArithmetic(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.arithmetic], path);
  if (fn.name === 'divide') {
    return renderDivision(fn.signature, args, path);
  }
  if (fn.name === 'modulus') {
    return renderModulus(fn.signature, args, path);
  }
  if (fn.name === 'abs') {
    if (args.length !== 1) {
      throw invalidArgument(
        `Substrait ${path} function abs requires one argument`,
      );
    }
    if (!['i32', 'i64', 'fp32', 'fp64'].includes(fn.signature)) {
      unsupported(
        `${path} abs signature ${fn.signature || '(missing)'} is not supported`,
      );
    }
    if (fn.signature === 'fp32') {
      return `CAST(ABS(CAST(${args[0]} AS FLOAT)) AS FLOAT)`;
    }
    return `ABS(${args[0]})`;
  }
  const operator = arithmeticOperators[fn.name];
  if (operator === undefined) {
    unsupported(`arithmetic function ${fn.name} is not supported`);
  }
  if (args.length !== 2) {
    throw invalidArgument(
      `Substrait ${path} function ${fn.name} requires two arguments`,
    );
  }
  const signatures = ['i32_i32', 'i64_i64', 'fp32_fp32', 'fp64_fp64'];
  if (!signatures.includes(fn.signature)) {
    unsupported(
      `${path} ${fn.name} signature ${fn.signature || '(missing)'} ` +
        'is not supported',
    );
  }
  if (fn.signature === 'fp32_fp32') {
    const left = `CAST(${args[0]} AS FLOAT)`;
    const right = `CAST(${args[1]} AS FLOAT)`;
    return `CAST((${left} ${operator} ${right}) AS FLOAT)`;
  }
  return `(${args[0]} ${operator} ${args[1]})`;
}

function renderComparison(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.comparison], path);
  const operator = comparisonOperators[fn.name];
  if (operator === undefined) {
    unsupported(`comparison function ${fn.name} is not supported`);
  }
  if (args.length !== 2) {
    throw invalidArgument(
      `Substrait ${path} function ${fn.name} requires two arguments`,
    );
  }
  return `(${args[0]} ${operator} ${args[1]})`;
}

function renderBoolean(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.boolean], path);
  if (fn.name === 'not') {
    if (args.length !== 1) {
      throw invalidArgument(
        `Substrait ${path} function not requires one argument`,
      );
    }
    return `(NOT ${args[0]})`;
  }
  if (args.length === 0) {
    return fn.name === 'and' ? 'TRUE' : 'FALSE';
  }
  if (args.length === 1) {
    const onlyArgument = args.at(0);
    if (onlyArgument === undefined) {
      throw invalidArgument(
        `Substrait ${path} function ${fn.name} requires an argument`,
      );
    }
    return onlyArgument;
  }
  const operator = fn.name === 'and' ? ' AND ' : ' OR ';
  return `(${args.join(operator)})`;
}

function renderNullCheck(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.comparison], path);
  if (args.length !== 1) {
    throw invalidArgument(
      `Substrait ${path} function ${fn.name} requires one argument`,
    );
  }
  const not = fn.name === 'is_not_null' ? 'NOT ' : '';
  return `(${args[0]} IS ${not}NULL)`;
}

function renderCoalesce(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.comparison], path);
  if (args.length < 2) {
    throw invalidArgument(
      `Substrait ${path} function coalesce requires at least two arguments`,
    );
  }
  return `COALESCE(${args.join(', ')})`;
}

function renderUnary(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  const expectedUrns = fn.name === 'ceil' || fn.name === 'floor'
    ? [functionUrn.rounding, functionUrn.roundingDecimal]
    : [functionUrn.string];
  requireUrn(fn, expectedUrns, path);
  if (args.length !== 1) {
    throw invalidArgument(
      `Substrait ${path} function ${fn.name} requires one argument`,
    );
  }
  return `${fn.name.toUpperCase()}(${args[0]})`;
}

const scalarRenderers: Readonly<Record<string, ScalarRenderer>> = {
  abs: renderArithmetic,
  add: renderArithmetic,
  and: renderBoolean,
  ceil: renderUnary,
  coalesce: renderCoalesce,
  divide: renderArithmetic,
  equal: renderComparison,
  floor: renderUnary,
  gt: renderComparison,
  gte: renderComparison,
  is_not_null: renderNullCheck,
  is_null: renderNullCheck,
  lower: renderUnary,
  lt: renderComparison,
  lte: renderComparison,
  modulus: renderArithmetic,
  multiply: renderArithmetic,
  not: renderBoolean,
  not_equal: renderComparison,
  or: renderBoolean,
  subtract: renderArithmetic,
  upper: renderUnary,
};

function renderCall(
  reference: unknown,
  args: readonly string[],
  functions: FunctionMap,
  path: string,
  options?: unknown,
): string {
  const fn = functionDetails(reference, functions, path);
  if (hasMeaningfulValue(options)) {
    unsupported(`${path} uses scalar function options`);
  }
  const render = scalarRenderers[fn.name];
  if (render === undefined) {
    unsupported(
      `scalar function ${fn.name || String(reference)} is not supported`,
    );
  }
  return render(fn, args, path);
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

export function renderProtoExpression(
  rawExpression: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
): string {
  const expression = object(rawExpression, path);
  const rex = object(expression.rexType, `${path}.rexType`);
  if (rex.case === 'selection') {
    return renderProtoSelection(rex.value, field, path);
  }
  if (rex.case === 'literal') {
    const literal = object(rex.value, `${path}.literal`);
    const type = object(literal.literalType, `${path}.literalType`);
    return renderLiteral(type.case, type.value, path);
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
          argType.value, field, functions, argumentPath,
        );
      },
    );
    return renderCall(
      call.functionReference, args, functions, path, call.options,
    );
  }
  unsupported(`${path} uses unsupported wire expression ${String(rex.case)}`);
}

function renderProtoSelection(
  value: unknown,
  field: FieldSql,
  path: string,
): string {
  const selection = object(value, `${path}.selection`);
  const root = object(selection.rootType, `${path}.rootType`);
  const reference = object(selection.referenceType, `${path}.referenceType`);
  if (root.case !== 'rootReference' || reference.case !== 'directReference') {
    unsupported(`${path} uses a non-root or masked field reference`);
  }
  const segment = object(reference.value, `${path}.directReference`);
  const fieldSegment = object(
    segment.referenceType, `${path}.referenceSegment`,
  );
  if (fieldSegment.case !== 'structField') {
    unsupported(`${path} uses a non-struct field reference`);
  }
  const structField = object(fieldSegment.value, `${path}.structField`);
  if (structField.child !== undefined && structField.child !== null) {
    unsupported(`${path} uses a nested field reference`);
  }
  return field(index(structField.field, `${path}.field`), path);
}

export function renderExpression(
  rawExpression: unknown,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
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
      (argument, position) => renderExpression(
        argument, field, functions, `${path}.arguments[${position}]`,
      ),
    );
    return renderCall(
      expression.functionReference, args, functions, path, expression.options,
    );
  }
  if (kind === 'proto') {
    return renderProtoExpression(expression.value, field, functions, path);
  }
  if (typeof kind === 'string' && kind.startsWith('wire:')) {
    if (kind === 'wire:selection' || kind === 'wire:scalarFunction') {
      return renderProtoExpression({ rexType: {
        case: kind.slice('wire:'.length), value: expression.value,
      } }, field, functions, path);
    }
  }
  unsupported(`${path} uses unsupported expression ${String(kind)}`);
}
