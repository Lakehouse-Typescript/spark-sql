import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  Evaluate, ExpressionContext, SubqueryExpression,
} from '../../../src/expression/expression.ts';
import type { Expr } from '../../../src/parser/ast.ts';
import {
  hasSubqueryExpression,
} from '../../../src/query/subquery/subquery-evaluate.ts';

test('tracks subqueries as planning adds and computes expressions', () => {
  const left: Expr = { type: 'boolean', value: true };
  const right: Expr = { type: 'boolean', value: false };
  const expression: Expr = { type: 'binary', op: 'AND', left, right };
  const subqueries = new Map<Expr, SubqueryExpression>();
  const computed = new Map<Expr, Evaluate>();
  const context: ExpressionContext = {
    columns: [], parameters: [], subqueries, computed,
  };
  const subquery: SubqueryExpression = {
    type: 'boolean',
    outerExpressions: [],
    compile: () => () => true,
    async prepare() { return true; },
  };
  assert.equal(hasSubqueryExpression(expression, context), false);
  subqueries.set(right, subquery);
  assert.equal(hasSubqueryExpression(expression, context), true);
  computed.set(right, () => false);
  assert.equal(hasSubqueryExpression(expression, context), false);
  subqueries.set(left, subquery);
  assert.equal(hasSubqueryExpression(expression, context), true);
  computed.set(expression, () => false);
  assert.equal(hasSubqueryExpression(expression, context), false);
});
