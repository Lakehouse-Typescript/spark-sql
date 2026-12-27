import type { Expr, ExprCall, ExprLambda } from '../parser/ast.ts';
import { lambdaBindings } from '../parser/expression-children.ts';
import {
  icebergColumn,
  icebergNestedType,
} from '../iceberg/scan/read-values.ts';
import type { IcebergFieldType } from '../table-source/source.ts';
import type { SqlType } from '../values/values.ts';
import { invalidArgument } from '../shared/errors.ts';
import { structField } from './expression-columns.ts';
import type {
  ExpressionContext,
  ExpressionTypeReaders,
} from './expression-context.ts';
import { requireBooleanType } from './expression-boolean-type.ts';

interface ValueType {
  readonly type: SqlType;
  readonly field?: IcebergFieldType | undefined;
}

interface BoundLambda {
  readonly expression: ExprLambda;
  readonly context: ExpressionContext;
}

export interface HigherOrderPlan extends ValueType {
  readonly lambdas: readonly BoundLambda[];
}

const names = new Set([
  'transform',
  'filter',
  'exists',
  'forall',
  'aggregate',
  'reduce',
  'zip_with',
  'map_filter',
  'transform_keys',
  'transform_values',
  'map_zip_with',
]);
const primitiveFields: Partial<Record<SqlType, string>> = {
  boolean: 'boolean',
  integer: 'int',
  bigint: 'long',
  double: 'double',
  string: 'string',
  date: 'date',
  timestamp: 'timestamp',
  timestamptz: 'timestamptz',
  binary: 'binary',
  unknown: 'unknown',
};
const plans = new WeakMap<
  ExpressionContext,
  WeakMap<ExprCall, HigherOrderPlan>
>();

export function isHigherOrder(expression: ExprCall): boolean {
  const name = expression.function.name;
  return (
    names.has(name) || (name === 'array_sort' && expression.args.length > 1)
  );
}

function valueType(
  expression: Expr | undefined,
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): ValueType {
  if (!expression) {throw invalidArgument('Missing function argument');}
  const type = readers.typeOf(expression, context);
  return {
    type,
    field: readers.fieldTypeOf(expression, context) ?? primitiveFields[type],
  };
}

function fieldType(field: IcebergFieldType | undefined): ValueType {
  return field === undefined
    ? { type: 'unknown' }
    : { type: icebergColumn({ name: '', type: field }).type, field };
}

function listElement(value: ValueType, name: string): ValueType {
  if (value.type !== 'list' && value.type !== 'unknown') {
    throw invalidArgument(`${name.toUpperCase()} requires an array`);
  }
  const nested = icebergNestedType(value.field);
  return fieldType(nested?.type === 'list' ? nested.element : undefined);
}

function mapElements(
  name: string,
  value: ValueType,
): readonly [ValueType, ValueType] {
  if (value.type !== 'map' && value.type !== 'unknown') {
    throw invalidArgument(`${name.toUpperCase()} requires a map`);
  }
  const nested = icebergNestedType(value.field);
  return nested?.type === 'map'
    ? [fieldType(nested.key), fieldType(nested.value)]
    : [{ type: 'unknown' }, { type: 'unknown' }];
}

function bindLambda(
  expression: Expr | undefined,
  lambdaArguments: readonly ValueType[],
  context: ExpressionContext,
  name: string,
  optionalLast = false,
): BoundLambda {
  if (
    expression?.type !== 'lambda' ||
    (expression.parameters.length !== lambdaArguments.length &&
      !(
        optionalLast &&
          expression.parameters.length === lambdaArguments.length - 1
      ))
  ) {
    throw invalidArgument(
      `Invalid lambda arguments for ${name.toUpperCase()}`,
    );
  }
  const referenceTypes = new Map(context.referenceTypes);
  const referenceFieldTypes = new Map(context.referenceFieldTypes);
  for (const [reference, binding] of lambdaBindings(expression)) {
    if (binding.lambda !== expression) {
      continue;
    }
    let value: ValueType = lambdaArguments[binding.index] ??
      { type: 'unknown' };
    for (const part of binding.path) {
      const nested = icebergNestedType(value.field);
      if (value.type !== 'struct' && value.type !== 'unknown') {
        throw invalidArgument('Lambda field access requires a struct');
      }
      const field = structField(nested, part);
      if (!field && nested) {
        throw invalidArgument(`Unknown lambda struct field: ${part}`);
      }
      value = fieldType(field?.type);
    }
    referenceTypes.set(reference, value.type);
    if (value.field !== undefined) {
      referenceFieldTypes.set(reference, value.field);
    }
  }
  return {
    expression,
    context: { ...context, referenceTypes, referenceFieldTypes },
  };
}

function listResult(element: ValueType): ValueType {
  return {
    type: 'list',
    field:
      element.field === undefined
        ? undefined
        : { type: 'list', element: element.field, 'element-required': false },
  };
}

function mapResult(key: ValueType, value: ValueType): ValueType {
  return {
    type: 'map',
    field:
      key.field === undefined || value.field === undefined
        ? undefined
        : {
            type: 'map',
            key: key.field,
            value: value.field,
            'value-required': false,
          },
  };
}

