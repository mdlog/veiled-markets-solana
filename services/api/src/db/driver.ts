// SQL drivers behind one tiny interface. SQL is written once with `$1..$n` placeholders and portable types
// (TEXT, BIGINT, SMALLINT, DOUBLE PRECISION, ON CONFLICT upserts), which both SQLite 3.51 and Postgres 16 accept.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pg from 'pg';

export type Row = Record<string, unknown>;

export interface Queryable {
  all<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<number>;
}

export interface SqlDriver extends Queryable {
  readonly dialect: 'sqlite' | 'postgres';
  /** Runs `fn` in one transaction; rolls back if it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** Serializes async work (SQLite has one connection; a transaction must not interleave with other statements). */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

type SqliteStatement = {
  all(...p: unknown[]): unknown[];
  run(...p: unknown[]): { changes: number | bigint };
};
type SqliteDb = { prepare(sql: string): SqliteStatement; exec(sql: string): void; close(): void };

const toSqlite = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');
const bindable = (p: unknown) => (typeof p === 'boolean' ? (p ? 1 : 0) : typeof p === 'bigint' ? p.toString() : p === undefined ? null : p);

export class SqliteDriver implements SqlDriver {
  readonly dialect = 'sqlite' as const;
  private readonly lock = new Mutex();
  private readonly cache = new Map<string, SqliteStatement>();

  private constructor(private readonly db: SqliteDb) {}

  static async open(path: string): Promise<SqliteDriver> {
    // node:sqlite is stable enough for dev/tests; deployment uses Postgres.
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: new (p: string) => SqliteDb };
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    return new SqliteDriver(db);
  }

  private stmt(sql: string): SqliteStatement {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(toSqlite(sql));
      this.cache.set(sql, s);
    }
    return s;
  }

  private direct: Queryable = {
    all: async <T extends Row>(sql: string, params: unknown[] = []) =>
      this.stmt(sql).all(...params.map(bindable)) as T[],
    run: async (sql: string, params: unknown[] = []) => Number(this.stmt(sql).run(...params.map(bindable)).changes),
  };

  all<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> {
    return this.lock.run(() => this.direct.all<T>(sql, params));
  }

  run(sql: string, params?: unknown[]): Promise<number> {
    return this.lock.run(() => this.direct.run(sql, params));
  }

  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    return this.lock.run(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn(this.direct);
        this.db.exec('COMMIT');
        return out;
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  exec(sql: string): Promise<void> {
    return this.lock.run(async () => this.db.exec(sql));
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export class PgDriver implements SqlDriver {
  readonly dialect = 'postgres' as const;
  constructor(private readonly pool: pg.Pool) {}

  static open(url: string, max = 10): PgDriver {
    const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000 });
    // A dropped idle connection must not crash the process; the next query reconnects.
    pool.on('error', () => undefined);
    return new PgDriver(pool);
  }

  async all<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params.map(bindPg))).rows as T[];
  }

  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.pool.query(sql, params.map(bindPg))).rowCount ?? 0;
  }

  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const q: Queryable = {
      all: async <R extends Row>(sql: string, params: unknown[] = []) => (await client.query(sql, params.map(bindPg))).rows as R[],
      run: async (sql: string, params: unknown[] = []) => (await client.query(sql, params.map(bindPg))).rowCount ?? 0,
    };
    try {
      await client.query('BEGIN');
      const out = await fn(q);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

const bindPg = (p: unknown) => (typeof p === 'bigint' ? p.toString() : p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p);

/** `postgres://…` / `postgresql://…` → Postgres; `sqlite:<path>` or `sqlite::memory:` → SQLite. */
export async function openDriver(url: string): Promise<SqlDriver> {
  if (/^postgres(ql)?:\/\//.test(url)) return PgDriver.open(url);
  if (url.startsWith('sqlite:')) return SqliteDriver.open(url.slice('sqlite:'.length) || ':memory:');
  throw new Error('DATABASE_URL must start with postgres:// or sqlite:');
}
