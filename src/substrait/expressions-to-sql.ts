import { invalidArgument } from '../shared/errors.ts';
import {
  hasMeaningfulValue,
  index,
  object,
  type FunctionMap,
  unsupported,
} from './plan-utils.ts';

export interface FunctionDetails {
  readonly name: string;
  readonly signature: string;
  readonly urn: string;
  readonly dataFusion?: true;
  readonly resultType?: string;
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
  readonly datetime: string;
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
  datetime: 'extension:io.substrait:functions_datetime',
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
    signature: separator === -1 ? '' : fn.name.slice(separator + 1),
    urn: fn.urn,
    ...(fn.dataFusion ? { dataFusion: true as const } : {}),
  };
}

export function dataFusionSignature(
  fn: FunctionDetails,
  outputType: unknown,
): FunctionDetails {
  if (
    !fn.dataFusion ||
    fn.signature ||
    typeof outputType !== 'object' ||
    outputType === null
  ) {
    return fn;
  }
  const kind = Reflect.get(outputType, 'kind');
  let name: unknown;
  if (typeof kind === 'string') {
    name = kind;
  } else if (typeof kind === 'object' && kind !== null) {
    name = Reflect.get(kind, 'case');
  }
  if (name === 'decimal') {
    const decimal =
      typeof kind === 'string'
        ? outputType
        : Reflect.get(kind as object, 'value');
    const type = object(decimal, 'decimal result type');
    const precision = index(type.precision, 'decimal result precision');
    const scale = index(type.scale, 'decimal result scale');
    if (precision < 1 || precision > 38 || scale > precision) {
      unsupported('invalid decimal result type');
    }
    return {
      ...fn,
      signature: 'decimal',
      resultType: `DECIMAL(${precision}, ${scale})`,
    };
  }
  if (
    typeof name !== 'string' ||
    !['i32', 'i64', 'fp32', 'fp64'].includes(name)
  ) {
    return fn;
  }
  const signature = ['abs', 'avg'].includes(fn.name) ? name : `${name}_${name}`;
  return { ...fn, signature };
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
  if (
    fn.signature === 'decimal' &&
    fn.resultType &&
    ['add', 'subtract', 'multiply', 'divide'].includes(fn.name)
  ) {
    if (args.length !== 2) {
      throw invalidArgument(
        `Substrait ${path} ${fn.name} requires two arguments`,
      );
    }
    const operators: Readonly<Record<string, string>> = {
      add: '+',
      subtract: '-',
      multiply: '*',
      divide: '/',
    };
    const operator = operators[fn.name]!;
    return `CAST((${args[0]} ${operator} ${args[1]}) AS ${fn.resultType})`;
  }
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
  const expectedUrns =
    fn.name === 'ceil' || fn.name === 'floor'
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

function renderStringPredicate(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.string], path);
  if (args.length !== 2) {
    throw invalidArgument(`Substrait ${path} like requires two arguments`);
  }
  return `(${args[0]} LIKE ${args[1]})`;
}

function renderSubstring(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.string], path);
  if (args.length < 2 || args.length > 3) {
    throw invalidArgument(
      `Substrait ${path} substring requires two or three arguments`,
    );
  }
  return `SUBSTRING(${args.join(', ')})`;
}

function renderDatePart(
  fn: FunctionDetails,
  args: readonly string[],
  path: string,
): string {
  requireUrn(fn, [functionUrn.datetime], path);
  const part = /^'(year|month|day|quarter|week|hour|minute)'$/iu.exec(
    args[0] ?? '',
  )?.[1];
  if (args.length !== 2 || !part) {
    unsupported(`${path} uses an unsupported date_part field`);
  }
  return `EXTRACT(${part.toUpperCase()} FROM ${args[1]})`;
}

const scalarRenderers: Readonly<Record<string, ScalarRenderer>> = {
  abs: renderArithmetic,
  add: renderArithmetic,
  and: renderBoolean,
  ceil: renderUnary,
  coalesce: renderCoalesce,
  date_part: renderDatePart,
  divide: renderArithmetic,
  equal: renderComparison,
  floor: renderUnary,
  gt: renderComparison,
  gte: renderComparison,
  is_not_null: renderNullCheck,
  is_null: renderNullCheck,
  like: renderStringPredicate,
  lower: renderUnary,
  lt: renderComparison,
  lte: renderComparison,
  modulus: renderArithmetic,
  multiply: renderArithmetic,
  not: renderBoolean,
  not_equal: renderComparison,
  or: renderBoolean,
  substring: renderSubstring,
  subtract: renderArithmetic,
  upper: renderUnary,
};

export function renderCall(
  reference: unknown,
  args: readonly string[],
  functions: FunctionMap,
  path: string,
  options?: unknown,
  outputType?: unknown,
): string {
  const fn = dataFusionSignature(
    functionDetails(reference, functions, path),
    outputType,
  );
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
