import type { Db, Queryable } from "../db/db.ts";
import type { StoredKind } from "./knowledge-store.ts";
import type { Nutrition } from "./nutrition.ts";

/** A Food Entry ready to be logged. An Estimate unless an Official Source backs it. */
export type FoodEntry = Nutrition & {
  name: string;
  quantity: string;
  /** What its Estimate assumes; shown in the reply, not stored. */
  assumption?: string | null;
  officialSource?: { id: string; kind: StoredKind; /** Null for a label photo. */ url: string | null; retrievedAt: Date };
  /** How much one serving of the label or Official Source behind this entry weighs; shown in the reply, not stored. */
  servingSize?: { amount: number; unit: "g" | "ml" } | null;
  /** Set for a label photo that isn't stored as an Official Source (the User wouldn't name the product): when it was sent. */
  labelPhotoAt?: Date;
  /** Set when the User's own Nutrition Correction backs this entry: when they made it. */
  nutritionCorrection?: { correctedAt: Date };
  /** Set when an Official Source newer than this User's Nutrition Correction (its id) backs the entry; the reply tells them once. */
  supersededCorrectionId?: string;
};

/** Where a Food Entry's Nutrition Facts come from, as stored. */
export function provenanceOf(entry: FoodEntry): "official" | "label_photo" | "nutrition_correction" | "estimate" {
  if (entry.officialSource) return "official";
  if (entry.labelPhotoAt) return "label_photo";
  return entry.nutritionCorrection ? "nutrition_correction" : "estimate";
}

/** Logs the Meal and returns the ids of its Food Entries, in order. */
export async function saveMeal(db: Db, meal: NewMeal): Promise<string[]> {
  return db.transaction((tx) => insertMeal(tx, meal));
}

type NewMeal = { userId: number; day: string; receivedAt: Date; foodEntries: FoodEntry[] };

/**
 * Like `saveMeal`, but first runs `claim` in the same transaction; if it
 * returns false nothing is saved and the result is null. A failure after the
 * claim rolls the claim back too, so it is never spent without a Meal.
 */
export async function saveMealOnce(
  db: Db,
  meal: NewMeal,
  claim: (tx: Queryable) => Promise<boolean>,
): Promise<string[] | null> {
  return db.transaction(async (tx) => ((await claim(tx)) ? insertMeal(tx, meal) : null));
}

async function insertMeal(tx: Queryable, meal: NewMeal): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO meals (user_id, day, received_at) VALUES ($1, $2, $3) RETURNING id`,
    [meal.userId, meal.day, meal.receivedAt.toISOString()],
  );
  return insertFoodEntries(tx, rows[0]!.id, 0, meal.foodEntries);
}

/** Inserts Food Entries into a Meal from `firstPosition` on, and returns their ids in order. */
export async function insertFoodEntries(tx: Queryable, mealId: string, firstPosition: number, foodEntries: FoodEntry[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, entry] of foodEntries.entries()) {
    const position = firstPosition + i;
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
        provenanceOf(entry),
        entry.officialSource?.id ?? null,
        entry.labelPhotoAt?.toISOString() ?? null,
      ],
    );
    ids.push(inserted.rows[0]!.id);
  }
  return ids;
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

/** A logged Meal with its Food Entries, for showing a Day. */
export type LoggedMeal = { day: string; receivedAt: Date; foodEntries: (Nutrition & { name: string; quantity: string; preparation: string | null; note: string | null })[] };

/** Every Meal the User logged on `day`, earliest first. */
export async function mealsOn(db: Queryable, userId: number, day: string): Promise<LoggedMeal[]> {
  const { rows } = await db.query<
    { meal_id: string; day: string; received_at: string | Date; name: string; quantity: string; preparation: string | null; note: string | null } & Record<keyof Nutrition, string>
  >(
    `SELECT m.id::text AS meal_id, m.day::text AS day, m.received_at, f.name, f.quantity, f.protein, f.carbohydrate, f.fat, f.calories, f.preparation, f.note
       FROM meals m JOIN food_entries f ON f.meal_id = m.id
      WHERE m.user_id = $1 AND m.day = $2
      ORDER BY m.received_at, m.id, f.position`,
    [userId, day],
  );
  const meals = new Map<string, LoggedMeal>();
  for (const row of rows) {
    const meal = meals.get(row.meal_id) ?? { day: row.day, receivedAt: new Date(row.received_at), foodEntries: [] };
    meal.foodEntries.push({
      name: row.name,
      quantity: row.quantity,
      protein: Number(row.protein),
      carbohydrate: Number(row.carbohydrate),
      fat: Number(row.fat),
      calories: Number(row.calories),
      preparation: row.preparation,
      note: row.note,
    });
    meals.set(row.meal_id, meal);
  }
  return [...meals.values()];
}
