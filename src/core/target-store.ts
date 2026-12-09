import type { Queryable } from "../db/db.ts";
import type { Nutrition } from "./nutrition.ts";
import { presetTargetWithSourceOn, type PresetTargetSource } from "./preset-store.ts";

/** A Target: the Macros and Calories a User aims for on one Day. */
export type Target = Nutrition;

/**
 * Makes `target` the User's Target from `day` on. Days before `day` keep the
 * Target they had; setting a Target again on the same Day replaces it.
 */
export async function saveTarget(
  db: Queryable,
  change: { userId: number; day: string; target: Target; setAt: Date },
): Promise<void> {
  const { userId, day, target, setAt } = change;
  await db.query(
    `INSERT INTO targets (user_id, effective_from, protein, carbohydrate, fat, calories, set_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id, effective_from) DO UPDATE
       SET protein = EXCLUDED.protein, carbohydrate = EXCLUDED.carbohydrate, fat = EXCLUDED.fat,
           calories = EXCLUDED.calories, set_at = EXCLUDED.set_at`,
    [userId, day, target.protein, target.carbohydrate, target.fat, target.calories, setAt.toISOString()],
  );
}

/**
 * The Target in force on `day`: its frozen Day Target, else its Day Override's
 * preset, else its weekday's preset in the Weekly Schedule, else the latest
 * Target set on or before it. Null if the User had none yet.
 */
export async function targetOn(db: Queryable, userId: number, day: string): Promise<Target | null> {
  return (await targetWithSourceOn(db, userId, day))?.target ?? null;
}

/** `targetOn`, with where the Target comes from: the preset system, or a plain Target set with /target. */
export async function targetWithSourceOn(
  db: Queryable,
  userId: number,
  day: string,
): Promise<{ target: Target; source: PresetTargetSource | { kind: "target" } } | null> {
  const fromPresets = await presetTargetWithSourceOn(db, userId, day);
  if (fromPresets) return fromPresets;
  const target = await savedTargetOn(db, userId, day);
  return target ? { target, source: { kind: "target" } } : null;
}

async function savedTargetOn(db: Queryable, userId: number, day: string): Promise<Target | null> {
  const { rows } = await db.query<Record<keyof Target, string>>(
    `SELECT protein, carbohydrate, fat, calories
       FROM targets
      WHERE user_id = $1 AND effective_from <= $2
      ORDER BY effective_from DESC
      LIMIT 1`,
    [userId, day],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: Number(row.calories),
  };
}
