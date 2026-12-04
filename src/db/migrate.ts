import { readdirSync, readFileSync } from "node:fs";
import type { Db } from "./db.ts";

/**
 * Schema migrations are the `.sql` files in ./migrations, one per change.
 * New files are named `<UTC timestamp YYYYMMDDHHMMSS>_<what>.sql`, so branches
 * written in parallel never claim the same version. Never edit a file that has
 * shipped; add a new one.
 */
const MIGRATIONS_DIR = new URL("./migrations/", import.meta.url);

type Migration = { version: bigint; name: string; sql: string };

export function loadMigrations(dir: URL = MIGRATIONS_DIR): Migration[] {
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => {
      const match = /^(\d+)_.+\.sql$/.exec(file);
      if (!match) throw new Error(`Migration file must be named <number>_<name>.sql: ${file}`);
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

/** Applies every migration not yet applied, each in its own transaction. Order of application follows version. */
export async function migrate(db: Db): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version bigint PRIMARY KEY)`);
  // Databases created before timestamped versions used int.
  await db.query(`ALTER TABLE schema_migrations ALTER COLUMN version TYPE bigint`);
  const { rows } = await db.query<{ version: string }>(`SELECT version::text AS version FROM schema_migrations`);
  const applied = new Set(rows.map((r) => BigInt(r.version)));
  for (const migration of loadMigrations()) {
    if (applied.has(migration.version)) continue;
    await db.transaction(async (tx) => {
      for (const statement of splitStatements(migration.sql)) await tx.query(statement);
      await tx.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [migration.version.toString()]);
    });
  }
}

/** Parameterised queries take one statement at a time. Migrations contain no semicolons in literals. */
function splitStatements(sql: string): string[] {
  return sql.split(";").map((s) => s.trim()).filter(Boolean);
}
