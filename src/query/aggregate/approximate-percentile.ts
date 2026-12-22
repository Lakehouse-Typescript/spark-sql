import { invalidArgument } from '../../shared/errors.ts';
import { requireValue } from '../../shared/require-value.ts';
import type { ExprCall } from '../../parser/ast.ts';
import {
  compileExpression, expressionType, isConstant,
} from '../../expression/expression.ts';
import type { ExpressionContext } from '../../expression/expression.ts';
import { compare, isDecimal, isList, sqlNumber } from '../../values/values.ts';
import type { SqlType, SqlValue } from '../../values/values.ts';
import { valueBytes } from '../../runtime/working-memory.ts';
import type { MemoryReservation } from '../../runtime/working-memory.ts';
import { eraseAggregateState } from './aggregate-functions.ts';
import type { AggregateKernel } from './aggregate-functions.ts';

type Value = Exclude<SqlValue, null>;

interface Sample {
  readonly value: Value;
  readonly gap: number;
  readonly delta: number;
}

interface Summary {
  count: number;
  head: Value[];
  samples: Sample[];
  memory?: MemoryReservation;
}

const headSize = 4096;
const compressThreshold = 10000;
const sampleBytes = 48;

function itemAt<T>(items: readonly T[], index: number): T {
  return requireValue(items[index], 'Invalid percentile summary');
}

function numeric(value: SqlValue | undefined): value is Value {
  return value !== undefined && value !== null &&
    (typeof value === 'number' || typeof value === 'bigint' ||
      isDecimal(value));
}

function percentageValue(value: SqlValue | undefined, label: string): number {
  if (!numeric(value)) {
    throw invalidArgument(`${label} percentage must be numeric`);
  }
  const result = sqlNumber(value);
  if (!Number.isFinite(result) || result < 0 || result > 1) {
    throw invalidArgument(`${label} percentage must be between 0 and 1`);
  }
  return result;
}

// Greenwald–Khanna summaries, with the merge and query rules used by Spark.
function compress(
  samples: readonly Sample[],
  threshold: number,
  discard?: (value: Value) => void,
): Sample[] {
  if (samples.length < 2) {
    return [...samples];
  }
  const reversed: Sample[] = [];
  let head = itemAt(samples, samples.length - 1);
  for (let index = samples.length - 2; index >= 1; index--) {
    const sample = itemAt(samples, index);
    if (sample.gap + head.gap + head.delta < threshold) {
      head = { ...head, gap: head.gap + sample.gap };
      discard?.(sample.value);
    } else {
      reversed.push(head);
      head = sample;
    }
  }
  reversed.push(head, itemAt(samples, 0));
  return reversed.reverse();
}

function flush(summary: Summary, error: number, force: boolean): void {
  if (summary.head.length === 0) {
    if (force) {
      summary.samples = compress(summary.samples, 2 * error * summary.count,
        (value) => summary.memory?.adjust(-sampleBytes - valueBytes(value)));
    }
    return;
  }
  const head = summary.head.sort(compare);
  const samples: Sample[] = [];
  let index = 0;
  let count = summary.count - head.length;
  for (let position = 0; position < head.length; position++) {
    const value = itemAt(head, position);
    while (index < summary.samples.length &&
      compare(itemAt(summary.samples, index).value, value) <= 0) {
      samples.push(itemAt(summary.samples, index++));
    }
    count++;
    const edge = samples.length === 0 ||
      (index === summary.samples.length && position === head.length - 1);
    samples.push({
      value, gap: 1, delta: edge ? 0 : Math.floor(2 * error * count),
    });
  }
  while (index < summary.samples.length) {
    samples.push(itemAt(summary.samples, index++));
  }
  summary.head = [];
  summary.samples = force || samples.length >= compressThreshold
    ? compress(samples, 2 * error * summary.count,
      (value) => summary.memory?.adjust(-sampleBytes - valueBytes(value)))
    : samples;
}

