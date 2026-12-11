import type { Db, Queryable } from "../db/db.ts";
import { nameWords, singular } from "./food-names.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { EditChange, FoodEntryEstimate, NutritionFix } from "./model-port.ts";
import { caloriesFromMacros, type Nutrition } from "./nutrition.ts";
import { preferredSource } from "./source-preference.ts";
import { NEWER_SOURCE_NOTICE } from "./replies.ts";

/**
 * Nutrition Corrections (ADR-0001): a User's typed fix to a Food's Nutrition
 * Facts, private to them. This module stores them, works out what a typed fix
 * says, and applies a User's corrections to the Food Entries they log later.
 * Which of a correction and an Official Source wins is decided by
 * source-preference.ts, never here.
 */

/** Largest amount of any Macro, and of Calories, accepted for one Food Entry; a typo like "5000g protein" must not be stored. */
export const MAX_MACRO_GRAMS = 1_000;
export const MAX_CALORIES = 5_000;

/** The Food Entry with the User's typed nutrition applied, or null if the fix says nothing usable. */
export function mergeFacts(entry: Nutrition, facts: NutritionFix): Nutrition | null {
  const given = (["protein", "carbohydrate", "fat", "calories"] as const).filter((key) => facts[key] !== undefined);
  if (given.length === 0) return null;
  const limit = (key: (typeof given)[number]) => (key === "calories" ? MAX_CALORIES : MAX_MACRO_GRAMS);
  if (!given.every((key) => Number.isFinite(facts[key]) && facts[key]! >= 0 && facts[key]! <= limit(key))) return null;
  const macros = {
    protein: facts.protein ?? entry.protein,
    carbohydrate: facts.carbohydrate ?? entry.carbohydrate,
    fat: facts.fat ?? entry.fat,
  };
  // Fixing a Macro without Calories leaves the old Calories wrong, so they follow the Macros (4/4/9).
  const calories = facts.calories ?? (given.some((key) => key !== "calories") ? caloriesFromMacros(macros) : entry.calories);
  return calories <= MAX_CALORIES ? { ...macros, calories } : null;
}

/** "1.5", "1,5", "1/2" or "½" as a number; NaN if it isn't one. */
function numberOf(text: string): number {
  const vulgar = new Map([["½", 0.5], ["¼", 0.25], ["¾", 0.75], ["⅓", 1 / 3], ["⅔", 2 / 3]]).get(text);
  if (vulgar !== undefined) return vulgar;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) return Number(text.replaceAll(",", ""));
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(text);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
  return fraction ? Number(fraction[1]) / Number(fraction[2]) : Number(text.replace(",", "."));
}

// A Map, so units like "constructor" don't find inherited keys.
const GRAMS_PER_UNIT = new Map<string, number>([
  ["g", 1], ["gram", 1], ["grams", 1], ["kg", 1000], ["oz", 28.35], ["lb", 453.6], ["lbs", 453.6],
  ["ml", 1], ["cl", 10], ["dl", 100], ["l", 1000],
]);

/** What a quantity is a count or a weight of, for scaling a correction to another amount. */
export type Reference = { servings: number; grams: number | null };

/**
 * "2 bars" is 2 servings, "300 g" is 300 grams, "1 plate" or "a bowl" one serving. Other weights
 * convert to grams ("1 kg" is 1000), and a volume counts as its weight in water ("330 ml" is 330).
 */
export function referenceOf(quantity: string): Reference {
  const match = /^(?:about |around |approx\.? |~\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\s+\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?|[½¼¾⅓⅔])\s*([\p{L}]*)/u.exec(
    quantity.trim().toLowerCase(),
  );
  if (!match) return { servings: 1, grams: null };
  const amount = numberOf(match[1]!);
  if (!(amount > 0)) return { servings: 1, grams: null };
  const unit = match[2]!;
  const perUnit = GRAMS_PER_UNIT.get(unit);
  if (perUnit !== undefined) return { servings: 1, grams: amount * perUnit };
  return { servings: amount, grams: null };
}

/** Foods are matched by their name's words in the singular, so "Quest bars" finds "Quest bar". */
export function correctionKey(name: string): string {
  return nameWords(name).map(singular).join(" ");
}

/** A stored Nutrition Correction: the Food's Nutrition Facts for `reference`. */
export type NutritionCorrection = Nutrition & {
  id: string;
  reference: Reference;
  correctedAt: Date;
  notified: boolean;
};

