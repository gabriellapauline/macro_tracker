/** Grams of each Macro. */
export type Macros = { protein: number; carbohydrate: number; fat: number };

/** No single Food Entry has more of a Macro than this many grams; a model or file saying otherwise is wrong or hostile. */
export const MAX_MACRO_GRAMS = 1000;
/** No single Food Entry has more Calories than this. */
export const MAX_CALORIES = 10_000;

/** Whether the numbers are real, non-negative and within the caps. Null Calories are worked out from the Macros, so they pass. */
export function withinCaps(n: { protein: number; carbohydrate: number; fat: number; calories?: number | null }): boolean {
  const macros = [n.protein, n.carbohydrate, n.fat];
  const calories = n.calories ?? 0;
  return (
    macros.every((v) => Number.isFinite(v) && v >= 0 && v <= MAX_MACRO_GRAMS) &&
    Number.isFinite(calories) &&
    calories >= 0 &&
    calories <= MAX_CALORIES
  );
}

/** Macros plus Calories. */
export type Nutrition = Macros & { calories: number };

/** Calories implied by the Macros: 4 per gram of protein and carbohydrate, 9 per gram of fat. */
export function caloriesFromMacros(m: Macros): number {
  return 4 * m.protein + 4 * m.carbohydrate + 9 * m.fat;
}
