import type { Db, Queryable } from "../db/db.ts";
import type { OfficialSourceKind } from "./knowledge-store.ts";
import type { Nutrition } from "./nutrition.ts";

/** A Food Entry ready to be logged. An Estimate unless an Official Source backs it. */
export type FoodEntry = Nutrition & {
  name: string;
  quantity: string;
  /** What its Estimate assumes; shown in the reply, not stored. */
  assumption?: string | null;
  officialSource?: { id: string; kind: OfficialSourceKind; /** Null for a label photo. */ url: string | null; retrievedAt: Date };
  /** How much one serving of the label or Official Source behind this entry weighs; shown in the reply, not stored. */
  servingSize?: { amount: number; unit: "g" | "ml" } | null;
  /** Set for a label photo that isn't stored as an Official Source (the User wouldn't name the product): when it was sent. */
  labelPhotoAt?: Date;
};

/** Logs the Meal and returns the ids of its Food Entries, in order. */
export async function saveMeal(
  db: Db,
  meal: { userId: number; day: string; receivedAt: Date; foodEntries: FoodEntry[] },
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO meals (user_id, day, received_at) VALUES ($1, $2, $3) RETURNING id`,
      [meal.userId, meal.day, meal.receivedAt.toISOString()],
    );
    const mealId = rows[0]!.id;
    const ids: string[] = [];
    for (const [position, entry] of meal.foodEntries.entries()) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO food_entries
           (meal_id, position, name, quantity, protein, carbohydrate, fat, calories, provenance, official_source_id, label_photo_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id::text`,
        [
          mealId,
          position,
          entry.name,
          entry.quantity,
          entry.protein,
          entry.carbohydrate,
          entry.fat,
          entry.calories,
          entry.officialSource ? "official" : entry.labelPhotoAt ? "label_photo" : "estimate",
          entry.officialSource?.id ?? null,
          entry.labelPhotoAt?.toISOString() ?? null,
        ],
      );
      ids.push(inserted.rows[0]!.id);
    }
    return ids;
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
