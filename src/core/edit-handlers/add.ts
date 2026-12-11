import { type Handler, TOO_MANY_FOODS_REASON } from "../edit-changes.ts";
import { addFoodEntries, type StoredFoodEntry } from "../edit-store.ts";
import { DAY_TOTAL_RESERVE, isPlausible } from "../log-food-entries.ts";
import { MAX_FOOD_ENTRIES } from "../log-meal.ts";
import { provenanceOf } from "../meal-store.ts";
import type { FoodEntryEstimate } from "../model-port.ts";
import { foodEntryAdded, shorten, TELEGRAM_MAX_MESSAGE_LENGTH } from "../replies.ts";
import { tellOnce } from "../nutrition-corrections.ts";
import { ensureUser } from "../users.ts";

/**
 * ➕ Adds the Foods the User forgot to the tapped Meal, on its Day. They are
 * looked up exactly as a new Meal's Foods are (ctx.resolveFoods), so they cite an
 * Official Source when there is one and share the per-Meal search cap.
 *
 * Until written, an added Food Entry sits in the working Meal under a placeholder
 * id and is listed in `ctx.added`, so a later change of the same Edit can name it
 * (see entriesNamedInEdit: an added Food wins over a logged one of the same name).
 */
export const addHandler: Handler<{ kind: "add"; foodEntries: FoodEntryEstimate[] }> = {
  label: (change) => `➕ add ${shorten(change.foodEntries.map((e) => e.name).join(", "), 30)}`,
  async plan(change, ctx) {
    const { foodEntries: estimates } = change;
    // Each lookup has its own search cap, so a second add would double it: every Food belongs in one add.
    if (ctx.added.size > 0) return { refused: "list every food to add together, in one go" };
    if (estimates.length === 0) return { refused: "I couldn't tell which food to add" };
    if (ctx.meal.length + estimates.length > MAX_FOOD_ENTRIES) return { refused: "that would make the meal too big" };
    // Like a text Meal, whose assumptions are not asked for.
    const foodEntries = await ctx.resolveFoods(estimates.map((e) => ({ ...e, assumption: null })));
    if (!foodEntries.every(isPlausible)) return { refused: "I couldn't work out the nutrition for that" };

    const { timeZone } = await ensureUser(ctx.db, ctx.userId);
    const bullet = foodEntries.map((entry) => foodEntryAdded(entry, timeZone)).join("\n");
    // A reply Telegram would reject after the Edit is written leaves the User unconfirmed.
    if (bullet.length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE) return { refused: TOO_MANY_FOODS_REASON };
    const placeholders = foodEntries.map((_, i) => `added:${ctx.added.size + i}`);
    const stored: StoredFoodEntry[] = foodEntries.map((entry, i) => ({
      ...entry,
      id: placeholders[i]!,
      mealId: ctx.mealId,
      day: ctx.day,
      provenance: provenanceOf(entry),
      sourceKind: entry.officialSource?.kind ?? null,
      preparation: null,
      note: null,
    }));
    for (const id of placeholders) ctx.added.add(id);
    ctx.meal = [...ctx.meal, ...stored];
    return {
      bullet,
      days: [ctx.day],
      write: async (tx) => {
        const ids = await addFoodEntries(tx, ctx.userId, ctx.mealId, foodEntries);
        if (!ids) return false;
        // The working Meal's entries take their real ids, so later parts' writes use them.
        stored.forEach((entry, i) => (entry.id = ids[i]!));
        await tellOnce(tx, ctx.userId, foodEntries.flatMap((e) => (e.supersededCorrectionId ? [e.supersededCorrectionId] : [])));
        return { edit: foodEntries.map((entry, i) => ({ id: ids[i]!, name: entry.name })) };
      },
    };
  },
};
