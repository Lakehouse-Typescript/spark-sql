import { invalidArgument } from '../shared/errors.ts';
import { isList, isMap, keyPart, truth } from '../values/values.ts';
import type { SqlList, SqlMap, SqlRow, SqlValue } from '../values/values.ts';

type Lambda = (values: SqlRow) => SqlValue;

function array(value: SqlValue): SqlList {
  if (!isList(value)) {
    throw invalidArgument('Expected an array');
  }
  return value;
}

function map(value: SqlValue): SqlMap {
  if (!isMap(value)) {
    throw invalidArgument('Expected a map');
  }
  return value;
}

function uniqueMap(entries: [SqlValue, SqlValue][]): SqlMap {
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

function mapZip(left: SqlMap, right: SqlMap, combine: Lambda): SqlMap {
  const other = new Map(
    right.entries.map(entry => [keyPart(entry[0]), entry]),
  );
  const entries: [SqlValue, SqlValue][] = [];
  for (const [key, value] of left.entries) {
    const encoded = keyPart(key);
    entries.push([
      key,
      combine([key, value, other.get(encoded)?.[1] ?? null]),
    ]);
    other.delete(encoded);
  }
  for (const [key, value] of other.values()) {
    entries.push([key, combine([key, null, value])]);
  }
  return uniqueMap(entries);
}

export function evaluateHigherOrder(
  name: string,
  read: (index: number) => SqlValue,
  lambdas: readonly Lambda[],
): SqlValue {
  const source = read(0);
  if (source === null) {
    return null;
  }
  const [apply] = lambdas;
  if (!apply) {throw invalidArgument('Missing lambda expression');}
  switch (name) {
    case 'transform':
      return {
        kind: 'list',
        elements: array(source).elements.map((value, index) =>
          apply([value, index]),
        ),
      };
    case 'filter':
      return {
        kind: 'list',
        elements: array(source).elements.filter(
          (value, index) => truth(apply([value, index])) === true,
        ),
      };
    case 'array_sort':
      return {
        kind: 'list',
        elements: [...array(source).elements].sort((left, right) => {
          const result = apply([left, right]);
          if (
            result === null ||
            typeof result !== 'number' ||
            !Number.isInteger(result)
          ) {
            throw invalidArgument(
              'ARRAY_SORT comparator must return a non-null integer',
            );
          }
          return result;
        }),
      };
    case 'exists':
    case 'forall': {
      const all = name === 'forall';
      let unknown = false;
      for (const value of array(source).elements) {
        const result = truth(apply([value]));
        if (result === !all) {
          return !all;
        }
        if (result === null) {
          unknown = true;
        }
      }
      return unknown ? null : all;
    }
    case 'aggregate':
    case 'reduce': {
      let state = read(1);
      for (const value of array(source).elements) {
        state = apply([state, value]);
      }
      return lambdas[1] ? lambdas[1]([state]) : state;
    }
    case 'zip_with': {
      const second = read(1);
      if (second === null) {
        return null;
      }
      const left = array(source).elements;
      const right = array(second).elements;
      return {
        kind: 'list',
        elements: Array.from(
          { length: Math.max(left.length, right.length) },
          (_, index) => apply([left[index] ?? null, right[index] ?? null]),
        ),
      };
    }
    case 'map_filter':
      return uniqueMap(
        map(source)
          .entries.filter(
            ([key, value]) => truth(apply([key, value])) === true,
          )
          .map(([key, value]) => [key, value]),
      );
    case 'transform_keys':
      return uniqueMap(
        map(source).entries.map(([key, value]) => [
          apply([key, value]),
          value,
        ]),
      );
    case 'transform_values':
      return uniqueMap(
        map(source).entries.map(([key, value]) => [key, apply([key, value])]),
      );
    case 'map_zip_with': {
      const second = read(1);
      return second === null ? null : mapZip(map(source), map(second), apply);
    }
    default:
      throw invalidArgument(`Unknown higher-order function: ${name}`);
  }
}
