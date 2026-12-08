import { invalidArgument } from '../shared/errors.ts';
import { SqlLimitError } from '../runtime/limits.ts';
import { requireValue } from '../shared/require-value.ts';
import { timestampText } from '../values/timestamp.ts';
import {
  interval,
  calendarInterval,
  isCalendarInterval,
  isIntervalSqlType,
  makeCalendarInterval,
  microsPerDay,
  toCalendarInterval,
} from '../values/interval.ts';
import {
  arithmetic,
  arithmeticType,
  compare,
  isInterval,
  isTimestamp,
  promoteValue,
  sqlString,
} from '../values/values.ts';
import type { SqlType, SqlValue } from '../values/values.ts';
import {
  arity,
  numericArgumentTypes,
  requireType,
} from './scalar-signature.ts';
import type { ScalarCall } from './scalar-signature.ts';
import { dateValue } from './spark-scalar-date.ts';

const defaultMaximumSequenceLength = 1_000_000;

function sequenceEndpoint(
  value: Exclude<SqlValue, null>,
  type: SqlType,
  dateEndpoints: boolean,
): Exclude<SqlValue, null> {
  if (dateEndpoints) {
    return dateValue(value);
  }
  if (isTimestamp(value)) {
    return value;
  }
  return timestampText(sqlString(value), type === 'timestamptz');
}

function sequenceElementType(
  firstType: SqlType,
  lastType: SqlType,
  temporal: boolean,
): SqlType {
  if (!temporal) {
    return arithmeticType('+', firstType, lastType);
  }
  if (firstType === 'timestamptz' || lastType === 'timestamptz') {
    return 'timestamptz';
  }
  if (firstType === 'timestamp' || lastType === 'timestamp') {
    return 'timestamp';
  }
  return 'date';
}

function signedBigInt(value: bigint): number {
  return Math.sign(Number(value));
}

function sequenceStepDirection(step: Exclude<SqlValue, null>): number {
  if (!isInterval(step)) {
    return compare(step, 0);
  }
  if (!isCalendarInterval(step)) {
    return signedBigInt(step.value);
  }
  const estimatedMicroseconds = step.microseconds +
    step.months * 28n * microsPerDay + step.days * microsPerDay;
  return signedBigInt(estimatedMicroseconds);
}

function defaultSequenceStep(
  temporal: boolean,
  start: Exclude<SqlValue, null>,
  direction: number,
): Exclude<SqlValue, null> {
  if (temporal) {
    return interval(BigInt(direction) * microsPerDay, 'interval day');
  }
  return typeof start === 'bigint' ? BigInt(direction) : direction;
}

function scaledSequenceInterval(
  step: Extract<Exclude<SqlValue, null>, { kind: 'interval' }>,
  count: bigint,
) {
  const calendar = toCalendarInterval(step);
  return makeCalendarInterval(
    calendar.months * count,
    calendar.days * count,
    calendar.microseconds * count,
  );
}

function sequenceRows(
  start: Exclude<SqlValue, null>,
  stop: Exclude<SqlValue, null>,
  step: Exclude<SqlValue, null>,
  resultType: SqlType,
  direction: number,
  maximumSequenceLength: number,
): SqlValue[] {
  if (direction === 0) {
    if (maximumSequenceLength === 0) {
      throw new SqlLimitError(
        'maxSequenceLength', maximumSequenceLength, 1,
        'SEQUENCE exceeds maxSequenceLength 0', 'sequence',
      );
    }
    return [start];
  }
  const elements: SqlValue[] = [];
  let current = start;
  let stepCount = 0n;
  while (
    direction > 0
      ? compare(current, stop) <= 0
      : compare(current, stop) >= 0
  ) {
    if (elements.length >= maximumSequenceLength) {
      throw new SqlLimitError(
        'maxSequenceLength', maximumSequenceLength, elements.length + 1,
        `SEQUENCE exceeds maxSequenceLength ${maximumSequenceLength}`,
        'sequence',
      );
    }
    elements.push(current);
    stepCount++;
    const next = arithmetic(
      '+',
      isInterval(step) ? start : current,
      isInterval(step) ? scaledSequenceInterval(step, stepCount) : step,
      resultType,
    );
    if (next === null || compare(next, current) === 0) {
      throw invalidArgument('SEQUENCE step does not advance the value');
    }
    current = next;
  }
  return elements;
}

