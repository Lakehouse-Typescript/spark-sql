import { invalidArgument, SqlError } from '../shared/errors.ts';
import { defaultMaxStringLength } from '../runtime/limits.ts';
import { compare, isMap, keyPart } from '../values/values.ts';
import type { SqlRow, SqlType, SqlValue } from '../values/values.ts';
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
  list,
  listTypes,
  requireArrays,
} from './spark-collection-utils.ts';
import { arrayBuildScalar } from './spark-array-build.ts';
import { mapScalar } from './spark-map-scalar.ts';

const collectionTypes = new Set<SqlType>(['list', 'map', 'unknown']);
const functions = new Set([
  'array_distinct',
  'array_union',
  'array_intersect',
  'array_except',
  'array_compact',
  'array_append',
  'array_prepend',
  'arrays_overlap',
  'array_position',
  'array_min',
  'array_max',
  'sort_array',
  'array_sort',
  'slice',
  'flatten',
  'element_at',
  'try_element_at',
  'get',
  'map_keys',
  'map_values',
  'map_entries',
  'map_from_arrays',
  'map_from_entries',
  'map_concat',
  'map_contains_key',
  'array_repeat',
  'array_join',
  'array_size',
  'array_insert',
  'arrays_zip',
]);

export function isCollectionScalar(name: string): boolean {
  return functions.has(name);
}

