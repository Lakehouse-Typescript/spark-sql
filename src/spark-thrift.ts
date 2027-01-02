import { SqlError } from 'spark-typescript/sql-core';
import type { HiveClient, HiveUtils, auth } from 'hive-driver';

export type SparkThriftSession =
  Awaited<ReturnType<HiveClient['openSession']>>;
export type SparkThriftOperation =
  Awaited<ReturnType<SparkThriftSession['executeStatement']>>;
type HiveClientParameters = ConstructorParameters<typeof HiveClient>;
type HiveGeneratedTypes = HiveClientParameters[1];
type SparkHiveTypes = Omit<HiveGeneratedTypes, 'TProtocolVersion'> & {
  readonly TProtocolVersion: {
    readonly HIVE_CLI_SERVICE_PROTOCOL_V10: number;
  };
};
type HiveThriftNamespace = {
  readonly TCLIService: HiveClientParameters[0];
  readonly TCLIService_types: SparkHiveTypes;
};
type HiveAuthentication =
  | InstanceType<typeof auth.NoSaslAuthentication>
  | InstanceType<typeof auth.PlainTcpAuthentication>
  | InstanceType<typeof auth.PlainHttpAuthentication>;
type HiveTransport = Parameters<
  InstanceType<typeof auth.NoSaslAuthentication>['authenticate']
>[0];
type HiveTransportResult = ReturnType<
  InstanceType<typeof auth.NoSaslAuthentication>['authenticate']
>;

async function loadHiveDriver() {
  try {
    return await import('hive-driver');
  } catch (error) {
    if (error instanceof Error && 'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        error.message.includes("Cannot find package 'hive-driver'")) {
      throw new SqlError(
        'UNSUPPORTED_FEATURE',
        'Spark Thrift requires hive-driver. Run npm install hive-driver.',
        { cause: error },
      );
    }
    throw error;
  }
}

function connectedNoSasl(auth: typeof import('hive-driver').auth) {
  class ConnectedNoSaslAuthentication extends auth.NoSaslAuthentication {
    override authenticate(transport: HiveTransport): HiveTransportResult {
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          transport.removeListener('connect', onConnect);
          transport.removeListener('error', onError);
        };
        const onConnect = () => {
          cleanup();
          resolve(transport);
        };
        const onError = (error: unknown) => {
          cleanup();
          reject(error);
        };
        transport.addListener('connect', onConnect);
        transport.addListener('error', onError);
        try {
          super.authenticate(transport).catch(onError);
        } catch (error) {
          onError(error);
        }
      });
    }
  }
  return new ConnectedNoSaslAuthentication();
}

function isHiveThriftNamespace(
  value: unknown,
): value is HiveThriftNamespace {
  if (!value || typeof value !== 'object') {
    return false;
  }
  if (!('TCLIService' in value) || !('TCLIService_types' in value)) {
    return false;
  }
  const service = value.TCLIService;
  if (typeof service !== 'object' && typeof service !== 'function') {
    return false;
  }
  const types = value.TCLIService_types;
  if (!types || typeof types !== 'object' || !(
    'TProtocolVersion' in types
  )) {
    return false;
  }
  const versions = types.TProtocolVersion;
  return Boolean(versions && typeof versions === 'object' &&
    'HIVE_CLI_SERVICE_PROTOCOL_V10' in versions &&
    typeof versions.HIVE_CLI_SERVICE_PROTOCOL_V10 === 'number');
}
export type SparkThriftExecuteOptions = {
  readonly runAsync?: boolean;
  readonly confOverlay?: Map<string, string>;
};

export interface SparkThriftAuthenticationNone {
  readonly type: 'none';
}

export interface SparkThriftAuthenticationPlain {
  readonly type: 'plain';
  readonly username: string;
  readonly password: string;
}

export interface SparkThriftAuthenticationNoSasl {
  readonly type: 'nosasl';
}

export interface SparkThriftConnectionOptions {
  readonly host: string;
  readonly port?: number | undefined;
  readonly transport?: 'tcp' | 'http' | undefined;
  readonly path?: string | undefined;
  readonly transportOptions?: Readonly<Record<string, unknown>> | undefined;
  readonly authentication?:
    | SparkThriftAuthenticationNone
    | SparkThriftAuthenticationPlain
    | SparkThriftAuthenticationNoSasl
    | undefined;
}

