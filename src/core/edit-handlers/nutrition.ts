import type { Queryable } from "../../db/db.ts";
import { setEntry, tappedEntry, type Handler } from "../edit-changes.ts";
import { updateNutrition, type StoredFoodEntry } from "../edit-store.ts";
import { correctionKey, mergeFacts, saveNutritionCorrection } from "../nutrition-corrections.ts";
import type { NutritionFix } from "../model-port.ts";
import type { Nutrition } from "../nutrition.ts";
import { nutritionCorrected } from "../replies.ts";

/**
 * 🧪 A Nutrition Correction: fixes the Food Entry and stores the fix for that User's
 * future Food Entries of the Food (see nutrition-corrections.ts), in the Edit's transaction.
 */
export const nutritionHandler: Handler<{ kind: "nutrition"; facts: NutritionFix }> = {
  label: () => "🧪 nutrition",
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    const corrected = mergeFacts(entry, change.facts);
    if (!corrected) return { refused: `I couldn't work out the nutrition from that, so I left ${entry.name} as it was` };
    ctx.corrected.add(entry.id);
    setEntry(ctx, { ...entry, ...corrected, provenance: "nutrition_correction", sourceKind: null, preparation: null });
    return {
      bullet: nutritionCorrected({ name: entry.name, quantity: entry.quantity, ...corrected }, correctionKey(entry.name) !== ""),
      days: [entry.day],
      write: async (tx) => (await writeNutrition(tx, ctx, entry, corrected)) && { edit: [entry] },
    };
  },
};

async function writeNutrition(tx: Queryable, ctx: { userId: number; now: Date }, entry: StoredFoodEntry, corrected: Nutrition) {
  if (!(await updateNutrition(tx, ctx.userId, entry.id, corrected))) return false;
  await saveNutritionCorrection(tx, ctx.userId, { name: entry.name, quantity: entry.quantity, ...corrected }, ctx.now);
  return true;
}
