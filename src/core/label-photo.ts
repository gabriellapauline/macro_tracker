import type { Db } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import { nameWords } from "./food-names.ts";
import { clearPendingLabel, findPendingLabel, startPendingLabel, takePendingLabel } from "./label-store.ts";
import { isPlausible, logFoodEntries } from "./log-meal.ts";
import { ModelLimitReached } from "./model-limit.ts";
import { saveOfficialSource } from "./knowledge-store.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { LabelReading, MealImage, ModelPort } from "./model-port.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import { foodNames } from "./official-sources.ts";
import { readPastDay } from "./past-days.ts";
import { clearPendingEdit } from "./edit-store.ts";
import {
  IMPLAUSIBLE_NUTRITION,
  LABEL_NAME_PROMPT,
  LABEL_NAME_TOO_LONG,
  LABEL_NOT_WAITING,
  LABEL_SKIP_BUTTON_DATA,
  LABEL_SKIP_BUTTON_TEXT,
} from "./replies.ts";

/** The Food Entry's name when the User won't name a label's product. */
const UNNAMED_LABEL_FOOD = "Packaged food";

/** A product name longer than this is no name; asking again keeps a pasted paragraph out of the store. */
const MAX_NAME_LENGTH = 100;

/** How long the bot waits for a product's name before treating the next message as a new one. */
const NAME_WAIT_MS = 30 * 60 * 1000;

/** Answers that mean the User won't name the product, matched as words (punctuation gone), so "n/a" is "n a". */
const WONT_NAME = /^(?:no|nope|nah|skip|idk|n a|na|none|unknown|no name|dont know|i dont know|dunno|never mind|nevermind|nvm)$/;

/**
 * Handles a photo of a packaging nutrition label, as a reusable step for any
 * flow that receives a photo (e.g. a label photo sent as a Nutrition Correction).
 *
 * Null when the photo isn't a label (or its caption can't be read as one
 * Meal), so the caller treats it as food. Otherwise:
 * - a name on the label (or in the caption): the label is stored as a shared
 *   Official Source and logged as a Food Entry that cites the photo and its date;
 * - no name: the bot asks for it, and `continueLabel` finishes the job.
 */
export async function logLabelPhoto(
  deps: { db: Db; model: ModelPort },
  photo: { userId: number; image: MealImage; caption?: string; now: Date },
): Promise<Reply[] | null> {
  const mention = readPastDay(photo.caption?.trim() ?? "");
  // The Meal path refuses a caption naming several Days; the label path doesn't second-guess it.
  if ("severalDays" in mention) return null;
  const reading = await readLabel(deps.model, { image: photo.image, text: mention.text });
  // A photo that isn't a label is left to the caller, which also drops any question about an earlier label.
  if (!reading || isBlank(reading)) return null;
  // A new label answers no question the bot asked about an earlier one.
  await clearPendingLabel(deps.db, photo.userId);
  if (!isPlausibleReading(reading)) return [{ text: IMPLAUSIBLE_NUTRITION }];

  // A label handled here replaces any Edit the User started, so their next message isn't read as that edit.
  await clearPendingEdit(deps.db, photo.userId);
  const name = nameOf(reading);
  if (name) return logLabel(deps, { userId: photo.userId, reading, name, daysAgo: mention.daysAgo, now: photo.now });
  await clearPendingEdit(deps.db, photo.userId);
  await startPendingLabel(deps.db, photo.userId, { reading, daysAgo: mention.daysAgo, receivedAt: photo.now });
  return [{ text: LABEL_NAME_PROMPT, buttons: [[labelNameButton()]] }];
}

/**
 * A failed read leaves the photo to be handled as food rather than losing the Meal.
 * Reaching the daily limit is not a failure to swallow: it replaces the reply, as everywhere.
 */
async function readLabel(model: ModelPort, input: { image: MealImage; text: string }): Promise<LabelReading | null> {
  try {
    return await model.readLabel(input);
  } catch (error) {
    if (error instanceof ModelLimitReached) throw error;
    console.error("Reading the photo as a label failed", error);
    return null;
  }
}

/**
 * The User's next message after the bot asked for a label's product name: the
 * name, or a refusal to give one. Null when no question is waiting, it has
 * expired, or the message is a command (which drops the question), so the
 * message is handled as usual.
 */