export interface SparkThriftQueryResult {
  readonly schema: ReturnType<SparkThriftOperation['getSchema']>;
  readonly batches: ReturnType<SparkThriftOperation['getData']>;
}

export interface SparkThriftConnection {
  readonly session: SparkThriftSession;
  readonly utils: HiveUtils;
  execute(
    statement: string,
    options?: SparkThriftExecuteOptions,
  ): Promise<SparkThriftOperation>;
  query(statement: string): Promise<SparkThriftQueryResult>;
  close(): Promise<void>;
}

/** Opens a session with a Spark Thrift Server through HiveServer2. */
export async function connectSparkThrift(
  options: SparkThriftConnectionOptions,
): Promise<SparkThriftConnection> {
  const transport = options.transport ?? 'tcp';
  if (!options.host) {
    throw new TypeError('Spark Thrift Server host is required');
  }
  if (transport === 'http' && !options.path) {
    throw new TypeError('Spark Thrift Server HTTP transport needs a path');
  }

  const credentials = options.authentication;
  if (credentials?.type === 'nosasl' && transport === 'http') {
    throw new TypeError('NoSasl authentication requires TCP transport');
  }
  const { HiveClient, HiveUtils, auth, connections,
    thrift } = await loadHiveDriver();
  if (!isHiveThriftNamespace(thrift)) {
    throw new TypeError('HiveServer2 Thrift definitions are unavailable');
  }
  const hiveThrift = thrift;
  const client = new HiveClient(
    hiveThrift.TCLIService,
    hiveThrift.TCLIService_types,
  );
  const provider = transport === 'http'
    ? new connections.HttpConnection()
    : new connections.TcpConnection();
  let authentication: HiveAuthentication;
  if (credentials?.type === 'nosasl') {
    authentication = connectedNoSasl(auth);
  } else if (credentials?.type === 'plain') {
    authentication = transport === 'http'
      ? new auth.PlainHttpAuthentication(credentials)
      : new auth.PlainTcpAuthentication(credentials);
  } else {
    authentication = transport === 'http'
      ? new auth.PlainHttpAuthentication({
        username: 'anonymous',
        password: 'anonymous',
      })
      : new auth.PlainTcpAuthentication({
        username: 'anonymous',
        password: 'anonymous',
      });
  }
  const connectionOptions = {
    host: options.host,
    port: options.port ?? (transport === 'http' ? 10001 : 10000),
    options: {
      ...options.transportOptions,
      ...(options.path ? { path: options.path } : {}),
    },
  };
  let connectionError: Error | undefined;
  client.on('error', (error: Error) => {
    connectionError ??= error;
  });

  try {
    await client.connect(connectionOptions, provider, authentication);
    const session = await client.openSession({
      client_protocol:
        hiveThrift.TCLIService_types.TProtocolVersion
          .HIVE_CLI_SERVICE_PROTOCOL_V10,
    });
    const utils = new HiveUtils(hiveThrift.TCLIService_types);
    let closed = false;

    return {
      session,
      utils,
      execute(statement, executeOptions = {}) {
        if (connectionError) {
          return Promise.reject(connectionError);
        }
        return session.executeStatement(statement, executeOptions);
      },
      async query(statement) {
        if (connectionError) {
          throw connectionError;
        }
        const operation = await session.executeStatement(
          statement,
          { runAsync: true },
        );
        try {
          await utils.waitUntilReady(operation, false);
          await utils.fetchAll(operation);
          return {
            schema: operation.getSchema(),
            batches: operation.getData(),
          };
        } finally {
          await operation.close();
        }
      },
      async close() {
        if (closed) {
          return;
        }
        closed = true;
        try {
          await session.close();
        } finally {
          client.close();
        }
      },
    };
  } catch (error) {
    try {
      client.close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'Spark Thrift setup and client cleanup both failed',
        { cause: error },
      );
    }
    throw error;
  }
}
