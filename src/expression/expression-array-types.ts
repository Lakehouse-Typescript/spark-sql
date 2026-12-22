import type { Expr, ExprCall } from '../parser/ast.ts';
import type { IcebergFieldType } from '../table-source/source.ts';
import type { SqlType } from '../values/values.ts';
import type {
  ExpressionContext, ExpressionTypeReaders,
} from './expression-context.ts';
import { sparkArrayElementType } from './spark-scalar.ts';

export const primitiveFieldTypes: Partial<Record<SqlType, string>> = {
  integer: 'int', bigint: 'long', double: 'double', boolean: 'boolean',
  string: 'string', date: 'date', timestamp: 'timestamp',
  timestamptz: 'timestamptz',
};

export function nativeArrayCallFieldType(
  expression: ExprCall,
  context: ExpressionContext,
  readers: ExpressionTypeReaders & {
    primitiveFieldType: (expression: Expr, context: ExpressionContext) =>
      IcebergFieldType | undefined;
  },
): IcebergFieldType | undefined {
  const argument = expression.args[0];
  if (!argument) {return;}
  let element = readers.primitiveFieldType(argument, context);
  if (expression.function.name === 'array') {
    const types = expression.args.map((item) => readers.typeOf(item, context));
    const common = sparkArrayElementType(types);
    const primitive = primitiveFieldTypes[common];
    const floats = common === 'double' && expression.args.every(
      (item, index) => types[index] === 'unknown' ||
        readers.fieldTypeOf(item, context) === 'float',
    );
    if (floats) {element = 'float';}
    else if (primitive) {element = primitive;}
    else if (!element) {
      const known = expression.args.find(
        (_, index) => types[index] !== 'unknown',
      );
      if (known) {element = readers.primitiveFieldType(known, context);}
    }
  }
  return element
    ? {
      type: 'list',
      element,
      'element-required': expression.function.name === 'sequence',
    }
    : undefined;
}