function quantile(
  samples: readonly Sample[], count: number, error: number, percentage: number,
): Value {
  if (percentage <= error) {
    return itemAt(samples, 0).value;
  }
  if (percentage >= 1 - error) {
    return itemAt(samples, samples.length - 1).value;
  }
  const rank = Math.ceil(percentage * count);
  const maxUncertainty = samples.reduce(
    (max, sample) => Math.max(max, sample.gap + sample.delta), 0,
  );
  const tolerance = Math.floor(maxUncertainty / 2);
  let minRank = itemAt(samples, 0).gap;
  for (let index = 0; index < samples.length - 1; index++) {
    const sample = itemAt(samples, index);
    if (minRank + sample.delta - tolerance <= rank &&
      rank <= minRank + tolerance) {return sample.value;}
    minRank += itemAt(samples, index + 1).gap;
  }
  return itemAt(samples, samples.length - 1).value;
}

export function approximatePercentileKernel(
  percentage: SqlValue | undefined,
  accuracy: SqlValue | undefined,
  accuracyType: SqlType | undefined,
  label: string,
): AggregateKernel<object> {
  const arrayResult = percentage !== undefined && isList(percentage);
  const percentages = arrayResult
    ? percentage.elements.map((value) => percentageValue(value, label))
    : [percentageValue(percentage, label)];
  let accuracyValue = 10000;
  if (accuracy !== undefined) {
    if ((accuracyType !== 'integer' && accuracyType !== 'bigint') ||
      !numeric(accuracy)) {
      throw invalidArgument(`${label} accuracy must be a positive integer`);
    }
    accuracyValue = sqlNumber(accuracy);
    if (!Number.isSafeInteger(accuracyValue) || accuracyValue < 1 ||
      accuracyValue > 2147483647) {
      throw invalidArgument(
        `${label} accuracy must be between 1 and 2147483647`,
      );
    }
  }
  const error = 1 / accuracyValue;
  const kernel: AggregateKernel<Summary> = {
    create: () => ({ count: 0, head: [], samples: [] }),
    add(summary, value, _other, memory) {
      if (value === null) {
        return;
      }
      if (memory) {
        summary.memory = memory;
      }
      memory?.value(value, sampleBytes);
      summary.head.push(value);
      summary.count++;
      if (summary.head.length >= headSize) {
        flush(summary, error, false);
      }
    },
    merge(left, right) {
      if (left.count === 0) {
        return right;
      }
      if (right.count === 0) {
        return left;
      }
      flush(left, error, true);
      flush(right, error, true);
      const samples: Sample[] = [];
      const leftDelta = Math.floor(2 * error * right.count);
      const rightDelta = Math.floor(2 * error * left.count);
      let a = 0;
      let b = 0;
      while (a < left.samples.length && b < right.samples.length) {
        if (compare(
          itemAt(left.samples, a).value, itemAt(right.samples, b).value,
        ) < 0) {
          const sample = itemAt(left.samples, a++);
          samples.push({
            ...sample, delta: sample.delta + (b > 0 ? leftDelta : 0),
          });
        } else {
          const sample = itemAt(right.samples, b++);
          samples.push({
            ...sample, delta: sample.delta + (a > 0 ? rightDelta : 0),
          });
        }
      }
      while (a < left.samples.length) {
        samples.push(itemAt(left.samples, a++));
      }
      while (b < right.samples.length) {
        samples.push(itemAt(right.samples, b++));
      }
      const count = left.count + right.count;
      const merged = compress(samples, 2 * error * count);
      const memory = left.memory ?? right.memory;
      if (memory) {
        for (const sample of merged) {
          memory.value(sample.value, sampleBytes);
        }
      }
      return {
        count, head: [], samples: merged, ...(memory ? { memory } : {}),
      };
    },
    finish(summary) {
      if (summary.count === 0) {
        return null;
      }
      flush(summary, error, true);
      const values = percentages.map((p) =>
        quantile(summary.samples, summary.count, error, p));
      return arrayResult
        ? { kind: 'list', elements: values } : itemAt(values, 0);
    },
  };
  return eraseAggregateState(kernel);
}

export function bindApproximatePercentile(
  call: ExprCall, context: ExpressionContext, label: string,
): AggregateKernel<object> {
  const args = call.args.slice(1).map((argument) => {
    if (!isConstant(argument, context)) {
      throw invalidArgument(
        `${label} percentage and accuracy must be constant`,
      );
    }
    return compileExpression(argument, context)([]);
  });
  const accuracyType = call.args[2]
    ? expressionType(call.args[2], context) : undefined;
  return approximatePercentileKernel(args[0], args[1], accuracyType, label);
}
