import type { Db } from "./db.ts";

/** Ordered schema migrations. Append only: never edit one that has shipped. */
const migrations: string[] = [
  `
  CREATE TABLE users (
    telegram_id bigint PRIMARY KEY,
    time_zone   text,
    created_at  timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE meals (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
    day         date NOT NULL,
    received_at timestamptz NOT NULL
  );
  CREATE INDEX meals_user_day ON meals (user_id, day);

  CREATE TABLE food_entries (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    meal_id      bigint NOT NULL REFERENCES meals (id) ON DELETE CASCADE,
    position     int NOT NULL,
    name         text NOT NULL,
    quantity     text NOT NULL,
    protein      numeric NOT NULL,
    carbohydrate numeric NOT NULL,
    fat          numeric NOT NULL,
    calories     numeric NOT NULL,
    provenance   text NOT NULL CHECK (provenance IN ('estimate', 'official', 'nutrition_correction', 'imported'))
  );
  `,
  `
  ALTER TABLE food_entries ADD CONSTRAINT food_entries_nutrition_non_negative
    CHECK (protein >= 0 AND carbohydrate >= 0 AND fat >= 0 AND calories >= 0);
  `,
];

export async function migrate(db: Db): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY)`);
  const { rows } = await db.query<{ version: number }>(`SELECT version FROM schema_migrations`);
  const applied = new Set(rows.map((r) => r.version));
  for (const [index, sql] of migrations.entries()) {
    const version = index + 1;
    if (applied.has(version)) continue;
    await db.transaction(async (tx) => {
      for (const statement of splitStatements(sql)) await tx.query(statement);
      await tx.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [version]);
    });
  }
}

/** Parameterised queries take one statement at a time. Migrations contain no semicolons in literals. */
function splitStatements(sql: string): string[] {
  return sql.split(";").map((s) => s.trim()).filter(Boolean);
}
