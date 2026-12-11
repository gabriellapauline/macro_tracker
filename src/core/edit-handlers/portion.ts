import { setEntry, tappedEntry, type Handler } from "../edit-changes.ts";
import { updatePortion } from "../edit-store.ts";
import type { Nutrition } from "../nutrition.ts";
import { portionUpdated } from "../replies.ts";

/** Longest quantity accepted from the model, so a runaway answer can't flood the reply. */
const MAX_QUANTITY_LENGTH = 60;

/**
 * Plausible range for a Portion Correction's scale. Outside it the reading is
 * almost certainly wrong (e.g. the model returning 300 for "300g" after
 * "1 plate"), and a wrong Day total is worse than asking again.
 */
const MIN_SCALE = 0.01;
const MAX_SCALE = 50;

/** The Food Entry at its new portion, or null if the portion makes no sense. */
export function rescale(entry: Nutrition, portion: { quantity: string; scale: number }): (Nutrition & { quantity: string }) | null {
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

/** ⚖️ A Portion Correction: the tapped Food Entry's quantity, with its Macros and Calories scaled. */
export const portionHandler: Handler<{ kind: "portion"; quantity: string; scale: number }> = {
  label: (change) => `⚖️ portion (${change.quantity})`,
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    const corrected = rescale(entry, change);
    if (!corrected) return { refused: `I couldn't work out a new portion from that, so I left ${entry.name} as it was` };
    setEntry(ctx, { ...entry, ...corrected });
    return {
      bullet: portionUpdated({ name: entry.name, ...corrected }),
      days: [entry.day],
      write: async (tx) => (await updatePortion(tx, ctx.userId, entry.id, corrected)) && { edit: [entry] },
    };
  },
};
