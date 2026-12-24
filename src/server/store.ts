import { AsyncLocalStorage } from 'node:async_hooks';
import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket, type SslOptions } from 'mysql2/promise';

export interface DatabaseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  connectionLimit: number;
  connectTimeout: number;
  ssl?: SslOptions;
}

interface TransactionContext {
  connection: PoolConnection;
  afterCommit: (() => void)[];
}

const retryableCodes = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'TIDB_WRITE_CONFLICT']);
const retryableErrnos = new Set([1205, 1213, 9007]);
const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

function isRetryable(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String(error.code) : '';
  const errno = 'errno' in error ? Number(error.errno) : 0;
  return retryableCodes.has(code) || retryableErrnos.has(errno);
}

export class Store {
  private readonly pool: Pool;
  private readonly transactionContext = new AsyncLocalStorage<TransactionContext>();
  // The app is intentionally single-instance for now. A process-local counter avoids
  // TiDB's single-row update hotspot; active rounds are interrupted on process restart.
  private receiveSequence = 0;

  constructor(readonly config: DatabaseConfig) {
    this.pool = mysql.createPool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      connectionLimit: config.connectionLimit,
      connectTimeout: config.connectTimeout,
      waitForConnections: true,
      queueLimit: 0,
      charset: 'utf8mb4',
      timezone: 'Z',
      supportBigNumbers: true,
      bigNumberStrings: false,
      multipleStatements: false,
      ssl: config.ssl,
    });
  }

  private executor(): Pool | PoolConnection {
    return this.transactionContext.getStore()?.connection ?? this.pool;
  }

  async get<T = any>(sql: string, ...args: any[]): Promise<T | undefined> {
    const [rows] = await this.executor().query<RowDataPacket[]>(sql, args);
    return rows[0] as T | undefined;
  }

  async all<T = any>(sql: string, ...args: any[]): Promise<T[]> {
    const [rows] = await this.executor().query<RowDataPacket[]>(sql, args);
    return rows as T[];
  }

  async run(sql: string, ...args: any[]) {
    const [result] = await this.executor().query<ResultSetHeader>(sql, args);
    return result;
  }

  afterCommit(sideEffect: () => void) {
    const context = this.transactionContext.getStore();
    if (context) context.afterCommit.push(sideEffect);
    else sideEffect();
  }

  async transaction<T>(operation: () => Promise<T>): Promise<T> {
    // Nested transactions reuse the outer transaction connection and commit point.
    if (this.transactionContext.getStore()) return operation();

    for (let attempt = 0; ; attempt++) {
      const connection = await this.pool.getConnection();
      try {
        // TiDB pessimistic transactions with READ COMMITTED make each consistent read
        // observe the latest committed rows after a row lock has been acquired.
        await connection.query("SET SESSION transaction_isolation='READ-COMMITTED'");
        await connection.beginTransaction();
        const context: TransactionContext = { connection, afterCommit: [] };
        const result = await this.transactionContext.run(context, operation);
        await connection.commit();
        connection.release();
        for (const sideEffect of context.afterCommit) {
          try { sideEffect(); } catch (error) { console.error('Post-commit action failed', error); }
        }
        return result;
      } catch (error) {
        try { await connection.rollback(); } catch { /* Connection may already be gone. */ }
        connection.release();
        if (!isRetryable(error) || attempt >= 3) throw error;
        await wait(20 + Math.floor(Math.random() * 60));
      }
    }
  }

  async readTransaction<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionContext.getStore()) return operation();
    const connection = await this.pool.getConnection();
    try {
      // Keep snapshot reports internally consistent even if a pooled connection was
      // previously switched to READ COMMITTED for a write transaction.
      await connection.query("SET SESSION transaction_isolation='REPEATABLE-READ'");
      // TiDB 8.5 treats READ ONLY as a no-op unless compatibility functions are enabled.
      await connection.query('START TRANSACTION');
      const context: TransactionContext = { connection, afterCommit: [] };
      const result = await this.transactionContext.run(context, operation);
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch { /* Connection may already be gone. */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  sequence(): number {
    return ++this.receiveSequence;
  }

  async ping() {
    await this.pool.query('SELECT 1');
  }

  async close() {
    await this.pool.end();
  }
}
