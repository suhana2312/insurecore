import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { config, REPO_ROOT } from '../config.js';
import { logger } from '../logger.js';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec?(sql: string): Promise<void>;
}

export interface DbClient extends DbExecutor {
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly engine: 'postgres' | 'pglite';
}

function normalizeResult<T>(res: { rows: unknown[]; affectedRows?: number | null; rowCount?: number | null }): QueryResult<T> {
  const rows = (res.rows ?? []) as T[];
  const rowCount = res.rowCount ?? (rows.length > 0 ? rows.length : (res.affectedRows ?? 0));
  return { rows, rowCount };
}

class PostgresAdapter implements DbClient {
  public readonly engine = 'postgres' as const;
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({
      connectionString,
      max: Number(process.env.DB_POOL_MAX ?? '15'),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params);
    return normalizeResult<T>(res);
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx: DbExecutor = {
        query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const r = await client.query(sql, params);
          return normalizeResult<R>(r);
        },
        exec: async (sql: string) => {
          await client.query(sql);
        },
      };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteAdapter implements DbClient {
  public readonly engine = 'pglite' as const;
  private db: PGlite;
  private mutex: Promise<void> = Promise.resolve();

  constructor(db: PGlite) {
    this.db = db;
  }

  private async acquire<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.mutex;
    let release!: () => void;
    this.mutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.acquire(async () => {
      const res = await this.db.query<T>(sql, params);
      return normalizeResult<T>(res);
    });
  }

  async exec(sql: string): Promise<void> {
    return this.acquire(async () => {
      await this.db.exec(sql);
    });
  }

  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    // Serialize single-connection WASM transactions to faithfully model PostgreSQL row-lock semantics
    return this.acquire(async () => {
      await this.db.exec('BEGIN');
      try {
        const tx: DbExecutor = {
          query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
            const r = await this.db.query<R>(sql, params);
            return normalizeResult<R>(r);
          },
          exec: async (sql: string) => {
            await this.db.exec(sql);
          },
        };
        const result = await fn(tx);
        await this.db.exec('COMMIT');
        return result;
      } catch (err) {
        await this.db.exec('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

export async function createDbClient(databaseUrl = config.databaseUrl): Promise<DbClient> {
  if (databaseUrl.startsWith('pglite://')) {
    const target = databaseUrl.slice('pglite://'.length);
    if (target === 'memory' || target === ':memory:') {
      const db = new PGlite();
      await db.waitReady;
      logger.info('Initialized in-memory PGlite (PostgreSQL 16 WASM) database');
      return new PGliteAdapter(db);
    }
    const dir = path.resolve(REPO_ROOT, target);
    fs.mkdirSync(dir, { recursive: true });
    const db = new PGlite(dir);
    await db.waitReady;
    logger.info('Initialized persistent PGlite database', { path: dir });
    return new PGliteAdapter(db);
  }
  logger.info('Initialized PostgreSQL connection pool');
  return new PostgresAdapter(databaseUrl);
}

let sharedClient: DbClient | null = null;

export async function getDb(): Promise<DbClient> {
  if (!sharedClient) {
    sharedClient = await createDbClient();
  }
  return sharedClient;
}

export function setDbForTests(client: DbClient | null): void {
  sharedClient = client;
}

export async function closeDb(): Promise<void> {
  if (sharedClient) {
    await sharedClient.close();
    sharedClient = null;
  }
}
