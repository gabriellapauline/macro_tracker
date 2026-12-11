import { entriesNamed } from "../edit-replies.ts";
import { type EditContext, type Handler } from "../edit-changes.ts";
import { deleteFoodEntry, deleteMeal } from "../edit-store.ts";
import type { EditTarget } from "../model-port.ts";
import { foodEntryDeleted, mealDeleted, shorten } from "../replies.ts";

/** A delete that a whole-Meal delete in the same Edit already covers: it changes nothing and has no bullet. */
const alreadyDone = { bullet: "", days: [], write: async () => ({}) };

/** A Nutrition Correction in the same Edit is for a Food Entry that this delete would remove. */
function conflictingCorrection(ctx: EditContext, removed: { id: string; name: string }[]): string | null {
  const clash = removed.find((e) => ctx.corrected.has(e.id));
  return clash ? `this Edit also makes a Nutrition Correction for ${shorten(clash.name, 30)}, which it would delete` : null;
}

/** 🗑️ Delete: the tapped Food Entry, a named one of its Meal, or the whole Meal. */
export const deleteHandler: Handler<{ kind: "delete" } & EditTarget> = {
  label(change, ctx) {
    if (change.target === "meal") return "🗑️ delete the whole meal";
    return `🗑️ remove ${change.target === "named" ? shorten(change.name, 30) : ctx.meal.find((e) => e.id === ctx.tappedId)?.name ?? "it"}`;
  },
  async plan(change, ctx) {
    const entry = ctx.meal.find((e) => e.id === ctx.tappedId);
    // An earlier part of this Edit deleted the whole Meal, or this part deleted the Meal after the others emptied it: nothing is left to do.
    if (ctx.mealDeleted || (change.target === "meal" && ctx.meal.length === 0)) return alreadyDone;
    // An earlier part of this Edit already deleted what this one needs.
    if (change.target === "foodEntry" && !entry) {
      return { refused: "it was already removed by another part of this Edit" };
    }
    if (change.target === "meal") {
      const conflict = conflictingCorrection(ctx, ctx.meal);
      if (conflict) return { refused: conflict };
      const ids = ctx.meal.map((e) => e.id);
      const names = ctx.meal.map((e) => e.name);
      ctx.meal = [];
      ctx.mealDeleted = true;
      return {
        bullet: mealDeleted(names),
        days: [ctx.day],
        write: async (tx) => (await deleteMeal(tx, ctx.userId, ctx.mealId)) && { gone: ids.map((id) => ctx.created.get(id) ?? id) },
      };
    }
    let target = entry!;
    if (change.target === "named") {
      const matches = entriesNamed(ctx.meal, change.name);
      if (matches.length === 0) return { refused: `I couldn't find "${shorten(change.name, 30)}" in that meal` };
      if (matches.length > 1) return { refused: `More than one food in that meal matches "${shorten(change.name, 30)}"` };
      target = matches[0]!;
    }
    const conflict = conflictingCorrection(ctx, [target]);
    if (conflict) return { refused: conflict };
    ctx.meal = ctx.meal.filter((e) => e.id !== target.id);
    return {
      bullet: foodEntryDeleted(target),
      days: [ctx.day],
      write: async (tx) => {
        const id = ctx.created.get(target.id) ?? target.id;
        return (await deleteFoodEntry(tx, ctx.userId, id)) && { gone: [id] };
      },
    };
  },
};
