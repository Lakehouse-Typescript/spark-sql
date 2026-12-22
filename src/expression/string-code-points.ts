import { checkStringLength } from '../runtime/limits.ts';

export function sliceCodePoints(
  input: string,
  position: number,
  count?: number,
): string {
  const characters = /[\uD800-\uDFFF]/.test(input) ? Array.from(input) : input;
  const offset = position < 0
    ? characters.length + position
    : Math.max(0, position - 1);
  const first = Math.max(0, offset);
  const end = count === undefined
    ? undefined
    : Math.max(first, offset + count);
  return typeof characters === 'string'
    ? characters.slice(first, end)
    : characters.slice(first, end).join('');
}

function codePointSize(input: string, maximum: number) {
  let count = 0;
  for (const _ of input) {
    if (count === maximum) {
      return { count, exhausted: false };
    }
    count++;
  }
  return { count, exhausted: true };
}

function prefixLength(input: string, count: number): number {
  let length = 0;
  let points = 0;
  for (const point of input) {
    if (points === count) {
      break;
    }
    length += point.length;
    points++;
  }
  return length;
}

function takeCodePoints(
  input: string,
  count: number,
  maximum: number,
  operator: string,
) {
  const points: string[] = [];
  let length = 0;
  for (const point of input) {
    if (points.length === count) {
      return { points, length, exhausted: false };
    }
    points.push(point);
    length += point.length;
    checkStringLength(length, maximum, operator);
  }
  return { points, length, exhausted: true };
}

export function padCodePoints(
  input: string,
  length: number,
  fill: string,
  left: boolean,
  maximum: number,
  operator: string,
) {
  const target = Math.max(0, length);
  const sourceSize = codePointSize(input, target);
  if (!sourceSize.exhausted || sourceSize.count === target) {
    checkStringLength(prefixLength(input, target), maximum, operator);
    return takeCodePoints(input, target, maximum, operator).points.join('');
  }
  if (!fill) {
    checkStringLength(input.length, maximum, operator);
    return input;
  }
  const needed = target - sourceSize.count;
  const paddingSize = codePointSize(fill, needed);
  let padText: string;
  if (!paddingSize.exhausted || paddingSize.count === needed) {
    const paddingLength = prefixLength(fill, needed);
    checkStringLength(
      input.length + paddingLength, maximum, operator,
    );
    padText = takeCodePoints(fill, needed, maximum, operator).points.join('');
  } else {
    const repeat = Math.floor(needed / paddingSize.count);
    const remainder = needed % paddingSize.count;
    const tailLength = prefixLength(fill, remainder);
    const padLength = repeat * fill.length + tailLength;
    checkStringLength(input.length + padLength, maximum, operator);
    const tail = takeCodePoints(fill, remainder, maximum, operator).points
      .join('');
    padText = fill.repeat(repeat) + tail;
  }
  checkStringLength(input.length + padText.length, maximum, operator);
  return left ? padText + input : input + padText;
}
