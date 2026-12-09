import { onTestFinished, describe, expect, it } from "vitest";
import { createBotCore } from "../src/core/bot.ts";
import { migrate } from "../src/db/migrate.ts";
import { buttonTap, privateDocument, privateText, scriptedModel, testDatabase } from "./harness.ts";

// Replacing Days may delete Meals and the Food Entries under them, and nothing else. Whatever tables exist
// (Nutrition Corrections, Official Sources, Targets, presets...), their rows must all survive a Replace.
const OWNED_BY_MEALS = new Set(["meals", "food_entries", "pending_edits", "pending_correction_choices"]);
const TRANSIENT = new Set(["pending_imports", "pending_schedule_choices", "telegram_updates", "model_usage"]);

describe("replacing Days with an import", () => {
  it("deletes nothing outside Meals and their Food Entries (Nutrition Corrections included, once that table exists)", async () => {
    const db = testDatabase();
    onTestFinished(() => db.close());
    await migrate(db);
    const bot = createBotCore({
      db,
      model: scriptedModel({
        "I had egg": [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
      }),
    });
    const now = new Date("2026-12-09T05:00:00Z");
    await bot.handle(privateText(1, "/preset training 160p 250c 70f"), now);
    await bot.handle(privateText(1, "yesterday I had egg"), new Date("2026-12-02T05:00:00Z")); // 1 Dec
    const { rows: tables } = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> 'schema_migrations'`,
    );
    const kept = tables.map((t) => t.table_name).filter((t) => !OWNED_BY_MEALS.has(t) && !TRANSIENT.has(t));
    const counts = async () =>
      Object.fromEntries(
        await Promise.all(
          kept.map(async (t) => [t, Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t}`)).rows[0]!.n)]),
        ),
      );
    const before = await counts();

    const csv = "date,food,quantity,protein,carbs,fat,calories\n2026-12-01,Toast,2 slices,8,30,2,170\n";
    const [ask] = await bot.handle(privateDocument(1, csv), now);
    await bot.handle(buttonTap(1, ask!.buttons![0]![0]!.data), now);

    // The Replace really happened.
    const [day] = await bot.handle(privateText(1, "/day 2026-12-01"), now);
    expect(day!.text).toContain("Toast");
    expect(day!.text).not.toContain("Egg");
    // And every other table kept all its rows.
    expect(await counts()).toEqual(before);
    expect(kept).toContain("target_presets");
  });
});
