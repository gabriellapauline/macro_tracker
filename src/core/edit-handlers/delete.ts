import { entriesNamed } from "../edit-replies.ts";
import { tappedEntry, type Handler } from "../edit-changes.ts";
import { deleteFoodEntry, deleteMeal } from "../edit-store.ts";
import type { EditTarget } from "../model-port.ts";
import { foodEntryDeleted, mealDeleted, shorten } from "../replies.ts";

/** 🗑️ Delete: the tapped Food Entry, a named one of its Meal, or the whole Meal. */
export const deleteHandler: Handler<{ kind: "delete" } & EditTarget> = {
  label(change, ctx) {
    if (change.target === "meal") return "🗑️ delete the whole meal";
    return `🗑️ remove ${change.target === "named" ? change.name : tappedEntry(ctx).name}`;
  },
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    if (change.target === "meal") {
      const ids = ctx.meal.map((e) => e.id);
      return {
        bullet: mealDeleted(ctx.meal.map((e) => e.name)),
        days: [entry.day],
        write: async (tx) => (await deleteMeal(tx, ctx.userId, entry.mealId)) && { gone: ids },
      };
    }
    let target = entry;
    if (change.target === "named") {
      const matches = entriesNamed(ctx.meal, change.name);
      if (matches.length === 0) return { refused: `I couldn't find "${shorten(change.name, 30)}" in that meal` };
      if (matches.length > 1) return { refused: `More than one food in that meal matches "${shorten(change.name, 30)}"` };
      target = matches[0]!;
    }
    return {
      bullet: foodEntryDeleted(target),
      days: [entry.day],
      write: async (tx) => (await deleteFoodEntry(tx, ctx.userId, target.id)) && { gone: [target.id] },
    };
  },
};
