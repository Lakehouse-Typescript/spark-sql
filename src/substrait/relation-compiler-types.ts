import type { CompiledRelation, FieldSql, FunctionMap } from './plan-utils.ts';

export interface CompilerContext {
  readonly functions: FunctionMap;
  readonly active: Set<object>;
  readonly outerFields: readonly FieldSql[];
  readonly prefix: string;
}

export type RelationCompiler = (
  relation: unknown,
  context: CompilerContext,
  path: string,
) => CompiledRelation;
