import { tappedEntry, setEntry, type Handler } from "../edit-changes.ts";
import { addFoodEntries, replaceFoodEntry } from "../edit-store.ts";
import type { FoodEntry } from "../meal-store.ts";
import { provenanceOf } from "../meal-store.ts";
import type { FoodEntryEstimate } from "../model-port.ts";
import { resolveFoodEntries } from "../official-sources.ts";
import { foodCorrected, shorten } from "../replies.ts";
import { ensureUser } from "../users.ts";

/** Most Foods one Food Entry can become; a Meal's Edit buttons must fit one Telegram reply. */
const MAX_FOODS = 10;
/** A Meal can't have more Food Entries than a new Meal may (see log-meal.ts). */
const MAX_MEAL_FOOD_ENTRIES = 50;

/**
 * 🔄 A Food Correction: the tapped Food Entry is a different Food ("it was tofu, not paneer").
 * Its name and nutrition are replaced, found as a new Meal's Foods are (Nutrition Corrections, label
 * photos, brand searches, government databases), so it cites an Official Source when there is one
 * and is an Estimate otherwise. It keeps its quantity: a new one is a Portion Correction in the same
 * Edit, applied after this. Several Foods replace it with several Food Entries in the same Meal.
 * One-off: nothing is stored for later Meals.
 */
export const foodHandler: Handler<{ kind: "food"; foods: FoodEntryEstimate[] }> = {
  label: (change, ctx) => `🔄 ${tappedEntry(ctx).name} → ${shorten(change.foods.map((f) => f.name).join(" + "), 30)}`,
  async plan(change, ctx) {
    const entry = tappedEntry(ctx);
    const { foods } = change;
    if (foods.length > MAX_FOODS || ctx.meal.length - 1 + foods.length > MAX_MEAL_FOOD_ENTRIES) {
      return { refused: "that is too many foods for one meal" };
    }
    // One Food stays the quantity logged (the model estimated it for that quantity); several each have their own.
    // Assumptions are only asked for on photos: this is text.
    const estimates = foods.map((food) => ({ ...food, assumption: null, ...(foods.length === 1 ? { quantity: entry.quantity } : {}) }));
    const resolved = await resolveFoodEntries(
      { db: ctx.db, model: ctx.model, governmentDatabase: ctx.governmentDatabase, packagedFoods: ctx.packagedFoods, userId: ctx.userId },
      estimates,
    );
    const [first, ...rest] = resolved;
    if (!first || !resolved.every(isPlausible) || resolved.some((e) => e.name.trim() === "")) {
      return { refused: `I couldn't work out the nutrition of ${foods.map((f) => f.name).join(" + ")}, so I left ${entry.name} as it was` };
    }
    // Every optional part is set, so what the old Food Entry cited doesn't linger.
    setEntry(ctx, {
      ...entry,
      ...first,
      officialSource: first.officialSource,
      labelPhotoAt: first.labelPhotoAt,
      nutritionCorrection: first.nutritionCorrection,
      sourceKind: first.officialSource?.kind ?? null,
      // It described the old Food (the write clears it); the Note stays.
      preparation: null,
      provenance: provenanceOf(first),
    });
    // The other Foods join the Meal right after it, under provisional ids until they are written, so later changes can name them.
    const extras = rest.map((food, i) => ({ ...food, id: `new:${i}:${food.name}`, mealId: entry.mealId, day: entry.day, provenance: provenanceOf(food), sourceKind: food.officialSource?.kind ?? null, preparation: null, note: null }));
    const at = ctx.meal.findIndex((e) => e.id === entry.id);
    ctx.meal = [...ctx.meal.slice(0, at + 1), ...extras, ...ctx.meal.slice(at + 1)];
    const { timeZone } = await ensureUser(ctx.db, ctx.userId);
    return {
      bullet: foodCorrected(entry.name, resolved, timeZone),
      days: [entry.day],
      write: async (tx) => {
        if (!(await replaceFoodEntry(tx, ctx.userId, entry.id, first))) return false;
        const ids = await addFoodEntries(tx, ctx.userId, entry.mealId, rest, entry.id);
        if (!ids) return false;
        extras.forEach((extra, i) => ctx.created.set(extra.id, ids[i]!));
        return { edit: [{ id: entry.id, name: first.name }, ...rest.map((e, i) => ({ id: ids[i]!, name: e.name }))] };
      },
    };
  },
};

/** Real, non-negative numbers (as for a new Meal; see log-food-entries.ts). */
function isPlausible(entry: FoodEntry): boolean {
  return [entry.protein, entry.carbohydrate, entry.fat, entry.calories].every((v) => Number.isFinite(v) && v >= 0);
}
