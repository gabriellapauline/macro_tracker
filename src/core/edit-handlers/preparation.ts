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

/** The re-estimate if it is plausible: every figure finite, not negative and within the caps of a Nutrition Correction. */
function plausible(estimate: Nutrition, before: Nutrition): Nutrition | null {
  const { protein, carbohydrate, fat, calories } = estimate;
  const macros = [protein, carbohydrate, fat];
  if (![...macros, calories].every((v) => Number.isFinite(v) && v >= 0)) return null;
  if (macros.some((v) => v > MAX_MACRO_GRAMS) || calories > MAX_CALORIES) return null;
  // All zeros is what a missing or garbled answer looks like; it can't re-estimate food that had Calories.
  if (before.calories > 0 && [...macros, calories].every((v) => v === 0)) return null;
  return { protein, carbohydrate, fat, calories };
}

/** What a Food Entry's numbers were backed by, in a few words: "USDA chicken breast", "chicken rice". */
function sourceName(entry: StoredFoodEntry): string {
  if (entry.provenance === "nutrition_correction") return `your numbers for ${entry.name}`;
  if (entry.provenance === "label_photo" || entry.sourceKind === "label_photo") return `label photo ${entry.name}`;
  if (entry.provenance === "official" && entry.sourceKind === "usda") return `USDA ${entry.name}`;
  if (entry.provenance === "official" && entry.sourceKind === "hpb") return `HPB ${entry.name}`;
  return entry.name;
}

/**
 * 🍳 A Preparation Correction: the Food Entry becomes an Estimate with the model's
 * re-estimate, and its assumption names the source it was adjusted from and the correction.
 * Applies to this Food Entry only: nothing is saved for later Food Entries.
 */
export const preparationHandler: Handler<{ kind: "preparation"; wording: string } & Nutrition> = {
  label: (change) => `🍳 preparation (${oneLine(change.wording)})`,
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    const wording = oneLine(change.wording);
    const after = plausible(change, entry);
    if (!after || !wording || wording.length > MAX_TEXT_LENGTH) {
      return { refused: `I couldn't work out sensible numbers for that, so I left ${entry.name} as it was` };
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
