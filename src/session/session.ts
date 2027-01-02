import { SqlSessionBase } from 'spark-typescript/sql-core';
import type {
  ExecuteOptions, ExecuteResult as CoreResult, QueryExecutionOptions,
  SparkSessionOptions, WriteResult as CoreWriteResult,
} from 'spark-typescript/sql-core';
import type { SubstraitPlanLike } from '../substrait/plan-to-sql.ts';

export type WriteResult =
  | {
      readonly kind: 'write';
      readonly operation: 'append';
      readonly rowsAffected: bigint;
      readonly metadataLocation?: string | undefined;
    }
  | {
      readonly kind: 'write';
      readonly operation: 'overwrite';
      readonly rowsWritten: bigint;
      readonly metadataLocation?: string | undefined;
    }
  | {
      readonly kind: 'write';
      readonly operation: 'delete' | 'update' | 'merge';
      readonly rowsAffected?: bigint | undefined;
      readonly metadataLocation?: string | undefined;
    };

export type ExecuteResult = Exclude<CoreResult, CoreWriteResult> | WriteResult;

export class SqlSession extends SqlSessionBase<'spark'> {
  constructor(options: SparkSessionOptions = {}) {
    super('spark', options);
  }

  /** Run a supported Substrait logical plan through this session. */
  async querySubstrait(
    plan: SubstraitPlanLike,
    options?: QueryExecutionOptions,
  ) {
    const { substraitPlanToSql } = await import('../substrait/plan-to-sql.ts');
    return this.query(substraitPlanToSql(plan), options);
  }

  async execute(
    sql: string,
    options?: ExecuteOptions,
  ): Promise<ExecuteResult> {
    const result = await this.executeSql(sql, options);
    if (result.kind !== 'write') {return result;}
    const { kind, operation, metadataLocation } = result;
    if (operation === 'append') {
      return {
        kind, operation, rowsAffected: result.rowsWritten, metadataLocation,
      };
    }
    if (operation === 'overwrite') {
      return {
        kind, operation, rowsWritten: result.rowsWritten, metadataLocation,
      };
    }
    return result;
  }
}
