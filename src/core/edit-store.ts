import type { Db, Queryable } from "../db/db.ts";
import type { StoredKind } from "./knowledge-store.ts";
import { type FoodEntry, provenanceOf } from "./meal-store.ts";
import type { EditRequest } from "./model-port.ts";
import type { Nutrition } from "./nutrition.ts";
import { sanitizeName, sanitizeNote } from "./sanitize.ts";

/**
 * SQL for editing and deleting logged Food Entries, and for the pending edit
 * between an Edit tap and the User's reply. Every query is scoped to the User,
 * so nobody can reach another User's Food Entries.
 */

/** A logged Food Entry, with where it sits. */
export type StoredFoodEntry = FoodEntry & {
  id: string;
  mealId: string;
  day: string;
  /** Where its numbers come from. */
  provenance: EditRequest["foodEntry"]["source"];
  /** The kind of Official Source behind it, if any (a label photo's too). */
  sourceKind: StoredKind | null;
  /** The assumption its Preparation Corrections left, e.g. "🍳 USDA chicken breast + a lot of oil". */
  preparation: string | null;
  /** The User's Notes on it. */
  note: string | null;
};

const SELECT_FOOD_ENTRY = `
  SELECT f.id::text, f.meal_id::text AS meal_id, m.day::text AS day, f.name, f.quantity,
         f.protein, f.carbohydrate, f.fat, f.calories, f.provenance, f.preparation, f.note, o.kind AS source_kind
    FROM food_entries f JOIN meals m ON m.id = f.meal_id
    LEFT JOIN official_sources o ON o.id = f.official_source_id`;

type FoodEntryRow = Record<keyof Nutrition | "id" | "meal_id" | "day" | "name" | "quantity", string> & {
  provenance: StoredFoodEntry["provenance"];
  preparation: string | null;
  note: string | null;
  source_kind: StoredKind | null;
};

function toStoredFoodEntry(row: FoodEntryRow): StoredFoodEntry {
  return {
    id: row.id,
    mealId: row.meal_id,
    day: row.day,
    name: row.name,
    quantity: row.quantity,
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: Number(row.calories),
    provenance: row.provenance,
    sourceKind: row.source_kind,
    preparation: row.preparation,
    note: row.note,
  };
}

/** The User's Food Entry with this id, or null if there is none or it is someone else's. */
export async function findFoodEntry(db: Queryable, userId: number, id: string): Promise<StoredFoodEntry | null> {
  const { rows } = await db.query<FoodEntryRow>(`${SELECT_FOOD_ENTRY} WHERE f.id = $1 AND m.user_id = $2`, [
    id,
    userId,
  ]);
  return rows[0] ? toStoredFoodEntry(rows[0]) : null;
}

/** The Food Entries of one of the User's Meals, in the order they were logged. */
export async function mealFoodEntries(db: Queryable, userId: number, mealId: string): Promise<StoredFoodEntry[]> {
  const { rows } = await db.query<FoodEntryRow>(
    `${SELECT_FOOD_ENTRY} WHERE f.meal_id = $1 AND m.user_id = $2 ORDER BY f.position`,
    [mealId, userId],
  );
  return rows.map(toStoredFoodEntry);
}

