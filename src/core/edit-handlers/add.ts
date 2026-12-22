import type { Handler } from "../edit-changes.ts";
import { addFoodEntries, type StoredFoodEntry } from "../edit-store.ts";
import { isPlausible } from "../log-food-entries.ts";
import { MAX_FOOD_ENTRIES } from "../log-meal.ts";
import { provenanceOf } from "../meal-store.ts";
import type { FoodEntryEstimate } from "../model-port.ts";
import { tellOnce } from "../nutrition-corrections.ts";
import { resolveFoodEntries } from "../official-sources.ts";
import { foodEntryAdded, shorten } from "../replies.ts";
import { ensureUser } from "../users.ts";

/**
 * ➕ Adds the Foods the User forgot to the tapped Meal, on its Day. They are
 * looked up exactly as a new Meal's Foods are (resolveFoodEntries), so they cite an
 * Official Source when there is one and share the per-Meal search cap (several adds
 * in one Edit are merged into one first, see mergeAdds).
 *
 * Until written, an added Food Entry sits at the end of the working Meal under a
 * provisional id, listed in `ctx.added` (a named move prefers it to a same-named logged
 * one) and mapped to its saved id in `ctx.created` when written.
 */
export const addHandler: Handler<{ kind: "add"; foodEntries: FoodEntryEstimate[] }> = {
  label: (change) => `➕ add ${shorten(change.foodEntries.map((e) => e.name).join(", "), 30)}`,
  async plan(change, ctx) {
    const { foodEntries: estimates } = change;
    // Each lookup has its own search cap, so a second add would double it: mergeAdds makes one.
    if (ctx.added.size > 0) return { refused: "list every food to add together, in one go" };
    if (estimates.length === 0) return { refused: "I couldn't tell which food to add" };
    if (ctx.meal.length + estimates.length > MAX_FOOD_ENTRIES) return { refused: "that would make the meal too big" };
    // Like a text Meal, whose assumptions are not asked for.
    const foodEntries = await resolveFoodEntries(
      { db: ctx.db, model: ctx.model, governmentDatabase: ctx.governmentDatabase, packagedFoods: ctx.packagedFoods, userId: ctx.userId },
      estimates.map((e) => ({ ...e, assumption: null })),
    );
    if (!foodEntries.every(isPlausible) || foodEntries.some((e) => e.name.trim() === "")) return { refused: "I couldn't work out the nutrition for that" };

    const { timeZone } = await ensureUser(ctx.db, ctx.userId);
    const stored: StoredFoodEntry[] = foodEntries.map((entry, i) => ({
      ...entry,
      id: `new:add:${i}:${entry.name}`,
      mealId: ctx.mealId,
      day: ctx.day,
      provenance: provenanceOf(entry),
      sourceKind: entry.officialSource?.kind ?? null,
      preparation: null,
      note: null,
    }));
    for (const entry of stored) ctx.added.add(entry.id);
    ctx.meal = [...ctx.meal, ...stored];
    return {
      bullet: foodEntries.map((entry) => foodEntryAdded(entry, timeZone)).join("\n"),
      days: [ctx.day],
      write: async (tx) => {
        const ids = await addFoodEntries(tx, ctx.userId, ctx.mealId, foodEntries);
        if (!ids) return false;
        stored.forEach((entry, i) => ctx.created.set(entry.id, ids[i]!));
        await tellOnce(tx, ctx.userId, foodEntries.flatMap((e) => (e.supersededCorrectionId ? [e.supersededCorrectionId] : [])));
        return { edit: foodEntries.map((entry, i) => ({ id: ids[i]!, name: entry.name })) };
      },
    };
  },
};
