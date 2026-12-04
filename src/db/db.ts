import type { PGlite } from "@electric-sql/pglite";
import type pg from "pg";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs a whole SQL script (several statements, no parameters), e.g. a migration file. */
  exec(sql: string): Promise<void>;
}

/**
 * The app's database. Production uses a `pg.Pool`, tests and local runs use
 * PGlite; both are real Postgres.
 */
export interface Db extends Queryable {
  /** Runs `fn` on one connection inside BEGIN/COMMIT, rolling back if it throws. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function fromPGlite(pglite: PGlite): Db {
  return {
    query: (sql, params) => pglite.query(sql, params),
    exec: async (sql) => void (await pglite.exec(sql)),
    transaction: (fn) =>
      pglite.transaction((tx) =>
        fn({ query: (sql, params) => tx.query(sql, params), exec: async (sql) => void (await tx.exec(sql)) }),
      ),
    close: () => pglite.close(),
  };
}

function pgQueryable(client: pg.Pool | pg.PoolClient): Queryable {
  return {
    query: async <T>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as T[] }),
    // Without parameters, pg uses the simple query protocol, which accepts several statements.
    exec: async (sql) => void (await client.query(sql)),
  };
}

export function fromPool(pool: pg.Pool): Db {
  // An idle client losing its connection makes the pool emit 'error'; unhandled, that kills the process.
  pool.on("error", (error) => console.error("Postgres pool error", error));
  return {
    ...pgQueryable(pool),
    async transaction(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn(pgQueryable(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          // Keep the original error; this client can't be trusted, so don't reuse it.
          broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
        }
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
