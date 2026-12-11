import type { EditChange, FoodEntryEstimate, LabelReading, MealReading, ModelPort, OfficialFacts } from "./model-port.ts";
import { safeUrl, sanitizeName, sanitizeNote } from "./sanitize.ts";

/**
 * Everything a model returns is untrusted: it may have read a web page, a photo or a file with instructions in it.
 * This wraps a ModelPort so that every piece of text it returns is sanitized before the bot uses it, and an
 * Official Source's URL is kept only if it is a plain https link. Numbers are checked where they are used.
 */
export function untrustedModel(model: ModelPort): ModelPort {
  return {
    splitMeal: async (input) => cleanMeal(await model.splitMeal(input)),
    readEdit: async (input) => {
      const reading = await model.readEdit(input);
      if (reading.kind !== "changes") return reading;
      const changes = reading.changes.map(cleanChange);
      // A Note or Preparation wording that was only control characters says nothing: the whole reading is unclear.
      const empty = changes.some((c) => (c.kind === "note" && c.text === "") || (c.kind === "preparation" && c.wording === ""));
      return empty ? { kind: "unclear" } : { kind: "changes", changes };
    },
    findOfficialFacts: async (input) => cleanFacts(await model.findOfficialFacts(input)),
    readLabel: async (input) => cleanLabel(await model.readLabel(input)),
  };
}

function cleanEstimate(e: FoodEntryEstimate): FoodEntryEstimate {
  return {
    ...e,
    name: sanitizeName(e.name),
    quantity: sanitizeName(e.quantity),
    ...(e.assumption == null ? {} : { assumption: sanitizeNote(e.assumption) || null }),
  };
}

function cleanMeal(reading: MealReading): MealReading {
  return reading.kind === "other" ? reading : { ...reading, foodEntries: reading.foodEntries.map(cleanEstimate) };
}

function cleanChange(change: EditChange): EditChange {
  switch (change.kind) {
    case "portion":
      return { ...change, quantity: sanitizeName(change.quantity) };
    case "ambiguous":
      return { ...change, portion: { ...change.portion, quantity: sanitizeName(change.portion.quantity) } };
    case "food":
      return { ...change, foods: change.foods.map(cleanEstimate) };
    case "add":
      return { ...change, foodEntries: change.foodEntries.map(cleanEstimate) };
    case "preparation":
      return { ...change, wording: sanitizeNote(change.wording) };
    case "note":
      return { ...change, text: sanitizeNote(change.text) };
    case "delete":
    case "move":
      return change.target === "named" ? { ...change, name: sanitizeName(change.name) } : change;
    default:
      return change;
  }
}

function cleanLabel(reading: LabelReading | null): LabelReading | null {
  if (!reading) return null;
  return {
    ...reading,
    brand: reading.brand === null ? null : sanitizeName(reading.brand) || null,
    product: reading.product === null ? null : sanitizeName(reading.product) || null,
    serving: sanitizeName(reading.serving) || "1 serving",
  };
}

/** Null when the source's URL isn't https: a source we can't link is no Official Source. */
function cleanFacts(facts: OfficialFacts | null): OfficialFacts | null {
  if (!facts) return null;
  const url = safeUrl(facts.url);
  if (!url) return null;
  return { ...facts, url, brand: sanitizeName(facts.brand), product: sanitizeName(facts.product), serving: sanitizeName(facts.serving) };
}
