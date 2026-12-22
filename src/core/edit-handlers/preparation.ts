import { setEntry, tappedEntry, type Handler } from "../edit-changes.ts";
import { addNote, updatePreparation, type StoredFoodEntry } from "../edit-store.ts";
import { MAX_CALORIES, MAX_MACRO_GRAMS } from "../nutrition-corrections.ts";
import type { Nutrition } from "../nutrition.ts";
import { formatNutrition } from "../replies.ts";

/** Longest correction wording or Note accepted, so a runaway answer can't flood a reply or a view. */
const MAX_TEXT_LENGTH = 200;
/** Longest total of an entry's assumption or Notes, however many corrections add to them. */
const MAX_TOTAL_LENGTH = 400;

/** Text on one line, so it can't break the views' tables. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Largest believable change to Calories from one Preparation Correction; a bigger one is a misread. */
const MAX_CALORIE_CHANGE = 1500;

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * The Food Entry's numbers with the change added, no figure below 0, or null when the change isn't
 * plausible: not finite, Calories beyond the cap or a macro beyond the cap of a Nutrition Correction,
 * or no change at all (what a missing or garbled answer looks like).
 */
function applyChange(change: Nutrition, before: Nutrition): Nutrition | null {
  const { protein, carbohydrate, fat, calories } = change;
  const macros = [protein, carbohydrate, fat];
  if (![...macros, calories].every(Number.isFinite)) return null;
  if (macros.some((v) => Math.abs(v) > MAX_MACRO_GRAMS) || Math.abs(calories) > MAX_CALORIE_CHANGE) return null;
  if ([...macros, calories].every((v) => v === 0)) return null;
  const add = (a: number, b: number, cap: number) => Math.min(cap, Math.max(0, round1(a + b)));
  return {
    protein: add(before.protein, protein, MAX_MACRO_GRAMS),
    carbohydrate: add(before.carbohydrate, carbohydrate, MAX_MACRO_GRAMS),
    fat: add(before.fat, fat, MAX_MACRO_GRAMS),
    calories: add(before.calories, calories, MAX_CALORIES),
  };
}

/** What a Food Entry's numbers were backed by, in a few words: "USDA chicken breast", "chicken rice". */
function sourceName(entry: StoredFoodEntry): string {
  if (entry.provenance === "nutrition_correction") return `your numbers for ${entry.name}`;
  if (entry.provenance === "label_photo" || entry.sourceKind === "label_photo") return `label photo ${entry.name}`;
  if (entry.provenance === "official" && entry.sourceKind === "usda") return `USDA ${entry.name}`;
  if (entry.provenance === "official" && entry.sourceKind === "unofficial") return `unofficial source for ${entry.name}`;
  if (entry.provenance === "official" && entry.sourceKind === "hpb") return `HPB ${entry.name}`;
  return entry.name;
}

/**
 * 🍳 A Preparation Correction: the model's signed change is added to the Food Entry's numbers (as the
 * Edit leaves them so far, so a Food Correction's looked-up numbers in the same Edit), clamped at 0.
 * The Food Entry becomes an Estimate, and its assumption names the source it was adjusted from and the correction.
 * Applies to this Food Entry only: nothing is saved for later Food Entries.
 */
export const preparationHandler: Handler<{ kind: "preparation"; wording: string } & Nutrition> = {
  label: (change) => `🍳 preparation (${oneLine(change.wording)})`,
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    const wording = oneLine(change.wording);
    const after = applyChange(change, entry);
    if (!after || !wording || wording.length > MAX_TEXT_LENGTH) {
      return { refused: `I couldn't work out a believable change for that, so I left ${entry.name} as it was` };
    }
    // A second correction adds to the first: its assumption already names the source.
    const preparation = `${entry.preparation ?? `🍳 ${sourceName(entry)}`} + ${wording}`;
    if (preparation.length > MAX_TOTAL_LENGTH) return { refused: `${entry.name} has been adjusted too many times to add more` };
    setEntry(ctx, { ...entry, ...after, provenance: "estimate", sourceKind: null, preparation });
    return {
      bullet: [
        `🍳 ${entry.name}, ${wording}`,
        `• ${formatNutrition(entry)} → ${formatNutrition(after)}`,
        `• 🙈 Only this entry: later ${entry.name} is unchanged`,
      ].join("\n"),
      days: [entry.day],
      write: async (tx) => (await updatePreparation(tx, ctx.userId, entry.id, after, preparation)) && { edit: [entry] },
    };
  },
};

/** 📝 A Note: stored on the Food Entry as it is said, with no change to its numbers. */
export const noteHandler: Handler<{ kind: "note"; text: string }> = {
  label: () => "📝 note",
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    const text = oneLine(change.text);
    if (!text || text.length > MAX_TEXT_LENGTH) return { refused: `that note is empty or too long, so I left ${entry.name} as it was` };
    if ((entry.note ? entry.note.length + 2 : 0) + text.length > MAX_TOTAL_LENGTH) return { refused: `${entry.name} has too many notes to add more` };
    setEntry(ctx, { ...entry, note: entry.note ? `${entry.note}; ${text}` : text });
    return {
      bullet: "📝 noted",
      days: [entry.day],
      write: async (tx) => (await addNote(tx, ctx.userId, entry.id, text)) && { edit: [entry] },
    };
  },
};