type Row = Record<"id" | "protein" | "carbohydrate" | "fat" | "calories" | "ref_servings", string> & {
  ref_grams: string | null;
  corrected_at: string | Date;
  notified_at: string | Date | null;
};

const COLUMNS = `id::text, protein, carbohydrate, fat, calories, ref_servings, ref_grams, corrected_at, notified_at`;

function fromRow(row: Row): NutritionCorrection {
  return {
    id: row.id,
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: Number(row.calories),
    reference: { servings: Number(row.ref_servings), grams: row.ref_grams === null ? null : Number(row.ref_grams) },
    correctedAt: new Date(row.corrected_at),
    notified: row.notified_at !== null,
  };
}

/**
 * Stores the User's Nutrition Correction for a Food Entry's Food, replacing their older one
 * for it (and so telling them again if an Official Source later takes over).
 * False when the name has no words to match on.
 */
export async function saveNutritionCorrection(
  db: Queryable,
  userId: number,
  entry: { name: string; quantity: string } & Nutrition,
  correctedAt: Date,
): Promise<boolean> {
  const key = correctionKey(entry.name);
  if (key === "") return false;
  const { servings, grams } = referenceOf(entry.quantity);
  await db.query(
    `INSERT INTO nutrition_corrections
       (user_id, name_key, food_name, protein, carbohydrate, fat, calories, ref_servings, ref_grams, corrected_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (user_id, name_key) DO UPDATE
       SET food_name = EXCLUDED.food_name, protein = EXCLUDED.protein, carbohydrate = EXCLUDED.carbohydrate,
           fat = EXCLUDED.fat, calories = EXCLUDED.calories, ref_servings = EXCLUDED.ref_servings,
           ref_grams = EXCLUDED.ref_grams, corrected_at = EXCLUDED.corrected_at, notified_at = NULL`,
    [userId, key, entry.name, entry.protein, entry.carbohydrate, entry.fat, entry.calories, servings, grams, correctedAt.toISOString()],
  );
  return true;
}