/** Sets a Food Entry's quantity, Macros and Calories. False if it isn't the User's. */
export async function updatePortion(
  db: Queryable,
  userId: number,
  id: string,
  portion: Nutrition & { quantity: string },
): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE food_entries f
        SET quantity = $3, protein = $4, carbohydrate = $5, fat = $6, calories = $7
       FROM meals m
      WHERE m.id = f.meal_id AND f.id = $1 AND m.user_id = $2
      RETURNING f.id`,
    [id, userId, portion.quantity, portion.protein, portion.carbohydrate, portion.fat, portion.calories],
  );
  return rows.length > 0;
}

/**
 * Deletes one of the User's Food Entries, and its Meal if nothing is left in it.
 * False if it isn't the User's. Run it in a transaction.
 */
export async function deleteFoodEntry(tx: Queryable, userId: number, id: string): Promise<boolean> {
  const { rows } = await tx.query<{ meal_id: string }>(
    `DELETE FROM food_entries f USING meals m
      WHERE m.id = f.meal_id AND f.id = $1 AND m.user_id = $2
      RETURNING f.meal_id::text AS meal_id`,
    [id, userId],
  );
  if (!rows[0]) return false;
  await tx.query(
    `DELETE FROM meals m WHERE m.id = $1 AND NOT EXISTS (SELECT 1 FROM food_entries f WHERE f.meal_id = m.id)`,
    [rows[0].meal_id],
  );
  return true;
}

/** Deletes one of the User's Meals with all its Food Entries. False if it isn't the User's. */
export async function deleteMeal(db: Queryable, userId: number, mealId: string): Promise<boolean> {
  const { rows } = await db.query(`DELETE FROM meals WHERE id = $1 AND user_id = $2 RETURNING id`, [mealId, userId]);
  return rows.length > 0;
}

/** Remembers that the User tapped Edit on this Food Entry, replacing any earlier pending edit. */
export async function startPendingEdit(db: Queryable, userId: number, foodEntryId: string, now: Date): Promise<void> {
  await db.query(
    `INSERT INTO pending_edits (user_id, food_entry_id, started_at) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET food_entry_id = EXCLUDED.food_entry_id, started_at = EXCLUDED.started_at`,
    [userId, foodEntryId, now.toISOString()],
  );
}

/** The User's pending edit, if any, left in place. */
export async function findPendingEdit(
  db: Queryable,
  userId: number,
): Promise<{ foodEntryId: string; startedAt: Date } | null> {
  const { rows } = await db.query<{ food_entry_id: string; started_at: string | Date }>(
    `SELECT food_entry_id::text, started_at FROM pending_edits WHERE user_id = $1`,
    [userId],
  );
  const row = rows[0];
  return row ? { foodEntryId: row.food_entry_id, startedAt: new Date(row.started_at) } : null;
}

/**
 * Uses up the User's pending edit of this Food Entry. False if it was already
 * used up, e.g. by the same reply arriving twice; run it in the transaction
 * that applies the edit, so the edit is applied at most once.
 */
export async function takePendingEdit(tx: Queryable, userId: number, foodEntryId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `DELETE FROM pending_edits WHERE user_id = $1 AND food_entry_id = $2 RETURNING user_id`,
    [userId, foodEntryId],
  );
  return rows.length > 0;
}

export async function clearPendingEdit(db: Queryable, userId: number): Promise<void> {
  await db.query(`DELETE FROM pending_edits WHERE user_id = $1`, [userId]);
}

/** A message that used up a pending edit. */
export type EditReply = { messageId: number; reply: string; applied: boolean; receivedAt: Date };

/**
 * Records the message that used up the User's pending edit. Run it in the
 * transaction that uses the edit up. Forgets the User's records from more than
 * 2 days before, as #28 does for Telegram updates.
 */
export async function recordEditReply(tx: Queryable, userId: number, reply: EditReply): Promise<void> {
  await tx.query(
    `INSERT INTO edit_replies (user_id, message_id, reply, applied, received_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, message_id) DO NOTHING`,
    [userId, reply.messageId, reply.reply, reply.applied, reply.receivedAt.toISOString()],
  );
  await tx.query(`DELETE FROM edit_replies WHERE user_id = $1 AND received_at < $2::timestamptz - interval '2 days'`, [
    userId,
    reply.receivedAt.toISOString(),
  ]);
}

/** How this message of the User's used up a pending edit: null if it didn't, else whether it changed something. */
export async function findEditReply(
  db: Queryable,
  userId: number,
  messageId: number,
): Promise<{ applied: boolean } | null> {
  const { rows } = await db.query<{ applied: boolean }>(
    `SELECT applied FROM edit_replies WHERE user_id = $1 AND message_id = $2`,
    [userId, messageId],
  );
  return rows[0] ? { applied: rows[0].applied } : null;
}

/** The latest message that used up one of the User's pending edits, if any. */
export async function latestEditReply(db: Queryable, userId: number): Promise<EditReply | null> {
  const { rows } = await db.query<{ message_id: string; reply: string; applied: boolean; received_at: string | Date }>(
    `SELECT message_id::text, reply, applied, received_at FROM edit_replies
      WHERE user_id = $1 ORDER BY received_at DESC, message_id DESC LIMIT 1`,
    [userId],
  );
  const row = rows[0];
  return row
    ? { messageId: Number(row.message_id), reply: row.reply, applied: row.applied, receivedAt: new Date(row.received_at) }
    : null;
}

/**
 * Sets a Food Entry's Macros and Calories to the User's Nutrition Correction. It no longer
 * cites an Official Source or label photo. False if it isn't the User's.
 */
export async function updateNutrition(db: Queryable, userId: number, id: string, nutrition: Nutrition): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE food_entries f
        SET protein = $3, carbohydrate = $4, fat = $5, calories = $6,
            provenance = 'nutrition_correction', official_source_id = NULL, label_photo_at = NULL, preparation = NULL
       FROM meals m
      WHERE m.id = f.meal_id AND f.id = $1 AND m.user_id = $2
      RETURNING f.id`,
    [id, userId, nutrition.protein, nutrition.carbohydrate, nutrition.fat, nutrition.calories],
  );
  return rows.length > 0;
}

/**
 * Replaces a Food Entry with another (a label photo's facts, backed by its Official Source),
 * keeping its place in its Meal. False if it isn't the User's.
 */
