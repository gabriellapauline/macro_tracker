import type { Db } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import {
  type DeleteRequest,
  entriesNamed,
  isCancel,
  isClearlyAnEdit,
  readDelete,
  readSimplePortion,
} from "./edit-replies.ts";
import {
  deleteFoodEntry,
  deleteMeal,
  findFoodEntry,
  mealFoodEntries,
  startPendingEdit,
  type StoredFoodEntry,
  takePendingEdit,
  updatePortion,
} from "./edit-store.ts";
import { dayTotal } from "./meal-store.ts";
import type { ModelPort, PortionReading } from "./model-port.ts";
import type { Nutrition } from "./nutrition.ts";
import {
  dayTotalLine,
  EDIT_CANCELLED,
  EDIT_EXPIRED,
  editButtonLabel,
  editPrompt,
  FOOD_ENTRY_NOT_FOUND,
  foodEntryDeleted,
  foodNotInMeal,
  mealDeleted,
  nutritionCorrectionNotYet,
  portionNotUnderstood,
  portionUpdated,
  severalFoodsMatch,
  TAP_EDIT_FIRST,
} from "./replies.ts";

/**
 * Editing a logged Food Entry. Tapping Edit starts a pending edit; the User's
 * next text message is read as that edit: a Portion Correction, or deleting
 * the Food Entry or its whole Meal.
 *
 * A pending edit is used up by the next text message, whatever it says, so an
 * edit that isn't understood never traps later Meals. It is cancelled by any
 * command or "cancel", replaced by tapping another Edit, and expires after
 * EDIT_WINDOW_MS, so a forgotten tap can't swallow a Meal sent later. A late
 * reply that can only be an edit ("half", "delete") gets told the edit expired
 * instead of being logged as a Meal. If applying the edit fails (the model or
 * database is down), the edit stays pending so the User can retry.
 */

/** How long after tapping Edit the next message still counts as the edit. */
export const EDIT_WINDOW_MS = 15 * 60_000;

/** Allowed slack between Telegram's clock (messages) and ours (taps). */
const CLOCK_SKEW_MS = 5_000;

/** Longest quantity accepted from the model, so a runaway answer can't flood the reply. */
const MAX_QUANTITY_LENGTH = 60;

/**
 * Plausible range for a Portion Correction's scale. Outside it the reading is
 * almost certainly wrong (e.g. the model returning 300 for "300g" after
 * "1 plate"), and a wrong Day total is worse than asking again.
 */
const MIN_SCALE = 0.01;
const MAX_SCALE = 50;

type Deps = { db: Db; model: ModelPort };

/** The Edit button for a Food Entry. Its data stays well under Telegram's 64-byte limit. */
export function editButton(entry: { id: string; name: string }): InlineButton {
  return { text: editButtonLabel(entry.name), data: `edit:${entry.id}` };
}

/** Handles a tap on an Edit button: checks the Food Entry is the User's and asks what to change. */
export async function startEdit(deps: Deps, tap: { userId: number; data: string; now: Date }): Promise<Reply[]> {
  // Ids are bigint; more than 18 digits can't be one of ours and would overflow the query.
  const match = /^edit:(\d{1,18})$/.exec(tap.data);
  const entry = match ? await findFoodEntry(deps.db, tap.userId, match[1]!) : null;
  if (!entry) return [{ text: FOOD_ENTRY_NOT_FOUND }];
  await startPendingEdit(deps.db, tap.userId, entry.id, tap.now);
  return [{ text: editPrompt(entry) }];
}

/**
 * Applies the User's message as the edit they started, if one is pending.
 * Returns null when there is none, so the message is handled as usual.
 */
