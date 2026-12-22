import { invalidArgument } from '../shared/errors.ts';
import { isMap, isStruct, keyPart } from '../values/values.ts';
import type { SqlMap, SqlType, SqlValue } from '../values/values.ts';
import { arity, requireType, strict } from './scalar-signature.ts';
import type { ScalarCall } from './scalar-signature.ts';
import { array, list, requireArrays } from './spark-collection-utils.ts';

const mapTypes = new Set<SqlType>(['map', 'unknown']);

function map(value: SqlValue): SqlMap {
  if (!isMap(value)) {
    throw invalidArgument('Expected a map');
  }
  return value;
}

function checkedMap(
  entries: readonly (readonly [SqlValue, SqlValue])[],
): SqlMap {
  const keys = new Set<string>();
  for (const [key] of entries) {
    if (key === null) {
      throw invalidArgument('MAP keys cannot be NULL');
    }
    const encoded = keyPart(key);
    if (keys.has(encoded)) {
      throw invalidArgument('MAP keys must be unique');
    }
    keys.add(encoded);
  }
  return { kind: 'map', entries };
}

function mapFromEntries(args: readonly SqlType[]): ScalarCall {
  requireArrays('map_from_entries', args, 1);
  return strict('map', ([value = null]) => {
    const entries: [SqlValue, SqlValue][] = [];
    for (const entry of array(value).elements) {
      if (entry === null) {
        return null;
      }
      if (!isStruct(entry)) {
        throw invalidArgument(
          'MAP_FROM_ENTRIES requires an array of structs',
        );
      }
      const fields = Object.values(entry.fields);
      if (fields.length !== 2) {
        throw invalidArgument('MAP_FROM_ENTRIES requires two-field structs');
      }
      entries.push([fields[0] ?? null, fields[1] ?? null]);
    }
    return checkedMap(entries);
  });
}

export function mapScalar(
  name: string,
  args: readonly SqlType[],
): ScalarCall | undefined {
  switch (name) {
    case 'map_keys':
    case 'map_values':
    case 'map_entries':
      arity(name, args, 1);
      requireType(name, args, mapTypes, 'map');
      return strict('list', ([value = null]) =>
        list(
          map(value).entries.map(([key, item]) => {
            if (name === 'map_keys') {
              return key;
            }
            if (name === 'map_values') {
              return item;
            }
            return { kind: 'struct', fields: { key, value: item } };
          }),
        ),
      );
    case 'map_from_arrays':
      requireArrays(name, args, 2);
      return strict('map', ([keys = null, values = null]) => {
        const k = array(keys).elements;
        const v = array(values).elements;
        if (k.length !== v.length) {
          throw invalidArgument(
            'MAP_FROM_ARRAYS requires arrays of equal length',
          );
        }
        return checkedMap(k.map((key, index) => [key, v[index] ?? null]));
      });
    case 'map_from_entries':
      return mapFromEntries(args);
    case 'map_concat':
      arity(name, args, 0, Number.MAX_SAFE_INTEGER);
      requireType(name, args, mapTypes, 'map');
      return strict('map', (values) =>
        checkedMap(values.flatMap((value) => map(value).entries)),
      );
    case 'map_contains_key':
      arity(name, args, 2);
      requireType(name, args.slice(0, 1), mapTypes, 'map');
      return strict('boolean', ([value = null, key = null]) =>
        map(value).entries.some(
          ([candidate]) => keyPart(candidate) === keyPart(key),
        ),
      );
    default:
      return undefined;
  }
}