function distinct(values: SqlRow): SqlValue[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = keyPart(value);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function sorted(
  values: SqlRow,
  ascending: boolean,
  nullsFirst: boolean,
): SqlValue[] {
  return [...values].sort((left, right) => {
    if (left === null || right === null) {
      return left === right
        ? 0
        : (left === null ? -1 : 1) * (nullsFirst ? 1 : -1);
    }
    return compare(left, right) * (ascending ? 1 : -1);
  });
}

function arraySet(name: string, args: readonly SqlType[]): ScalarCall {
  requireArrays(name, args, 2);
  return strict('list', ([left = null, right = null]) => {
    const a = array(left).elements;
    const b = array(right).elements;
    if (name === 'array_union') {
      return list(distinct([...a, ...b]));
    }
    const keys = new Set(b.map(keyPart));
    return list(
      distinct(a).filter(
        (value) => keys.has(keyPart(value)) === (name === 'array_intersect'),
      ),
    );
  });
}

function elementAt(name: string, args: readonly SqlType[]): ScalarCall {
  arity(name, args, 2);
  requireType(
    name,
    [args[0] ?? 'unknown'],
    name === 'get' ? listTypes : collectionTypes,
    'array or map',
  );
  if (name === 'get' || args[0] === 'list') {
    requireType(name, args.slice(1), integerArgumentTypes, 'integer index');
  }
  return strict('unknown', ([collection = null, key = null]) => {
    if (isMap(collection) && name !== 'get') {
      return (
        collection.entries.find(
          ([candidate]) => keyPart(candidate) === keyPart(key),
        )?.[1] ?? null
      );
    }
    const elements = array(collection).elements;
    const position = index(key);
    if (name === 'get') {
      return elements[position] ?? null;
    }
    if (position === 0) {
      throw invalidArgument(`${name.toUpperCase()} index cannot be zero`);
    }
    const offset = position < 0 ? elements.length + position : position - 1;
    if (offset < 0 || offset >= elements.length) {
      if (name === 'try_element_at') {
        return null;
      }
      throw new SqlError(
        'INVALID_ARRAY_INDEX',
        `Array index ${position} is out of bounds for length ` +
          `${elements.length}`,
      );
    }
    return elements[offset] ?? null;
  });
}

function arrayQueryScalar(
  name: string,
  args: readonly SqlType[],
): ScalarCall | undefined {
  switch (name) {
    case 'array_distinct':
    case 'array_compact':
      requireArrays(name, args, 1);
      return strict('list', ([value = null]) => {
        const elements = array(value).elements;
        return list(
          name === 'array_distinct'
            ? distinct(elements)
            : elements.filter((item) => item !== null),
        );
      });
    case 'array_append':
    case 'array_prepend':
      arity(name, args, 2);
      requireType(name, args.slice(0, 1), listTypes, 'array');
      return {
        type: 'list',
        evaluate([collection = null, value = null]) {
          if (collection === null) {
            return null;
          }
          const elements = array(collection).elements;
          return list(
            name === 'array_append'
              ? [...elements, value]
              : [value, ...elements],
          );
        },
      };
    case 'arrays_overlap':
      requireArrays(name, args, 2);
      return strict('boolean', ([left = null, right = null]) => {
        const a = array(left).elements;
        const b = array(right).elements;
        const keys = new Set(
          a.filter((value) => value !== null).map(keyPart),
        );
        if (b.some((value) => value !== null && keys.has(keyPart(value)))) {
          return true;
        }
        return a.length && b.length && (a.includes(null) || b.includes(null))
          ? null
          : false;
      });
    case 'array_position':
      arity(name, args, 2);
      requireType(name, args.slice(0, 1), listTypes, 'array');
      return strict('bigint', ([value = null, sought = null]) => {
        const key = keyPart(sought);
        return BigInt(
          array(value).elements.findIndex(
            (item) => item !== null && keyPart(item) === key,
          ) + 1,
        );
      });
    case 'array_min':
    case 'array_max':
      requireArrays(name, args, 1);
      return strict('unknown', ([value = null]) => {
        let best: SqlValue = null;
        for (const item of array(value).elements) {
          if (
            item !== null &&
            (best === null ||
              compare(item, best) < 0 === (name === 'array_min'))
          ) {
            best = item;
          }
        }
        return best;
      });
    case 'sort_array':
    case 'array_sort':
      arity(name, args, 1, name === 'sort_array' ? 2 : 1);
      requireType(name, args.slice(0, 1), listTypes, 'array');
      requireType(
        name,
        args.slice(1),
        new Set(['boolean', 'unknown']),
        'boolean',
      );
      return strict('list', ([value = null, direction = true]) => {
        const ascending = direction === true;
        return list(
          sorted(
            array(value).elements,
            ascending,
            name === 'sort_array' && ascending,
          ),
        );
      });
    default:
      return undefined;
  }
}

function arrayShapeScalar(
  name: string,
  args: readonly SqlType[],
): ScalarCall | undefined {
  switch (name) {
    case 'slice':
      arity(name, args, 3);
      requireType(name, args.slice(0, 1), listTypes, 'array');
      requireType(name, args.slice(1), integerArgumentTypes, 'integer');
      return strict('list', ([value = null, start = null, count = null]) => {
        const elements = array(value).elements;
        const position = index(start);
        const length = index(count);
        if (position === 0 || length < 0) {
          throw invalidArgument(
            'SLICE requires a nonzero start and nonnegative length',
          );
        }
        const offset =
          position > 0 ? position - 1 : elements.length + position;
        if (offset < 0 || offset >= elements.length) {
          return list([]);
        }
        return list(elements.slice(offset, offset + length));
      });
    case 'flatten':
      requireArrays(name, args, 1);
      return strict('list', ([value = null]) => {
        const result: SqlValue[] = [];
        for (const item of array(value).elements) {
          if (item === null) {
            return null;
          }
          for (const element of array(item).elements) {
            result.push(element);
          }
        }
        return list(result);
      });
    default:
      return undefined;
  }
}

export function sparkCollectionScalar(
  name: string,
  args: readonly SqlType[],
  maxStringLength = defaultMaxStringLength,
  maxSequenceLength = 1_000_000,
  argumentNames?: readonly string[],
): ScalarCall | undefined {
  if (!isCollectionScalar(name)) {
    return undefined;
  }
  const other =
    arrayQueryScalar(name, args) ??
    arrayShapeScalar(name, args) ??
    mapScalar(name, args) ??
    arrayBuildScalar(
      name,
      args,
      maxStringLength,
      maxSequenceLength,
      argumentNames,
    );
  if (other) {
    return other;
  }
  switch (name) {
    case 'array_union':
    case 'array_intersect':
    case 'array_except':
      return arraySet(name, args);
    case 'element_at':
    case 'try_element_at':
    case 'get':
      return elementAt(name, args);
    default:
      return undefined;
  }
}