export async function continueLabel(
  deps: { db: Db },
  message: { userId: number; text: string; now: Date },
): Promise<Reply[] | null> {
  const { db } = deps;
  const pending = await findPendingLabel(db, message.userId);
  if (!pending) return null;
  const text = message.text.trim();
  if (text.startsWith("/") || isExpired(pending.receivedAt, message.now)) {
    await clearPendingLabel(db, message.userId);
    return null;
  }
  if (WONT_NAME.test(nameWords(text).join(" "))) return skipLabelName(deps, message);
  if (looksLikeMeal(text)) {
    await clearPendingLabel(db, message.userId);
    return null;
  }
  if (nameWords(text).length === 0) return [{ text: LABEL_NAME_PROMPT, buttons: [[labelNameButton()]] }];
  if (text.length > MAX_NAME_LENGTH) return [{ text: LABEL_NAME_TOO_LONG, buttons: [[labelNameButton()]] }];

  const taken = await takePendingLabel(db, message.userId);
  if (!taken) return null;
  return logLabel(deps, { userId: message.userId, reading: taken.reading, name: text, daysAgo: taken.daysAgo, now: message.now });
}

function labelNameButton(): InlineButton {
  return { text: LABEL_SKIP_BUTTON_TEXT, data: LABEL_SKIP_BUTTON_DATA };
}

/**
 * A quantity first with a unit ("200g chicken") or several foods ("2 eggs and toast") is a
 * new Meal, not a product's name. "5 Hour Energy" and "7 Up" are names.
 */
function looksLikeMeal(text: string): boolean {
  if (!/^\d+(?:[.,]\d+)?\s*[\p{L}]/u.test(text)) return false;
  return /^\d+(?:[.,]\d+)?\s*(?:x|g|kg|ml|l)\s+\p{L}/iu.test(text) || /,|\b(?:and|with)\b/i.test(text);
}

/** abs: a backlog after downtime may arrive with older message dates. */
function isExpired(askedAt: Date, now: Date): boolean {
  return Math.abs(now.getTime() - askedAt.getTime()) > NAME_WAIT_MS;
}

/** Whether a button tap is for a label waiting for a name. */
export function isLabelButton(data: string): boolean {
  return data === LABEL_SKIP_BUTTON_DATA;
}

/** The User won't name the label's product: it applies to that Food Entry only and isn't stored. */
export async function skipLabelName(deps: { db: Db }, request: { userId: number; now: Date }): Promise<Reply[]> {
  const taken = await takePendingLabel(deps.db, request.userId);
  if (!taken || isExpired(taken.receivedAt, request.now)) return [{ text: LABEL_NOT_WAITING }];
  const entry = labelEntry(taken.reading, UNNAMED_LABEL_FOOD);
  return logFoodEntries(deps.db, {
    userId: request.userId,
    foodEntries: [{ ...entry, labelPhotoAt: taken.receivedAt }],
    daysAgo: taken.daysAgo,
    now: request.now,
  });
}

/** Stores the label under `name` as a shared Official Source and logs a Food Entry backed by it. */
async function logLabel(
  deps: { db: Db },
  label: { userId: number; reading: LabelReading; name: string; daysAgo: number; now: Date },
): Promise<Reply[]> {
  const { db } = deps;
  const { reading, name } = label;
  const names = reading.brand && reading.product ? foodNames(reading.brand, reading.product) : { foodName: name, product: name };
  const source = await saveOfficialSource(db, {
    kind: "label_photo",
    ...names,
    serving: reading.serving,
    protein: reading.protein,
    carbohydrate: reading.carbohydrate,
    fat: reading.fat,
    calories: reading.calories,
    url: null,
    retrievedAt: label.now,
  });
  // Only a name with no words to match on gets here; the label then applies to this Food Entry only.
  const entry: FoodEntry = source
    ? {
        ...labelEntry(reading, source.foodName),
        officialSource: { id: source.id, kind: "label_photo", url: null, retrievedAt: source.retrievedAt },
      }
    : { ...labelEntry(reading, name), labelPhotoAt: label.now };
  return logFoodEntries(db, { userId: label.userId, foodEntries: [entry], daysAgo: label.daysAgo, now: label.now });
}

/** One serving of the label's Nutrition Facts as a Food Entry. */
function labelEntry(reading: LabelReading, name: string): FoodEntry {
  return {
    name,
    quantity: reading.serving,
    protein: reading.protein,
    carbohydrate: reading.carbohydrate,
    fat: reading.fat,
    calories: reading.calories ?? caloriesFromMacros(reading),
  };
}

/** The product's full name, brand first, when the packaging or caption gave one. */
function nameOf(reading: LabelReading): string | null {
  if (!reading.product) return null;
  const { foodName } = foodNames(reading.brand ?? "", reading.product);
  return nameWords(foodName).length > 0 ? foodName : null;
}

/** A "label" with nothing on it to log, e.g. a blurry one read as all zeros. */
function isBlank(reading: LabelReading): boolean {
  return reading.protein === 0 && reading.carbohydrate === 0 && reading.fat === 0 && reading.calories === null;
}

function isPlausibleReading(reading: LabelReading): boolean {
  return isPlausible(labelEntry(reading, ""));
}