function evaluateSequence(
  values: readonly SqlValue[],
  args: readonly SqlType[],
  firstType: SqlType,
  lastType: SqlType,
  temporal: boolean,
  elementType: SqlType,
  maximumSequenceLength: number,
): SqlValue {
  const [firstValue, lastValue, stepValue] = values;
  if (firstValue === null || lastValue === null || stepValue === null) {
    return null;
  }
  const first = requireValue(firstValue, 'Missing sequence start');
  const last = requireValue(lastValue, 'Missing sequence end');
  let rawStart: Exclude<SqlValue, null> = first;
  let rawStop: Exclude<SqlValue, null> = last;
  if (temporal) {
    const dateEndpoints = firstType === 'date' && lastType === 'date';
    rawStart = sequenceEndpoint(first, firstType, dateEndpoints);
    rawStop = sequenceEndpoint(last, lastType, dateEndpoints);
  }
  const start = promoteValue(rawStart, elementType);
  const stop = promoteValue(rawStop, elementType);
  const ordering = compare(start, stop);
  const defaultDirection = ordering <= 0 ? 1 : -1;
  const step = stepValue === undefined
    ? defaultSequenceStep(temporal, start, defaultDirection)
    : requireValue(stepValue, 'Missing sequence step');
  if (
    firstType === 'date' && lastType === 'date' && isInterval(step)
  ) {
    let hasDateUnit: boolean;
    if (isCalendarInterval(step)) {
      hasDateUnit = step.months !== 0n || step.days !== 0n;
    } else if (calendarInterval(step.type)) {
      hasDateUnit = step.value !== 0n;
    } else {
      hasDateUnit = step.value / microsPerDay !== 0n;
    }
    if (!hasDateUnit) {
      throw invalidArgument(
        'SEQUENCE date steps must include a nonzero month or day',
      );
    }
  }
  const stepDirection = sequenceStepDirection(step);
  if (
    (ordering < 0 && stepDirection <= 0) ||
    (ordering > 0 && stepDirection >= 0)
  ) {
    throw invalidArgument(
      `Illegal sequence boundaries: ${sqlString(start)} to ` +
        `${sqlString(stop)} by ${sqlString(step)}`,
    );
  }
  let stepType: SqlType;
  if (stepValue === undefined) {
    stepType = temporal ? 'interval day' : firstType;
  } else {
    stepType = requireValue(args[2], 'Missing sequence step type');
  }
  const resultType = arithmeticType('+', elementType, stepType);
  return { kind: 'list', elements: sequenceRows(
    start, stop, step, resultType, stepDirection, maximumSequenceLength,
  ) };
}

export function sequenceCall(
  args: readonly SqlType[],
  maximumSequenceLength = defaultMaximumSequenceLength,
): ScalarCall {
  arity('sequence', args, 2, 3);
  const firstType = requireValue(args[0], 'Missing sequence start type');
  const lastType = requireValue(args[1], 'Missing sequence end type');
  const temporalTypes = new Set<SqlType>(['date', 'timestamp', 'timestamptz']);
  const temporal = temporalTypes.has(firstType) || temporalTypes.has(lastType);
  if (temporal) {
    requireType(
      'sequence', args.slice(0, 2), temporalTypes,
      'date or timestamp endpoints',
    );
    if (args.length === 3 && !isIntervalSqlType(args[2] ?? 'unknown')) {
      throw invalidArgument('SEQUENCE temporal step must be an interval');
    }
  } else {
    requireType(
      'sequence', args.slice(0, 2), numericArgumentTypes, 'numeric endpoints',
    );
    if (args.length === 3) {
      requireType(
        'sequence', args.slice(2), numericArgumentTypes, 'numeric step',
      );
    }
  }
  const elementType = sequenceElementType(firstType, lastType, temporal);
  return {
    type: 'list',
    evaluate: (values) => evaluateSequence(
      values, args, firstType, lastType, temporal, elementType,
      maximumSequenceLength,
    ),
  };
}
