import type {
  Expr,
  ExprCall,
  ExprLambda,
  ExprRef,
  WindowSpecification,
} from './ast.ts';
import { identifierKey } from './identifiers.ts';

export function windowExpressions(
  specification?: WindowSpecification,
): Expr[] {
  const { partitionBy = [], orderBy = [], frame } = specification ?? {};
  const frameExpressions = frame
    ? [frame.start, frame.end].flatMap((bound) =>
        'offset' in bound ? [bound.offset] : [],
      )
    : [];
  return [
    ...partitionBy,
    ...orderBy.map(({ by }) => by),
    ...frameExpressions,
  ];
}

function caseExpressionChildren(
  expression: Extract<Expr, { type: 'case' }>,
): readonly Expr[] {
  return [
    ...(expression.value ? [expression.value] : []),
    ...expression.whens.flatMap(({ when, value }) => [when, value]),
    ...(expression.else ? [expression.else] : []),
  ];
}

function callExpressionChildren(expression: ExprCall): readonly Expr[] {
  return [
    ...expression.args,
    ...(expression.filter ? [expression.filter] : []),
    ...windowExpressions(expression.over),
  ];
}

export function expressionChildren(expression: Expr): readonly Expr[] {
  switch (expression.type) {
    case 'binary':
      return [
        expression.left,
        expression.right,
        ...(expression.escape ? [expression.escape] : []),
      ];
    case 'subscript':
      return [expression.value, expression.index];
    case 'field':
      return [expression.value];
    case 'unary':
    case 'cast':
      return [expression.operand];
    case 'ternary':
      return [expression.value, expression.lo, expression.hi];
    case 'list':
      return expression.expressions;
    case 'case':
      return caseExpressionChildren(expression);
    case 'extract':
      return [expression.from];
    case 'substring':
      return [
        expression.value,
        ...(expression.from ? [expression.from] : []),
        ...(expression.for ? [expression.for] : []),
      ];
    case 'call':
      return callExpressionChildren(expression);
    case 'lambda':
      return [expression.body];
    default:
      return [];
  }
}

export interface LambdaBinding {
  readonly lambda: ExprLambda;
  readonly scope: number;
  readonly index: number;
  readonly path: readonly string[];
}

function referenceParts(reference: ExprRef): readonly string[] {
  const table = reference.table;
  return table
    ? [...(table.path ?? (table.schema === undefined ? [] : [table.schema])),
        table.name, reference.name]
    : [reference.name];
}

function visitReferences(
  expression: Expr,
  visitReference: (reference: ExprRef, binding?: LambdaBinding) => void,
): void {
  const scopes: ExprLambda[] = [];
  const scopeIds = new Map<ExprLambda, number>();
  function visit(current: Expr): void {
    if (current.type === 'ref') {
      const [root, ...path] = referenceParts(current);
      if (root === undefined) {return visitReference(current);}
      const key = identifierKey(root);
      for (let scope = scopes.length - 1; scope >= 0; scope--) {
        const lambda = scopes[scope];
        if (!lambda) {continue;}
        const index = lambda.parameters.findIndex((name) =>
          identifierKey(name) === key,
        );
        if (index !== -1) {
          const id = scopeIds.get(lambda);
          if (id === undefined) {continue;}
          visitReference(current, {
            lambda, scope: id, index, path,
          });
          return;
        }
      }
      visitReference(current);
      return;
    }
    if (current.type === 'lambda') {
      scopeIds.set(current, scopeIds.size);
      scopes.push(current);
      visit(current.body);
      scopes.pop();
      return;
    }
    expressionChildren(current).forEach(visit);
  }
  visit(expression);
}

export function lambdaBindings(
  expression: Expr,
): ReadonlyMap<ExprRef, LambdaBinding> {
  const bindings = new Map<ExprRef, LambdaBinding>();
  visitReferences(expression, (reference, binding) => {
    if (binding) {bindings.set(reference, binding);}
  });
  return bindings;
}

export function expressionReferences(expression: Expr): ExprRef[] {
  const references: ExprRef[] = [];
  visitReferences(expression, (reference, binding) => {
    if (!binding) {references.push(reference);}
  });
  return references;
}
