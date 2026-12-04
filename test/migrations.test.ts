import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, onTestFinished } from "vitest";
import { fromPGlite } from "../src/db/db.ts";
import { loadMigrations, migrate } from "../src/db/migrate.ts";

function migrationsDir(files: Record<string, string>): URL {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return pathToFileURL(`${dir}/`);
}

async function freshDb() {
  const db = fromPGlite(new PGlite());
  onTestFinished(() => db.close());
  return db;
}

describe("migrations", () => {
  it("the repo's migrations all load: valid names, no shared versions", () => {
    expect(() => loadMigrations()).not.toThrow();
  });

  it("applies a migration containing semicolons in comments, strings and DO blocks", async () => {
    const db = await freshDb();
    const dir = migrationsDir({
      "20261205000000_tricky.sql": `
        -- a comment; with a semicolon
        CREATE TABLE t (note text DEFAULT 'a;b');
        DO $$ BEGIN INSERT INTO t DEFAULT VALUES; END $$;
      `,
    });

    await migrate(db, dir);

    const { rows } = await db.query<{ note: string }>("SELECT note FROM t");
    expect(rows).toEqual([{ note: "a;b" }]);
  });

  it("applies each migration once, even when run twice", async () => {
    const db = await freshDb();
    const dir = migrationsDir({ "20261205000000_once.sql": "CREATE TABLE once (id int);" });

    await migrate(db, dir);
    await migrate(db, dir);

    const { rows } = await db.query("SELECT version::text AS version FROM schema_migrations");
    expect(rows).toEqual([{ version: "20261205000000" }]);
  });

  it("rejects new migrations that aren't named with a 14-digit UTC timestamp", () => {
    const dir = migrationsDir({ "0003_targets.sql": "SELECT 1;" });

    expect(() => loadMigrations(dir)).toThrow(/14-digit/);
  });

  it("rejects two migrations with the same version", () => {
    const dir = migrationsDir({
      "20261205000000_a.sql": "SELECT 1;",
      "20261205000000_b.sql": "SELECT 1;",
    });

    expect(() => loadMigrations(dir)).toThrow(/share a version/);
  });
});
