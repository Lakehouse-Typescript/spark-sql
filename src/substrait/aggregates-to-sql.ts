import { invalidArgument } from '../shared/errors.ts';
import {
  functionDetails,
  functionUrn,
  renderProtoExpression,
  requireUrn,
  type FunctionDetails,
} from './expressions-to-sql.ts';
import {
  array,
  hasMeaningfulValue,
  object,
  type FieldSql,
  type FunctionMap,
  type SqlRecord,
  unsupported,
} from './plan-utils.ts';

function validateAggregateFunction(
  fn: FunctionDetails,
  path: string,
): void {
  if (!['avg', 'count', 'max', 'min', 'sum'].includes(fn.name)) {
    unsupported(`aggregate function ${fn.name} is not supported`);
  }
  if (fn.name === 'count') {
    requireUrn(fn, [functionUrn.aggregate], path);
  } else if (fn.name === 'min' || fn.name === 'max') {
    requireUrn(
      fn, [functionUrn.arithmetic, functionUrn.arithmeticDecimal], path,
    );
  } else {
    requireUrn(fn, [functionUrn.arithmetic], path);
  }
}

function aggregateInvocation(
  functionValue: SqlRecord,
  path: string,
): number | undefined {
  if (
    hasMeaningfulValue(functionValue.options) ||
    hasMeaningfulValue(functionValue.sorts)
  ) {
    unsupported(`${path} uses aggregate options or ordering`);
  }
  const invocation = functionValue.invocation;
  if (
    invocation !== undefined &&
    invocation !== 0 && invocation !== 1 && invocation !== 2
  ) {
    unsupported(`${path} uses an unknown invocation mode`);
  }
  if (functionValue.phase !== 3) {
    unsupported(`${path} must use the initial-to-result aggregation phase`);
  }
  return typeof invocation === 'number' ? invocation : undefined;
}

function aggregateArguments(
  functionValue: SqlRecord,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
): string[] {
  return array(functionValue.arguments ?? [], `${path}.arguments`).map(
    (rawArgument, position) => {
      const argumentPath = `${path}.arguments[${position}]`;
      const argument = object(rawArgument, argumentPath);
      const argType = object(argument.argType, `${argumentPath}.argType`);
      if (argType.case !== 'value') {
        unsupported(`${path} uses a non-value aggregate argument`);
      }
      return renderProtoExpression(
        argType.value, field, functions, argumentPath,
      );
    },
  );
}

function validateAggregateArgumentCount(
  name: string,
  args: readonly string[],
  invocation: number | undefined,
  path: string,
): void {
  if (
    (name === 'count' && args.length > 1) ||
    (name !== 'count' && args.length !== 1)
  ) {
    throw invalidArgument(
      `Substrait ${path} aggregate ${name} has an invalid argument count`,
    );
  }
  if (name === 'count' && args.length === 0 && invocation === 2) {
    throw invalidArgument(
      `Substrait ${path} count cannot use DISTINCT without an argument`,
    );
  }
}

function renderAverage(
  fn: FunctionDetails,
  argument: string,
  distinct: string,
  path: string,
): string {
  const prefix = `${path} average signature ${fn.signature || '(missing)'}`;
  const sum = `SUM(${distinct}${argument})`;
  const count = `COUNT(${distinct}${argument})`;
  switch (fn.signature) {
    case 'i32':
      return `CAST((${sum} DIV ${count}) AS INTEGER)`;
    case 'i64':
      return `CAST((${sum} DIV ${count}) AS BIGINT)`;
    case 'fp32':
      return `CAST(AVG(${distinct}CAST(${argument} AS FLOAT)) AS FLOAT)`;
    case 'fp64':
      return `AVG(${distinct}${argument})`;
    default:
      unsupported(`${prefix} is not supported`);
  }
}

export function renderAggregateCall(
  functionValue: SqlRecord,
  field: FieldSql,
  functions: FunctionMap,
  path: string,
): string {
  const fn = functionDetails(
    functionValue.functionReference, functions, path,
  );
  validateAggregateFunction(fn, path);
  const invocation = aggregateInvocation(functionValue, path);
  const args = aggregateArguments(
    functionValue, field, functions, path,
  );
  validateAggregateArgumentCount(fn.name, args, invocation, path);
  const distinct = invocation === 2 ? 'DISTINCT ' : '';
  const aggregateArg = args.length === 0 ? '*' : args.join(', ');
  if (fn.name !== 'avg') {
    return `${fn.name.toUpperCase()}(${distinct}${aggregateArg})`;
  }
  return renderAverage(fn, aggregateArg, distinct, path);
}