/** The User's newest Nutrition Correction for any of these names of one Food. */
async function findNutritionCorrection(db: Queryable, userId: number, names: string[]): Promise<NutritionCorrection | null> {
  const keys = [...new Set(names.map(correctionKey).filter((key) => key !== ""))];
  if (keys.length === 0) return null;
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS} FROM nutrition_corrections
      WHERE user_id = $1 AND name_key = ANY($2::text[]) ORDER BY corrected_at DESC, id DESC LIMIT 1`,
    [userId, keys],
  );
  return rows[0] ? fromRow(rows[0]) : null;
}

/** Records that the User was told a newer Official Source replaced these corrections of theirs. */
export async function tellOnce(db: Queryable, userId: number, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `UPDATE nutrition_corrections SET notified_at = now() WHERE id = ANY($1::bigint[]) AND user_id = $2 AND notified_at IS NULL`,
    [ids, userId],
  );
}

/**
 * Applies the User's Nutrition Corrections to Food Entries just resolved from
 * `estimates` (same order). A correction wins over what the entry has unless an
 * Official Source is newer (source-preference.ts); then the source stays, and
 * the User is told once that it replaced their correction. A failure leaves
 * the Food Entry as it was rather than failing the Meal.
 */
export async function applyNutritionCorrections(
  deps: { db: Db; userId: number },
  estimates: FoodEntryEstimate[],
  entries: FoodEntry[],
): Promise<FoodEntry[]> {
  return Promise.all(
    entries.map(async (entry, i) => {
      const estimate = estimates[i]!;
      try {
        return await applyTo(deps, estimate, entry);
      } catch (error) {
        console.error(`Applying the Nutrition Correction for ${estimate.name} failed`, error);
        return entry;
      }
    }),
  );
}

async function applyTo(deps: { db: Db; userId: number }, estimate: FoodEntryEstimate, entry: FoodEntry): Promise<FoodEntry> {
  const { db, userId } = deps;
  const correction = await findNutritionCorrection(db, userId, [estimate.name, entry.name]);
  if (!correction) return entry;
  const source = entry.officialSource;
  const winner = preferredSource([
    { kind: "correction" as const, date: correction.correctedAt },
    ...(source ? [{ kind: source.kind, date: source.retrievedAt }] : []),
  ]);
  if (winner?.kind !== "correction") {
    if (correction.notified) return entry;
    // Marked as told once the Food Entry is logged (see tellOnce), so a refused Meal or a question doesn't use the notice up.
    return {
      ...entry,
      assumption: entry.assumption ? `${entry.assumption}; ${NEWER_SOURCE_NOTICE}` : NEWER_SOURCE_NOTICE,
      supersededCorrectionId: correction.id,
    };
  }
  const factor = scaleFactor(correction.reference, estimate);
  if (factor === null) return entry;
  return {
    name: estimate.name,
    quantity: estimate.quantity,
    protein: correction.protein * factor,
    carbohydrate: correction.carbohydrate * factor,
    fat: correction.fat * factor,
    calories: correction.calories * factor,
    assumption: estimate.assumption ?? null,
    nutritionCorrection: { correctedAt: correction.correctedAt },
  };
}

/** How many times the corrected amount the estimate is: by weight when both are weights, else by count. Null if nonsense. */
function scaleFactor(reference: Reference, estimate: FoodEntryEstimate): number | null {
  const quantity = referenceOf(estimate.quantity);
  const grams = typeof estimate.grams === "number" && estimate.grams > 0 ? estimate.grams : quantity.grams;
  // A correction made on a weight can only scale a weight; a count of items can't be turned into one.
  if (reference.grams !== null && grams === null) return null;
  // ...and a correction made on a count can't scale a weight, unless the model counted the items.
  if (reference.grams === null && grams !== null && estimate.servings == null) return null;
  const factor = reference.grams !== null ? grams! / reference.grams : (estimate.servings ?? quantity.servings) / reference.servings;
  return Number.isFinite(factor) && factor > 0 ? factor : null;
}

/** The question "portion or nutrition?" asked about a reply to Edit, with both readings. */
export type CorrectionChoice = {
  foodEntryId: string;
  portion: { quantity: string; scale: number };
  facts: NutritionFix;
  /** The other changes of the same Edit: applied with the answer, or not at all. */
  others: EditChange[];
  askedAt: Date;
};

/** Remembers the question for the User, replacing any earlier one. */
export async function askCorrectionChoice(db: Queryable, userId: number, choice: CorrectionChoice): Promise<void> {
  await db.query(
    `INSERT INTO pending_correction_choices (user_id, food_entry_id, portion, facts, others, asked_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id) DO UPDATE
       SET food_entry_id = EXCLUDED.food_entry_id, portion = EXCLUDED.portion, facts = EXCLUDED.facts,
           others = EXCLUDED.others, asked_at = EXCLUDED.asked_at`,
    [userId, choice.foodEntryId, JSON.stringify(choice.portion), JSON.stringify(choice.facts), JSON.stringify(choice.others), choice.askedAt.toISOString()],
  );
}

type ChoiceRow = {
  food_entry_id: string;
  portion: CorrectionChoice["portion"];
  facts: NutritionFix;
  others: EditChange[];
  asked_at: string | Date;
};

function toChoice(row: ChoiceRow): CorrectionChoice {
  return { foodEntryId: row.food_entry_id, portion: row.portion, facts: row.facts, others: row.others, askedAt: new Date(row.asked_at) };
}

/** The User's waiting question, if any, left in place. */
export async function findCorrectionChoice(db: Queryable, userId: number): Promise<CorrectionChoice | null> {
  const { rows } = await db.query<ChoiceRow>(
    `SELECT food_entry_id::text, portion, facts, others, asked_at FROM pending_correction_choices WHERE user_id = $1`,
    [userId],
  );
  return rows[0] ? toChoice(rows[0]) : null;
}

/** Uses up the User's waiting question, so its answer is applied at most once; null if none is waiting. */
export async function takeCorrectionChoice(db: Queryable, userId: number, expected: CorrectionChoice): Promise<CorrectionChoice | null> {
  // Only the question that was read: a newer one asked meanwhile stays waiting.
  const { rows } = await db.query<ChoiceRow>(
    `DELETE FROM pending_correction_choices WHERE user_id = $1 AND food_entry_id = $2 AND asked_at = $3
     RETURNING food_entry_id::text, portion, facts, others, asked_at`,
    [userId, expected.foodEntryId, expected.askedAt.toISOString()],
  );
  return rows[0] ? toChoice(rows[0]) : null;
}

export async function clearCorrectionChoice(db: Queryable, userId: number): Promise<void> {
  await db.query(`DELETE FROM pending_correction_choices WHERE user_id = $1`, [userId]);
}
