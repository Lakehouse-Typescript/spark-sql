import { invalidArgument } from '../shared/errors.ts';
import { compileSubstraitRelation } from './relation-to-sql.ts';
import { functionUrn } from './expressions-to-sql.ts';
import {
  array,
  fieldFromAlias,
  hasMeaningfulValue,
  index,
  object,
  quoteIdentifier,
  string,
  type ExtensionFunction,
  type FunctionMap,
  type SqlRecord,
  type SubstraitPlanLike,
  unsupported,
} from './plan-utils.ts';

export type { SubstraitPlanLike } from './plan-utils.ts';

function checkPlanFeatures(plan: SqlRecord): void {
  const unsupportedFields = [
    'advancedExtensions',
    'expectedTypeUrls',
    'parameterBindings',
    'typeAliases',
    'namedLambdas',
  ];
  for (const key of unsupportedFields) {
    if (hasMeaningfulValue(plan[key])) {
      unsupported(`${key} are not supported yet`);
    }
  }
  if (hasMeaningfulValue(plan.executionBehavior)) {
    const behavior = object(plan.executionBehavior, 'executionBehavior');
    const mode = behavior.variableEvalMode;
    if (mode !== undefined && mode !== 0 && mode !== 1) {
      unsupported('only per-plan variable evaluation is supported');
    }
  }
}

function extensionFunctions(plan: SqlRecord): Map<number, ExtensionFunction> {
  const urns = new Map<number, string>();
  const rawUrns = array(plan.extensionUrns ?? [], 'extensionUrns');
  for (const [position, rawUrn] of rawUrns.entries()) {
    const urn = object(rawUrn, `extensionUrns[${position}]`);
    const urnPath = `extensionUrns[${position}]`;
    const anchor = index(
      urn.extensionUrnAnchor,
      `${urnPath}.extensionUrnAnchor`,
    );
    const value = string(urn.urn, `extensionUrns[${position}].urn`);
    if (urns.has(anchor)) {
      throw invalidArgument(
        `Substrait extension URN anchor ${anchor} is duplicated`,
      );
    }
    urns.set(anchor, value);
  }

  const functions = new Map<number, ExtensionFunction>();
  const declarations = array(plan.extensions ?? [], 'extensions');
  for (const [position, rawDeclaration] of declarations.entries()) {
    const declaration = object(rawDeclaration, `extensions[${position}]`);
    const mapping = declaration.mappingType;
    if (mapping === undefined || mapping === null) {
      continue;
    }
    const mappingPath = `extensions[${position}].mappingType`;
    const mappingRecord = object(mapping, mappingPath);
    if (mappingRecord.case !== 'extensionFunction') {
      continue;
    }
    const functionValue = object(mappingRecord.value, `${mappingPath}.value`);
    const anchor = index(
      functionValue.functionAnchor,
      `extensions[${position}].functionAnchor`,
    );
    const urnReference = index(
      functionValue.extensionUrnReference,
      `extensions[${position}].extensionUrnReference`,
    );
    const name = string(functionValue.name, `extensions[${position}].name`);
    const version =
      plan.version && typeof plan.version === 'object'
        ? object(plan.version, 'version')
        : undefined;
    const dataFusion =
      urns.size === 0 &&
      urnReference === 0xffff_ffff &&
      version?.producer === 'datafusion' &&
      version.major === 0 &&
      typeof version.minor === 'number' &&
      version.minor < 87;
    const urn =
      urns.get(urnReference) ?? (dataFusion ? dataFusionUrn(name) : undefined);
    if (urn === undefined) {
      throw invalidArgument(
        `Substrait function ${anchor} references an unknown extension URN`,
      );
    }
    if (functions.has(anchor)) {
      throw invalidArgument(
        `Substrait function anchor ${anchor} is duplicated`,
      );
    }
    functions.set(anchor, {
      name,
      urn,
      ...(dataFusion ? { dataFusion: true as const } : {}),
    });
  }
  return functions;
}

function dataFusionUrn(name: string): string | undefined {
  const groups: readonly [readonly string[], string][] = [
    [
      [
        'abs',
        'add',
        'divide',
        'modulus',
        'multiply',
        'subtract',
        'avg',
        'max',
        'min',
        'sum',
      ],
      functionUrn.arithmetic,
    ],
    [['and', 'not', 'or'], functionUrn.boolean],
    [
      [
        'coalesce',
        'equal',
        'gt',
        'gte',
        'is_not_null',
        'is_null',
        'lt',
        'lte',
        'not_equal',
      ],
      functionUrn.comparison,
    ],
    [['count'], functionUrn.aggregate],
    [['ceil', 'floor'], functionUrn.rounding],
    [['like', 'lower', 'substring', 'upper'], functionUrn.string],
    [['date_part'], 'extension:io.substrait:functions_datetime'],
  ];
  return groups.find(([names]) => names.includes(name))?.[1];
}

/** Convert the supported relational subset into SQL for SqlSession.query. */
export function substraitPlanToSql(rawPlan: SubstraitPlanLike): string {
  const plan = object(rawPlan, 'plan');
  checkPlanFeatures(plan);
  const functions: FunctionMap = extensionFunctions(plan);
  const relations = array(plan.relations, 'relations');
  if (relations.length !== 1) {
    unsupported('exactly one root relation is required');
  }
  const root = object(relations[0], 'relations[0]');
  if (root.kind !== 'root') {
    unsupported('the plan must contain one root relation');
  }
  if (
    hasMeaningfulValue(root.detachedExpressions) ||
    hasMeaningfulValue(root.detachedRels)
  ) {
    unsupported('detached expressions and relations are not supported');
  }
  const relation = compileSubstraitRelation(root.input, functions);
  const names = array(root.names, 'root.names').map((name, position) =>
    string(name, `root.names[${position}]`),
  );
  if (names.length !== relation.width) {
    throw invalidArgument(
      `Substrait root has ${names.length} names; expected ${relation.width}`,
    );
  }
  const alias = '__st_root';
  const columns = names
    .map(
      (name, position) =>
        `${fieldFromAlias(alias, position)} AS ${quoteIdentifier(name)}`,
    )
    .join(', ');
  return `SELECT ${columns}
    FROM (${relation.sql}) AS ${quoteIdentifier(alias)}`;
}
