import { readdirSync, readFileSync } from "node:fs";
import type { Db, Queryable } from "./db.ts";

/**
 * Schema migrations are the `.sql` files in ./migrations, one per change.
 * New files are named `<UTC timestamp YYYYMMDDHHMMSS>_<what>.sql`, so branches
 * written in parallel never claim the same version. Never edit a file that has
 * shipped; add a new one. A migration must not depend on another migration that
 * isn't merged yet: production may apply parallel migrations in merge order,
 * while a fresh database applies them in version order.
 */
const MIGRATIONS_DIR = new URL("./migrations/", import.meta.url);

/** Migrations written before timestamped versions; every newer one needs a 14-digit version. */
const LEGACY_MIGRATIONS = new Set(["0001_initial.sql", "0002_food_entries_non_negative.sql"]);

/** Serialises migration runs across processes, e.g. two instances starting during a deploy. */
const MIGRATION_LOCK_KEY = 4_620_410_001;

type Migration = { version: bigint; name: string; sql: string };

export function loadMigrations(dir: URL = MIGRATIONS_DIR): Migration[] {
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => {
      const match = /^(\d+)_.+\.sql$/.exec(file);
      if (!match || (match[1]!.length !== 14 && !LEGACY_MIGRATIONS.has(file))) {
        throw new Error(`Migration must be named <14-digit UTC timestamp YYYYMMDDHHMMSS>_<what>.sql: ${file}`);
      }
      return { version: BigInt(match[1]!), name: file, sql: readFileSync(new URL(file, dir), "utf8") };
    })
    .sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0));
  for (let i = 1; i < migrations.length; i++) {
    if (migrations[i]!.version === migrations[i - 1]!.version) {
      throw new Error(`Two migrations share a version: ${migrations[i - 1]!.name} and ${migrations[i]!.name}`);
    }
  }
  return migrations;
}

/** Applies every migration not yet applied, each in its own transaction, in version order. */
export async function migrate(db: Db, dir: URL = MIGRATIONS_DIR): Promise<void> {
  const migrations = loadMigrations(dir);
  await db.transaction(async (tx) => {
    await lock(tx);
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version bigint PRIMARY KEY)`);
    // Databases created before timestamped versions stored them as int.
    const { rows } = await tx.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns
        WHERE table_name = 'schema_migrations' AND column_name = 'version'`,
    );
    if (rows[0]?.data_type === "integer") {
      await tx.query(`ALTER TABLE schema_migrations ALTER COLUMN version TYPE bigint`);
    }
  });

  for (const migration of migrations) {
    await db.transaction(async (tx) => {
      await lock(tx);
      // Re-check under the lock: another process may have applied it meanwhile.
      const { rows } = await tx.query(`SELECT 1 FROM schema_migrations WHERE version = $1`, [
        migration.version.toString(),
      ]);
      if (rows.length > 0) return;
      await tx.exec(migration.sql);
      await tx.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [migration.version.toString()]);
    });
  }
}

/** Held until the transaction ends. */
async function lock(tx: Queryable): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock($1)`, [MIGRATION_LOCK_KEY]);
}
