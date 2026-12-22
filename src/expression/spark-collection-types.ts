import type { Expr, ExprCall } from '../parser/ast.ts';
import { icebergNestedType } from '../iceberg/scan/read-values.ts';
import type { IcebergFieldType } from '../table-source/source.ts';
import type { SqlType } from '../values/values.ts';
import type {
  ExpressionContext,
  ExpressionTypeReaders,
} from './expression-context.ts';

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

function field(
  expression: Expr | undefined,
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): IcebergFieldType | undefined {
  return (
    expression &&
    (readers.fieldTypeOf(expression, context) ??
      primitiveFields[readers.typeOf(expression, context)])
  );
}

function list(
  element: IcebergFieldType | undefined,
): IcebergFieldType | undefined {
  return element === undefined
    ? undefined
    : { type: 'list', element, 'element-required': false };
}

export function collectionFieldType(
  expression: ExprCall,
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): IcebergFieldType | undefined {
  const { args } = expression;
  const name = expression.function.name;
  const source = field(args[0], context, readers);
  const nested = icebergNestedType(source);
  if (name.startsWith('map_')) {
    return mapFieldType(name, nested, args, context, readers);
  }
  if (name === 'arrays_zip') {
    return zipFieldType(args, context, readers);
  }
  if (
    [
      'element_at',
      'try_element_at',
      'get',
      'array_min',
      'array_max',
    ].includes(name)
  ) {
    if (nested?.type === 'list') {
      return nested.element;
    }
    if (nested?.type === 'map') {
      return nested.value;
    }
    return;
  }
  if (name === 'array_repeat') {
    return list(source);
  }
  if (name === 'flatten') {
    const inner =
      nested?.type === 'list' ? icebergNestedType(nested.element) : undefined;
    return inner?.type === 'list' ? inner : undefined;
  }
  if (
    [
      'array_distinct',
      'array_union',
      'array_intersect',
      'array_except',
      'array_compact',
      'array_append',
      'array_prepend',
      'array_insert',
      'sort_array',
      'array_sort',
      'slice',
    ].includes(name)
  ) {
    return source;
  }
  return undefined;
}

function zipFieldType(
  args: readonly Expr[],
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): IcebergFieldType | undefined {
  const fields = args.map((argument, index) => {
    const collection = icebergNestedType(field(argument, context, readers));
    const name =
      argument.type === 'ref' || argument.type === 'field'
        ? argument.name
        : String(index);
    return {
      name,
      type: collection?.type === 'list' ? collection.element : 'unknown',
    };
  });
  return list({ type: 'struct', fields });
}

function mapFieldType(
  name: string,
  nested: ReturnType<typeof icebergNestedType>,
  args: readonly Expr[],
  context: ExpressionContext,
  readers: ExpressionTypeReaders,
): IcebergFieldType | undefined {
  switch (name) {
    case 'map_concat':
      return nested;
    case 'map_keys':
      return list(nested?.type === 'map' ? nested.key : undefined);
    case 'map_values':
      return list(nested?.type === 'map' ? nested.value : undefined);
    case 'map_entries':
      return nested?.type === 'map'
        ? list({
            type: 'struct',
            fields: [
              { name: 'key', type: nested.key },
              { name: 'value', type: nested.value },
            ],
          })
        : undefined;
    case 'map_from_arrays': {
      const values = icebergNestedType(field(args[1], context, readers));
      return nested?.type === 'list' && values?.type === 'list'
        ? {
            type: 'map',
            key: nested.element,
            value: values.element,
            'value-required': false,
          }
        : undefined;
    }
    case 'map_from_entries': {
      const entry =
        nested?.type === 'list'
          ? icebergNestedType(nested.element)
          : undefined;
      const [key, value] = entry?.type === 'struct' ? entry.fields : [];
      return key && value
        ? {
            type: 'map',
            key: key.type,
            value: value.type,
            'value-required': false,
          }
        : undefined;
    }
    default:
      return undefined;
  }
}
