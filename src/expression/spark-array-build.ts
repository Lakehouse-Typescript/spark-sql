import { invalidArgument } from '../shared/errors.ts';
import { checkStringLength } from '../runtime/limits.ts';
import { sqlString } from '../values/values.ts';
import type { SqlType, SqlValue } from '../values/values.ts';
import {
  arity,
  integerArgumentTypes,
  requireType,
  strict,
} from './scalar-signature.ts';
import type { ScalarCall } from './scalar-signature.ts';
import {
  array,
  index,
  insert,
  list,
  listTypes,
  requireArrays,
  sequenceLength,
} from './spark-collection-utils.ts';

export function arrayBuildScalar(
  name: string,
  args: readonly SqlType[],
  maxStringLength: number,
  maxSequenceLength: number,
  argumentNames?: readonly string[],
): ScalarCall | undefined {
  switch (name) {
    case 'array_repeat':
      arity(name, args, 2);
      requireType(name, args.slice(1), integerArgumentTypes, 'integer count');
      return {
        type: 'list',
        evaluate([value = null, count = null]) {
          if (count === null) {
            return null;
          }
          const length = Math.max(0, index(count));
          sequenceLength(length, maxSequenceLength, name);
          return list(Array<SqlValue>(length).fill(value));
        },
      };
    case 'array_insert':
      arity(name, args, 3);
      requireType(name, args.slice(0, 1), listTypes, 'array');
      requireType(
        name,
        args.slice(1, 2),
        integerArgumentTypes,
        'integer index',
      );
      return {
        type: 'list',
        evaluate([value = null, position = null, item = null]) {
          return value === null || position === null
            ? null
            : insert(array(value), index(position), item, maxSequenceLength);
        },
      };
    case 'arrays_zip': {
      arity(name, args, 1, Number.MAX_SAFE_INTEGER);
      requireType(name, args, listTypes, 'array');
      const names = args.map(
        (_, index) => argumentNames?.[index] ?? String(index),
      );
      if (new Set(names).size !== names.length) {
        throw invalidArgument('ARRAYS_ZIP requires distinct field names');
      }
      return strict('list', (values) => {
        const arrays = values.map((value) => array(value).elements);
        const length = arrays.reduce(
          (maximum, items) => Math.max(maximum, items.length),
          0,
        );
        sequenceLength(length, maxSequenceLength, name);
        return list(
          Array.from({ length }, (_, index) => ({
            kind: 'struct',
            fields: Object.fromEntries(
              names.map((field, column) => [
                field,
                arrays[column]?.[index] ?? null,
              ]),
            ),
          })),
        );
      });
    }
    case 'array_join':
      arity(name, args, 2, 3);
      requireType(name, args.slice(0, 1), listTypes, 'array');
      requireType(
        name,
        args.slice(1),
        new Set(['string', 'unknown']),
        'string',
      );
      return strict(
        'string',
        ([value = null, delimiter = null, replacement = null]) => {
          if (
            typeof delimiter !== 'string' ||
            (replacement !== null && typeof replacement !== 'string')
          ) {
            throw invalidArgument('ARRAY_JOIN requires string separators');
          }
          const parts: string[] = [];
          let length = 0;
          for (const item of array(value).elements) {
            if (item === null && args.length < 3) {
              continue;
            }
            const part =
              item === null ? (replacement ?? '') : sqlString(item);
            length += part.length + (parts.length ? delimiter.length : 0);
            checkStringLength(length, maxStringLength, name);
            parts.push(part);
          }
          return parts.join(delimiter);
        },
      );
    case 'array_size':
      requireArrays(name, args, 1);
      return strict(
        'integer',
        ([value = null]) => array(value).elements.length,
      );
    default:
      return undefined;
  }
}
