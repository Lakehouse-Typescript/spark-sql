export {
  sparkIcebergSource as icebergSource,
  sparkRestCatalog as icebergRestCatalog,
  sparkWritableIcebergSource as writableIcebergSource,
} from 'spark-typescript/sql-core';
export {
  SqlSession, SqlSession as EmbeddedSparkSession,
  type ExecuteResult, type WriteResult,
} from './session/session.ts';
export { stringifySqlRows } from './values/sql-json.ts';
export type { SubstraitPlanLike } from './substrait/plan-to-sql.ts';
export { arrowSource, type ArrowSourceInput } from
  './table-source/arrow-source.ts';
export {
  SqlError, SqlLimitError, SqlSyntaxError, binary, columnVector, date, decimal,
  file, formatDate, formatDecimal, formatInterval, formatTimestamp,
  getSqlErrorCode, icebergLocalCatalog,
  interval, isSqlError, isSqlLimitError, memorySource, memoryTable, namedRows,
  time, timestamp, validateSparkSqlLimits as validateSqlLimits,
} from 'spark-typescript/sql-core';
export type {
  AlterTableAction, AnalyzedPlanStep, AppendDraft, AppendRequest, AppendResult,
  CatalogTable, CatalogView, Column, ColumnBatch, ColumnVector, CompactOptions,
  CountRequest, CreateNamespace, DdlResult, Decimal, ExecuteOptions,
  ExpireOptions, IcebergAppendTable, IcebergChange, IcebergColumn,
  IcebergColumnBatch, IcebergCountOptions, IcebergField, IcebergFieldType,
  IcebergFormatVersion, IcebergLocalCatalog,
  IcebergLocalTableDefinitionOptions, IcebergMetadataTable,
  IcebergMutationTable, IcebergNestedType, IcebergPartitionField,
  IcebergPredicate, IcebergRangeRead, IcebergRangeScanOptions,
  IcebergRestCatalog, IcebergRow, IcebergScanOptions, IcebergScanTable,
  IcebergSchema, IcebergSnapshotMetadata, IcebergSnapshotSelection,
  IcebergSourceOptions, IcebergSqlColumnType, IcebergSqlField,
  IcebergSqlPrimitive, IcebergTableAdmin, IcebergTableProvider, IcebergValue,
  Listing, MutationRequest, MutationResult, NamedRow, NamedRowOf,
  NamedRowOptions, NamedRowSource, NativeMergeAction, NativeMergeOptions,
  NativePositionDelete, NativeRow, NativeUpdate, PlanStep, ProcedureAction,
  PublishedTable, QueryBatchOptions, QueryBatchStream, QueryExecutionOptions,
  QueryOptions, QueryPreview, QueryPreviewOptions, QueryResult, QueryStream,
  ReadOptions, RegisterTableResult, RemoveOrphanFilesOptions,
  RemoveOrphanFilesResult, RewriteOptions, RowAction, RowPatch, ScanPredicate,
  ScanRequest, ScanTelemetry, SchemaEdit, SchemaEditor, SqlBinary,
  SqlCalendarInterval, SqlCatalog, SqlCatalogTable, SqlCatalogView,
  SqlCatalogViewMetadata, SqlConstraintEdit, SqlConstraintInput, SqlDate,
  SqlDropTableOptions, SqlErrorCode, SqlFile, SqlInterval, SqlIntervalSqlType,
  SqlIntervalType, SqlLimitName, SqlLimitUnit,
  SparkLimitSnapshot as SqlLimitSnapshot, SparkSqlLimits as SqlLimits,
  SqlList, SqlMap, SqlOperationOptions, SqlReplacePartitionsOptions, SqlRow,
  SparkSessionOptions as SqlSessionOptions, SqlStandardInterval, SqlStruct,
  SqlTableDefinition,
  SqlTableIdentifier, SqlTime, SqlTimestamp, SqlType, SqlValue, SqlVariant,
  SqlViewDefinition, SqlWriteOptions, TableAction, TableCommandResult,
  TableProvider, TableProviderOptimizationCapabilities,
  TableProviderSnapshotCapabilities, TableProviderWithCapabilities,
  TableProviderWriteCapabilities, UpgradeableIcebergFormatVersion,
  WritableIcebergSourceOptions, WritableIcebergTableProvider,
} from 'spark-typescript/sql-core';
