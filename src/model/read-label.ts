import { z } from "zod";
import type { LabelReading } from "../core/model-port.ts";

/** Prompt and output shape for reading a label photo, shared by every model provider. */

export const LabelAnswer = z.object({
  isNutritionLabel: z
    .boolean()
    .describe("True only if the photo clearly shows a packaging nutrition facts panel with readable numbers; false for photos of food, menus or anything else"),
  brand: z.string().nullable().describe("The brand printed on the packaging, or null if not visible"),
  product: z.string().nullable().describe("The product's name without the brand, or null if not visible"),
  serving: z.string().describe("The serving the numbers are for, e.g. '1 bar (60 g)' or '100 g'; empty if not a label"),
  protein: z.number().describe("Grams of protein per serving; 0 if not a label"),
  carbohydrate: z.number().describe("Grams of carbohydrate per serving; 0 if not a label"),
  fat: z.number().describe("Grams of fat per serving; 0 if not a label"),
  calories: z.number().nullable().describe("Calories (kcal) per serving, or null if the label gives none"),
});

export const READ_LABEL_SYSTEM = `You read photos of packaging nutrition labels.
If the photo shows a nutrition facts panel, read its protein, carbohydrate, fat and calories per serving, copying the label's numbers exactly. Use the per-serving column; if the label only has a per 100 g (or per 100 ml) column, use that and say so in serving, e.g. "100 g".
Read the brand and product name from the packaging only if they are visible in the photo or given in the caption; never guess them, and use null when unsure.
If the photo doesn't show a readable nutrition label (for example it shows food on a plate, or no numbers), set isNutritionLabel to false.`;

export function labelPrompt(caption: string): string {
  return caption ? `Caption: ${caption}` : "No caption.";
}

/** Null unless the answer is a label with something to read. */
export function toLabelReading(answer: z.infer<typeof LabelAnswer>): LabelReading | null {
  if (!answer.isNutritionLabel) return null;
  return {
    brand: answer.brand?.trim() || null,
    product: answer.product?.trim() || null,
    serving: answer.serving.trim() || "1 serving",
    protein: answer.protein,
    carbohydrate: answer.carbohydrate,
    fat: answer.fat,
    calories: answer.calories,
  };
}
