import type { Db } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import { nameWords } from "./food-names.ts";
import { clearPendingLabel, findPendingLabel, startPendingLabel, takePendingLabel } from "./label-store.ts";
import { isPlausible, logFoodEntries } from "./log-food-entries.ts";
import { ModelLimitReached } from "./model-limit.ts";
import type { OfficialSource } from "./knowledge-store.ts";
import { contributeSource, reportButtons } from "./shared-sources.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { LabelReading, MealImage, ModelPort } from "./model-port.ts";
import { caloriesFromMacros, MAX_MACRO_GRAMS, type Macros } from "./nutrition.ts";
import { foodNames, isCredible, onlyYou } from "./official-sources.ts";
import { readPastDay } from "./past-days.ts";
import { editButton, withDayTotal } from "./edit-food-entry.ts";
import { clearPendingEdit, findFoodEntry, replaceFoodEntry, type StoredFoodEntry } from "./edit-store.ts";
import { clearCorrectionChoice, referenceOf } from "./nutrition-corrections.ts";
import { sanitizeName } from "./sanitize.ts";
import { ensureUser } from "./users.ts";
import {
  FOOD_ENTRY_NOT_FOUND,
  foodEntryLine,
  IMPLAUSIBLE_NUTRITION,
  LABEL_CANT_SCALE,
  labelFixed,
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
 *
 * With `correcting`, the photo was sent as a reply to Edit: the label is stored the
 * same way, as a shared Official Source and never a private Nutrition Correction,
 * but it fixes that Food Entry instead of logging a new one.
 */
export async function logLabelPhoto(
  deps: { db: Db; model: ModelPort },
  photo: { userId: number; image: MealImage; caption?: string; now: Date; correcting?: StoredFoodEntry },
): Promise<Reply[] | null> {
  const mention = readPastDay(photo.caption?.trim() ?? "");
  // The Meal path refuses a caption naming several Days; the label path doesn't second-guess it.
  if ("severalDays" in mention) return null;
  const reading = await readLabel(deps.model, { image: photo.image, text: mention.text });
  // A photo that isn't a label is left to the caller, which also drops any question about an earlier label.
  if (!reading || isBlank(reading)) return null;
  // A label photo answers no question the bot asked about an earlier label, and replaces any
  // Edit the User started, so their next message isn't read as either.
  await clearPendingLabel(deps.db, photo.userId);
  if (!isPlausibleReading(reading)) {
    // The Edit being answered stays, so the User's next photo still fixes that Food Entry.
    if (!photo.correcting) await clearPendingEdit(deps.db, photo.userId);
    return [{ text: IMPLAUSIBLE_NUTRITION }];
  }
  await clearPendingEdit(deps.db, photo.userId);
  await clearCorrectionChoice(deps.db, photo.userId);

  const name = nameOf(reading);
  if (name) {
    return logLabel(deps, { userId: photo.userId, reading, name, daysAgo: mention.daysAgo, now: photo.now, correcting: photo.correcting });
  }
  await startPendingLabel(deps.db, photo.userId, {
    reading,
    daysAgo: mention.daysAgo,
    receivedAt: photo.now,
    foodEntryId: photo.correcting?.id,
  });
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
  deps: { db: Db; model: ModelPort },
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

  const name = sanitizeName(text);
  if (nameWords(name).length === 0) return [{ text: LABEL_NAME_PROMPT, buttons: [[labelNameButton()]] }];
  const taken = await takePendingLabel(db, message.userId);
  if (!taken) return null;
  const correcting = await entryToFix(db, message.userId, taken.foodEntryId);
  if (correcting === "gone") return [{ text: FOOD_ENTRY_NOT_FOUND }];
  return logLabel(deps, { userId: message.userId, reading: taken.reading, name, daysAgo: taken.daysAgo, now: message.now, correcting });
}

/** The Food Entry a label sent as a correction fixes; undefined for a label that is a new Meal, "gone" if it was deleted since. */
async function entryToFix(db: Db, userId: number, id: string | undefined): Promise<StoredFoodEntry | undefined | "gone"> {
  if (id === undefined) return undefined;
  return (await findFoodEntry(db, userId, id)) ?? "gone";
}

function labelNameButton(): InlineButton {
  return { text: LABEL_SKIP_BUTTON_TEXT, data: LABEL_SKIP_BUTTON_DATA };
}

/**
 * A quantity first with a unit ("200g chicken") or several foods ("2 eggs and toast") is a
 * new Meal, not a product's name. "5 Hour Energy" and "7 Up" are names.
 */
function looksLikeMeal(text: string): boolean {
  // A question is no name either.
  if (text.endsWith("?")) return true;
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
  const correcting = await entryToFix(deps.db, request.userId, taken.foodEntryId);
  if (correcting === "gone") return [{ text: FOOD_ENTRY_NOT_FOUND }];
  // A label fixing a Food Entry keeps the Food Entry's own name.
  const entry = labelEntry(taken.reading, correcting?.name ?? UNNAMED_LABEL_FOOD);
  if (correcting) return fixFoodEntry(deps, request, correcting, { ...entry, labelPhotoAt: taken.receivedAt });
  return (await logFoodEntries(deps, {
    userId: request.userId,
    foodEntries: [{ ...entry, labelPhotoAt: taken.receivedAt }],
    daysAgo: taken.daysAgo,
    now: request.now,
  }))!;
}

/** Stores the label under `name` as an Official Source (shared once credible or confirmed, see shared-sources.ts) and logs a Food Entry backed by it. */
async function logLabel(
  deps: { db: Db; model: ModelPort },
  label: { userId: number; reading: LabelReading; name: string; daysAgo: number; now: Date; correcting?: StoredFoodEntry },
): Promise<Reply[]> {
  const { db } = deps;
  const { reading, name } = label;
  const facts = normalizeLabel(reading);
  const names = reading.brand && reading.product ? foodNames(reading.brand, reading.product) : { foodName: name, product: name };
  // Shared with every User only if its Calories are credible against the model's Estimate for this Food,
  // or a second User's label agrees (shared-sources.ts); until then it is this User's alone.
  const credible = await isCredibleLabel(deps.model, name, facts);
  const source = await contributeSource(db, {
    kind: "label_photo",
    ...names,
    serving: facts.serving,
    basis: facts.basis,
    servingSize: facts.servingSize,
    protein: facts.protein,
    carbohydrate: facts.carbohydrate,
    fat: facts.fat,
    calories: facts.calories,
    url: null,
    retrievedAt: label.now,
  }, { userId: label.userId, credible });
  // No source when the name has no words to match on, or the owner removed this label's facts; the label then applies to this Food Entry only.
  const entry: FoodEntry = source
    ? {
        ...labelEntry(reading, source.foodName),
        officialSource: { id: source.id, kind: "label_photo", url: null, retrievedAt: source.retrievedAt, ...onlyYou(source) },
      }
    : { ...labelEntry(reading, name), labelPhotoAt: label.now };
  if (label.correcting) return fixFoodEntry(deps, { userId: label.userId, now: label.now }, label.correcting, entry);
  return (await logFoodEntries(deps, { userId: label.userId, foodEntries: [entry], daysAgo: label.daysAgo, now: label.now }))!;
}

/**
 * Replaces a Food Entry with the label's facts, in the Food Entry's place in its Meal. A count of items
 * ("2 bars") stays a count: that many servings of the label. A label photo never makes a Nutrition Correction.
 */
async function fixFoodEntry(
  deps: { db: Db },
  request: { userId: number; now: Date },
  tapped: StoredFoodEntry,
  labelled: FoodEntry,
): Promise<Reply[]> {
  const reference = referenceOf(tapped.quantity);
  // Only per serving facts are scaled by a count; per 100 g facts have no serving to count.
  const count = reference.grams === null && labelled.servingSize !== undefined ? reference.servings : 1;
  // A weight eaten ("150 g") scales by the label's serving weight, or by 100 g for per 100 g facts, and stays the quantity.
  const weight =
    reference.grams === null
      ? null
      : labelled.servingSize
        ? reference.grams / labelled.servingSize.amount
        : labelled.servingSize === undefined
          ? reference.grams / 100
          : null;
  // A weight eaten that the label can't scale ("150 g" of a label with no serving weight) is never replaced by one serving.
  if (reference.grams !== null && weight === null) return [{ text: LABEL_CANT_SCALE }];
  const factor = weight ?? count;
  const fixed: FoodEntry =
    factor === 1
      ? labelled
      : {
          ...labelled,
          quantity: weight === null ? `${count} × ${labelled.quantity}` : tapped.quantity,
          assumption: weight === null ? labelled.assumption : null,
          protein: labelled.protein * factor,
          carbohydrate: labelled.carbohydrate * factor,
          fat: labelled.fat * factor,
          calories: labelled.calories * factor,
        };
  if (!isPlausible(fixed)) return [{ text: IMPLAUSIBLE_NUTRITION }];
  if (!(await replaceFoodEntry(deps.db, request.userId, tapped.id, fixed))) return [{ text: FOOD_ENTRY_NOT_FOUND }];
  const { timeZone } = await ensureUser(deps.db, request.userId);
  const [reply] = await withDayTotal(deps.db, request, tapped.day, labelFixed(foodEntryLine(fixed, timeZone), fixed.officialSource !== undefined));
  return [{ ...reply!, buttons: [[editButton({ id: tapped.id, name: fixed.name }), ...reportButtons(fixed.officialSource)]] }];
}

/**
 * Whether the label's Calories are credible against the model's own Estimate for the Food (the tolerance of
 * `isCredible`), compared per serving, or per 100 g when the label has no serving size and the Estimate a weight.
 * A failed or unusable Estimate is not credible: the label then waits for a second User.
 */
async function isCredibleLabel(model: ModelPort, name: string, facts: LabelFacts): Promise<boolean> {
  let reading;
  try {
    reading = await model.splitMeal({ text: name });
  } catch (error) {
    // At the limit too: the label was already read (and a named one taken from its wait), so it is kept for this User, unshared.
    if (!(error instanceof ModelLimitReached)) console.error(`Estimating ${name} to check its label failed`, error);
    return false;
  }
  const estimate = reading.kind === "meal" ? reading.foodEntries[0] : undefined;
  if (!estimate) return false;
  const total = estimate.calories ?? caloriesFromMacros(estimate);
  const servings = typeof estimate.servings === "number" && Number.isFinite(estimate.servings) && estimate.servings > 0 ? estimate.servings : 1;
  const calories = facts.calories ?? caloriesFromMacros(facts);
  if (facts.basis === "serving") return isCredible(calories, total / servings);
  const grams = estimate.grams;
  return typeof grams === "number" && Number.isFinite(grams) && grams > 0 && isCredible(calories, (total / grams) * 100);
}

/** A label's Nutrition Facts as they are stored: per serving whenever the serving's weight is known. */
type LabelFacts = Macros & Pick<OfficialSource, "serving" | "basis" | "servingSize" | "calories">;

/**
 * Per 100 g facts with a serving size become per-serving facts (1 serving = size x per 100 g / 100),
 * so a count of items scales them. Without a serving size they stay per 100 g, which only a weight can scale.
 */
function normalizeLabel(reading: LabelReading): LabelFacts {
  const amount = reading.servingSize !== null && Number.isFinite(reading.servingSize) && reading.servingSize > 0 ? reading.servingSize : null;
  const servingSize = amount === null ? null : { amount, unit: reading.servingUnit };
  if (reading.basis === "per_100" && amount === null) {
    return { ...reading, basis: "per_100", servingSize: null };
  }
  if (reading.basis === "per_100") {
    const share = amount! / 100;
    return {
      serving: `1 serving (${amount} ${reading.servingUnit})`,
      basis: "serving",
      servingSize,
      protein: reading.protein * share,
      carbohydrate: reading.carbohydrate * share,
      fat: reading.fat * share,
      calories: reading.calories === null ? null : reading.calories * share,
    };
  }
  return { ...reading, basis: "serving", servingSize };
}

/** The label's Nutrition Facts, for the amount they are stated for, as a Food Entry. */
function labelEntry(reading: LabelReading, name: string): FoodEntry {
  const facts = normalizeLabel(reading);
  return {
    name,
    quantity: facts.serving,
    protein: facts.protein,
    carbohydrate: facts.carbohydrate,
    fat: facts.fat,
    calories: facts.calories ?? caloriesFromMacros(facts),
    ...(facts.basis === "serving"
      ? { servingSize: facts.servingSize }
      : { assumption: "🏷️ no serving size on the label, so I logged 100 g. Tap Edit to change the amount" }),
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

/** How far a label's Calories may be from 4/4/9, as a share of the 4/4/9 figure; real labels round and use their own conversion factors. */
const ATWATER_TOLERANCE = 0.2;
/** Calories of slack on top of the tolerance, so a label of a few Calories isn't refused for rounding. */
const ATWATER_SLACK = 10;

/**
 * Within the plausibility caps, and with Calories that add up: within about 20% of 4·protein + 4·carbohydrate + 9·fat,
 * moved by what the label explains. Fibre and sugar alcohols count for fewer Calories than the carbohydrate they sit in
 * (so Calories may be lower by up to 4 each per gram), and alcohol adds 7 per gram that no Macro carries.
 * A label that doesn't state them gets the plain tolerance.
 */
function isPlausibleReading(reading: LabelReading): boolean {
  if (!isPlausible(labelEntry(reading, ""))) return false;
  if (reading.calories === null) return true;
  // What explains the difference is itself checked: it can't be negative, absurd or a way round the caps.
  const explainers = [reading.fibre, reading.sugarAlcohol, reading.alcohol].map((g) => g ?? 0);
  if (!explainers.every((g) => Number.isFinite(g) && g >= 0 && g <= MAX_MACRO_GRAMS)) return false;
  const base = caloriesFromMacros(reading);
  const lowest = base - 4 * ((reading.fibre ?? 0) + (reading.sugarAlcohol ?? 0));
  const highest = base + 7 * (reading.alcohol ?? 0);
  const slack = ATWATER_TOLERANCE * base + ATWATER_SLACK;
  return reading.calories >= Math.max(0, lowest) - slack && reading.calories <= highest + slack;
}
