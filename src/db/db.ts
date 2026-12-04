import type { PGlite } from "@electric-sql/pglite";
import type pg from "pg";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/**
 * The app's database. Production uses a `pg.Pool`, tests and local runs use
 * PGlite; both are real Postgres.
 */
export interface Db extends Queryable {
  /** Runs `fn` on one connection inside BEGIN/COMMIT, rolling back if it throws. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export function fromPGlite(pglite: PGlite): Db {
  return {
    query: (sql, params) => pglite.query(sql, params),
    transaction: (fn) => pglite.transaction((tx) => fn({ query: (sql, params) => tx.query(sql, params) })),
  };
}

function pgQuery(client: pg.Pool | pg.PoolClient): Queryable["query"] {
  return async <T>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as T[] });
}

export function fromPool(pool: pg.Pool): Db {
  return {
    query: pgQuery(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({ query: pgQuery(client) });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
