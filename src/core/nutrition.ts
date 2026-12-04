/** Grams of each Macro. */
export type Macros = { protein: number; carbohydrate: number; fat: number };

/** Macros plus Calories. */
export type Nutrition = Macros & { calories: number };

/** Calories implied by the Macros: 4 per gram of protein and carbohydrate, 9 per gram of fat. */
export function caloriesFromMacros(m: Macros): number {
  return 4 * m.protein + 4 * m.carbohydrate + 9 * m.fat;
}