function argumentCounts(name: string): readonly number[] {
  if (name === 'aggregate' || name === 'reduce') {
    return [3, 4];
  }
  if (name === 'zip_with' || name === 'map_zip_with') {
    return [3];
  }
  return [2];
}

function arrayPredicateResult(
  name: string,
  source: ValueType,
  result: ValueType,
): ValueType {
  if (name === 'transform') {
    return listResult(result);
  }
  if (name === 'filter') {
    return source;
  }
  return { type: 'boolean', field: 'boolean' };
}

function foldPlan(
  args: readonly Expr[],
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
  name: string,
  source: ValueType,
): HigherOrderPlan {
  const element = listElement(source, name);
  const initial = valueType(args[1], context, readers);
  const merge = bindLambda(args[2], [initial, element], context, name);
  const merged = valueType(merge.expression.body, merge.context, readers);
  if (
    initial.type !== 'unknown' &&
    merged.type !== 'unknown' &&
    initial.type !== merged.type
  ) {
    throw invalidArgument(
      'Aggregate lambda result must match the initial value type',
    );
  }
  if (args.length !== 4) {
    return { ...initial, lambdas: [merge] };
  }
  const finish = bindLambda(args[3], [initial], context, name);
  return {
    ...valueType(finish.expression.body, finish.context, readers),
    lambdas: [merge, finish],
  };
}

function mapZipPlan(
  args: readonly Expr[],
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
  name: string,
  source: ValueType,
): HigherOrderPlan {
  const [key, value] = mapElements(name, source);
  const second = valueType(args[1], context, readers);
  const [otherKey, otherValue] = mapElements(name, second);
  if (
    key.type !== 'unknown' &&
    otherKey.type !== 'unknown' &&
    key.type !== otherKey.type
  ) {
    throw invalidArgument(
      'MAP_ZIP_WITH requires maps with matching key types',
    );
  }
  const bound = bindLambda(args[2], [key, value, otherValue], context, name);
  const result = valueType(bound.expression.body, bound.context, readers);
  return { ...mapResult(key, result), lambdas: [bound] };
}

function computeHigherOrderPlan(
  expression: ExprCall,
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): HigherOrderPlan {
  const { args } = expression;
  const name = expression.function.name;
  const expected = argumentCounts(name);
  if (
    !expected.includes(args.length) ||
    expression.over ||
    expression.distinct ||
    expression.filter ||
    expression.ignoreNulls !== undefined
  ) {
    throw invalidArgument(`Invalid arguments for ${name.toUpperCase()}`);
  }
  const source = valueType(args[0], context, readers);
  const lambda = (
    index: number,
    types: readonly ValueType[],
    optionalLast = false,
  ) => bindLambda(args[index], types, context, name, optionalLast);
  const result = (bound: BoundLambda) =>
    valueType(bound.expression.body, bound.context, readers);
  const predicate = (bound: BoundLambda) => {
    requireBooleanType(readers.typeOf(bound.expression.body, bound.context));
    return bound;
  };
  const index: ValueType = { type: 'integer', field: 'int' };
  if (name === 'array_sort') {
    const element = listElement(source, name);
    const bound = lambda(1, [element, element]);
    const comparison = readers.typeOf(bound.expression.body, bound.context);
    if (comparison !== 'integer' && comparison !== 'unknown') {
      throw invalidArgument('ARRAY_SORT comparator must return an integer');
    }
    return { ...source, lambdas: [bound] };
  }
  if (
    name === 'transform' ||
    name === 'filter' ||
    name === 'exists' ||
    name === 'forall'
  ) {
    const element = listElement(source, name);
    const indexed = name === 'transform' || name === 'filter';
    const bound = lambda(1, indexed ? [element, index] : [element], indexed);
    if (name !== 'transform') {
      predicate(bound);
    }
    const output = arrayPredicateResult(name, source, result(bound));
    return { ...output, lambdas: [bound] };
  }
  if (name === 'aggregate' || name === 'reduce') {
    return foldPlan(args, context, readers, name, source);
  }
  if (name === 'zip_with') {
    const second = valueType(args[1], context, readers);
    const bound = lambda(2, [
      listElement(source, name),
      listElement(second, name),
    ]);
    return { ...listResult(result(bound)), lambdas: [bound] };
  }
  if (name === 'map_zip_with') {
    return mapZipPlan(args, context, readers, name, source);
  }
  const [key, value] = mapElements(name, source);
  const bound = lambda(1, [key, value]);
  if (name === 'map_filter') {
    return { ...source, lambdas: [predicate(bound)] };
  }
  return {
    ...(name === 'transform_keys'
      ? mapResult(result(bound), value)
      : mapResult(key, result(bound))),
    lambdas: [bound],
  };
}

export function higherOrderPlan(
  expression: ExprCall,
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): HigherOrderPlan {
  let cache = plans.get(context);
  if (!cache) {
    cache = new WeakMap();
    plans.set(context, cache);
  }
  let plan = cache.get(expression);
  if (!plan) {
    plan = computeHigherOrderPlan(expression, context, readers);
    cache.set(expression, plan);
  }
  return plan;
}
