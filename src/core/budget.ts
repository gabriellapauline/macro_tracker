import type { Queryable } from "../db/db.ts";
import type { Nutrition } from "./nutrition.ts";
import { budgetLine } from "./replies.ts";
import { targetOn } from "./target-store.ts";

/**
 * The Budget lines to show under a Day's total: one line when the Day has a
 * Target, none when it doesn't.
 */
export async function budgetLines(db: Queryable, userId: number, day: string, total: Nutrition): Promise<string[]> {
  const target = await targetOn(db, userId, day);
  return target ? [budgetLine(target, total)] : [];
}
