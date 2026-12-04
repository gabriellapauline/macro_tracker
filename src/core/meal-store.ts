import type { Db, Queryable } from "../db/db.ts";
import type { Nutrition } from "./nutrition.ts";

/** A Food Entry ready to be logged. An Estimate unless an Official Source backs it. */
export type FoodEntry = Nutrition & { name: string; quantity: string; officialSource?: { id: string; url: string } };

export async function saveMeal(
  db: Db,
  meal: { userId: number; day: string; receivedAt: Date; foodEntries: FoodEntry[] },
): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO meals (user_id, day, received_at) VALUES ($1, $2, $3) RETURNING id`,
      [meal.userId, meal.day, meal.receivedAt.toISOString()],
    );
    const mealId = rows[0]!.id;
    for (const [position, entry] of meal.foodEntries.entries()) {
      await tx.query(
        `INSERT INTO food_entries
           (meal_id, position, name, quantity, protein, carbohydrate, fat, calories, provenance, official_source_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          mealId,
          position,
          entry.name,
          entry.quantity,
          entry.protein,
          entry.carbohydrate,
          entry.fat,
          entry.calories,
          entry.officialSource ? "official" : "estimate",
          entry.officialSource?.id ?? null,
        ],
      );
    }
  });
}

/** Everything the User has eaten on `day`. */
export async function dayTotal(db: Queryable, userId: number, day: string): Promise<Nutrition> {
  const { rows } = await db.query<Record<keyof Nutrition, string>>(
    `SELECT coalesce(sum(f.protein), 0)      AS protein,
            coalesce(sum(f.carbohydrate), 0) AS carbohydrate,
            coalesce(sum(f.fat), 0)          AS fat,
            coalesce(sum(f.calories), 0)     AS calories
       FROM food_entries f JOIN meals m ON m.id = f.meal_id
      WHERE m.user_id = $1 AND m.day = $2`,
    [userId, day],
  );
  const sums = rows[0]!;
  return {
    protein: Number(sums.protein),
    carbohydrate: Number(sums.carbohydrate),
    fat: Number(sums.fat),
    calories: Number(sums.calories),
  };
}