export async function replaceFoodEntry(db: Queryable, userId: number, id: string, entry: FoodEntry): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE food_entries f
        SET name = $3, quantity = $4, protein = $5, carbohydrate = $6, fat = $7, calories = $8,
            provenance = $9, official_source_id = $10, label_photo_at = $11, preparation = NULL
       FROM meals m
      WHERE m.id = f.meal_id AND f.id = $1 AND m.user_id = $2
      RETURNING f.id`,
    [
      id,
      userId,
      sanitizeName(entry.name),
      sanitizeName(entry.quantity),
      entry.protein,
      entry.carbohydrate,
      entry.fat,
      entry.calories,
      provenanceOf(entry),
      entry.officialSource?.id ?? null,
      entry.labelPhotoAt?.toISOString() ?? null,
    ],
  );
  return rows.length > 0;
}

/**
 * Adds Food Entries to one of the User's Meals, right after the Food Entry `after`
 * (or at the end), and returns their ids, in order. Null if the Meal isn't the User's.
 * Run it in the transaction that applies the Edit: it locks the Meal.
 */
export async function addFoodEntries(
  tx: Queryable,
  userId: number,
  mealId: string,
  entries: FoodEntry[],
  after?: string,
): Promise<string[] | null> {
  if (entries.length === 0) return [];
  const { rows } = await tx.query<{ next: string }>(
    `SELECT coalesce(
              (SELECT f.position + 1 FROM food_entries f WHERE f.id = $3 AND f.meal_id = m.id),
              (SELECT coalesce(max(f.position), -1) + 1 FROM food_entries f WHERE f.meal_id = m.id)
            ) AS next
       FROM meals m WHERE m.id = $1 AND m.user_id = $2 FOR UPDATE`,
    [mealId, userId, after ?? null],
  );
  if (!rows[0]) return null;
  const start = Number(rows[0].next);
  await tx.query(`UPDATE food_entries SET position = position + $3 WHERE meal_id = $1 AND position >= $2`, [
    mealId,
    start,
    entries.length,
  ]);
  const ids: string[] = [];
  for (const [i, entry] of entries.entries()) {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO food_entries
         (meal_id, position, name, quantity, protein, carbohydrate, fat, calories, provenance, official_source_id, label_photo_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id::text`,
      [
        mealId,
        start + i,
        sanitizeName(entry.name),
        sanitizeName(entry.quantity),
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

/** Moves one of the User's Meals, with all its Food Entries, to another Day. False if it isn't the User's. */
export async function moveMeal(tx: Queryable, userId: number, mealId: string, day: string): Promise<boolean> {
  const { rows } = await tx.query(`UPDATE meals SET day = $3 WHERE id = $1 AND user_id = $2 RETURNING id`, [mealId, userId, day]);
  return rows.length > 0;
}

/**
 * Moves one of the User's Food Entries into a new Meal of its own on another Day. The new Meal keeps
 * the time the old one was received. False if the Food Entry isn't the User's.
 */
export async function moveFoodEntry(tx: Queryable, userId: number, id: string, day: string): Promise<boolean> {
  const { rows } = await tx.query<{ id: string; old_meal_id: string }>(
    `INSERT INTO meals (user_id, day, received_at)
     SELECT m.user_id, $3, m.received_at FROM meals m JOIN food_entries f ON f.meal_id = m.id
      WHERE f.id = $1 AND m.user_id = $2
     RETURNING id::text, (SELECT meal_id::text FROM food_entries WHERE id = $1) AS old_meal_id`,
    [id, userId, day],
  );
  if (!rows[0]) return false;
  const moved = await tx.query(`UPDATE food_entries SET meal_id = $2, position = 0 WHERE id = $1 RETURNING id`, [id, rows[0].id]);
  if (moved.rows.length === 0) return false;
  // Never leave an empty Meal behind, even if its other Food Entries went meanwhile.
  await tx.query(`DELETE FROM meals m WHERE m.id = $1 AND NOT EXISTS (SELECT 1 FROM food_entries f WHERE f.meal_id = m.id)`, [
    rows[0].old_meal_id,
  ]);
  return true;
}

/**
 * Sets a Food Entry's Macros and Calories to a Preparation Correction's re-estimate. It is an
 * Estimate now, citing no Official Source or label photo, and `preparation` says what it assumes.
 * False if it isn't the User's.
 */
export async function updatePreparation(
  db: Queryable,
  userId: number,
  id: string,
  nutrition: Nutrition,
  preparation: string,
): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE food_entries f
        SET protein = $3, carbohydrate = $4, fat = $5, calories = $6, preparation = $7,
            provenance = 'estimate', official_source_id = NULL, label_photo_at = NULL
       FROM meals m
      WHERE m.id = f.meal_id AND f.id = $1 AND m.user_id = $2
      RETURNING f.id`,
    [id, userId, nutrition.protein, nutrition.carbohydrate, nutrition.fat, nutrition.calories, sanitizeNote(preparation)],
  );
  return rows.length > 0;
}

/** Stores the User's Note on a Food Entry, after any Note it already has. False if it isn't the User's. */
export async function addNote(db: Queryable, userId: number, id: string, note: string): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE food_entries f SET note = CASE WHEN f.note IS NULL THEN $3 ELSE f.note || '; ' || $3 END
       FROM meals m
      WHERE m.id = f.meal_id AND f.id = $1 AND m.user_id = $2
      RETURNING f.id`,
    [id, userId, sanitizeNote(note)],
  );
  return rows.length > 0;
}