export async function continueEdit(
  deps: Deps,
  message: { userId: number; text: string; now: Date },
): Promise<Reply[] | null> {
  const { db } = deps;
  if (message.text.startsWith("/")) {
    await takePendingEdit(db, message.userId);
    return null;
  }
  const text = message.text.trim();
  const pending = await takePendingEdit(db, message.userId);
  // "half" or "remove the coke" without a tap is still an edit; never log it as a Meal.
  if (!pending) return isClearlyAnEdit(text) ? [{ text: TAP_EDIT_FIRST }] : null;

  const elapsed = message.now.getTime() - pending.startedAt.getTime();
  if (elapsed < -CLOCK_SKEW_MS) {
    // Sent before the tap was handled (a backlog after downtime), so it can't be the
    // reply to the edit prompt. Keep the edit for the message that is.
    await startPendingEdit(db, message.userId, pending.foodEntryId, pending.startedAt);
    return null;
  }
  const entry = await findFoodEntry(db, message.userId, pending.foodEntryId);
  if (!entry || elapsed > EDIT_WINDOW_MS) {
    if (isCancel(text)) return [{ text: EDIT_CANCELLED }];
    // A late "half", "delete" or "2 plates" is still meant as the edit; never log it as a Meal.
    const meantAsEdit = isClearlyAnEdit(text) || (entry !== null && readSimplePortion(entry.quantity, text) !== null);
    return meantAsEdit ? [{ text: EDIT_EXPIRED }] : null;
  }

  if (isCancel(text)) return [{ text: EDIT_CANCELLED }];
  try {
    const deletion = readDelete(text);
    if (deletion) return await deleteFor(db, message.userId, entry, deletion);
    return await correctPortion(deps, message.userId, entry, text);
  } catch (error) {
    // The model or database failed: keep the edit pending so "try again" retries the edit.
    await startPendingEdit(db, message.userId, entry.id, pending.startedAt);
    throw error;
  }
}

async function deleteFor(
  db: Db,
  userId: number,
  tapped: StoredFoodEntry,
  request: DeleteRequest,
): Promise<Reply[]> {
  if (request.target === "meal") {
    const entries = await mealFoodEntries(db, userId, tapped.mealId);
    if (!(await deleteMeal(db, userId, tapped.mealId))) return [{ text: FOOD_ENTRY_NOT_FOUND }];
    return withDayTotal(db, userId, tapped.day, mealDeleted(entries.map((e) => e.name)));
  }

  let target = tapped;
  if (request.target === "named") {
    const matches = entriesNamed(await mealFoodEntries(db, userId, tapped.mealId), request.name);
    if (matches.length === 0) return [{ text: foodNotInMeal(request.name) }];
    if (matches.length > 1) return [{ text: severalFoodsMatch(request.name) }];
    target = matches[0]!;
  }
  if (!(await deleteFoodEntry(db, userId, target.id))) return [{ text: FOOD_ENTRY_NOT_FOUND }];
  return withDayTotal(db, userId, tapped.day, foodEntryDeleted(target));
}

async function correctPortion(deps: Deps, userId: number, entry: StoredFoodEntry, reply: string): Promise<Reply[]> {
  const simple = readSimplePortion(entry.quantity, reply);
  const reading: PortionReading = simple
    ? { kind: "portion", ...simple }
    : await deps.model.readPortion({ foodEntry: { name: entry.name, quantity: entry.quantity }, reply });

  if (reading.kind === "nutrition") return [{ text: nutritionCorrectionNotYet(entry.name) }];
  const corrected = reading.kind === "portion" ? rescale(entry, reading) : null;
  if (!corrected) return [{ text: portionNotUnderstood(entry.name) }];

  if (!(await updatePortion(deps.db, userId, entry.id, corrected))) return [{ text: FOOD_ENTRY_NOT_FOUND }];
  const [updated] = await withDayTotal(deps.db, userId, entry.day, portionUpdated({ name: entry.name, ...corrected }));
  return [{ ...updated!, buttons: [[editButton(entry)]] }];
}

/** The Food Entry at its new portion, or null if the portion makes no sense. */
function rescale(entry: Nutrition, portion: { quantity: string; scale: number }): (Nutrition & { quantity: string }) | null {
  const quantity = portion.quantity.trim();
  if (!quantity || quantity.length > MAX_QUANTITY_LENGTH) return null;
  const { scale } = portion;
  if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) return null;
  const nutrition = {
    protein: entry.protein * scale,
    carbohydrate: entry.carbohydrate * scale,
    fat: entry.fat * scale,
    calories: entry.calories * scale,
  };
  if (!Object.values(nutrition).every(Number.isFinite)) return null;
  return { quantity, ...nutrition };
}

/** A reply that says what changed, followed by the Day's updated total, as in a Meal reply. */
async function withDayTotal(db: Db, userId: number, day: string, changed: string): Promise<Reply[]> {
  const total = await dayTotal(db, userId, day);
  return [{ text: `${changed}\n\n${dayTotalLine(total)}` }];
}
