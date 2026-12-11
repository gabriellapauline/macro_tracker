import { entriesNamed } from "../edit-replies.ts";
import { type Handler } from "../edit-changes.ts";
import { deleteFoodEntry, deleteMeal } from "../edit-store.ts";
import type { EditTarget } from "../model-port.ts";
import { foodEntryDeleted, mealDeleted, shorten } from "../replies.ts";

/** 🗑️ Delete: the tapped Food Entry, a named one of its Meal, or the whole Meal. */
export const deleteHandler: Handler<{ kind: "delete" } & EditTarget> = {
  label(change, ctx) {
    if (change.target === "meal") return "🗑️ delete the whole meal";
    return `🗑️ remove ${change.target === "named" ? shorten(change.name, 30) : ctx.meal.find((e) => e.id === ctx.tappedId)?.name ?? "it"}`;
  },
  async plan(change, ctx) {
    const entry = ctx.meal.find((e) => e.id === ctx.tappedId);
    // An earlier part of this Edit already deleted what this one needs.
    if ((change.target === "foodEntry" && !entry) || (change.target === "meal" && ctx.meal.length === 0)) {
      return { refused: "it was already removed by another part of this Edit" };
    }
    if (change.target === "meal") {
      const ids = ctx.meal.map((e) => e.id);
      const names = ctx.meal.map((e) => e.name);
      ctx.meal = [];
      return {
        bullet: mealDeleted(names),
        days: [ctx.day],
        write: async (tx) => (await deleteMeal(tx, ctx.userId, ctx.mealId)) && { gone: ids },
      };
    }
    let target = entry!;
    if (change.target === "named") {
      const matches = entriesNamed(ctx.meal, change.name);
      if (matches.length === 0) return { refused: `I couldn't find "${shorten(change.name, 30)}" in that meal` };
      if (matches.length > 1) return { refused: `More than one food in that meal matches "${shorten(change.name, 30)}"` };
      target = matches[0]!;
    }
    ctx.meal = ctx.meal.filter((e) => e.id !== target.id);
    return {
      bullet: foodEntryDeleted(target),
      days: [ctx.day],
      write: async (tx) => (await deleteFoodEntry(tx, ctx.userId, target.id)) && { gone: [target.id] },
    };
  },
};
