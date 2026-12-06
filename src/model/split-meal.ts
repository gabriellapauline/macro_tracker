import { z } from "zod";

/** Prompt and output shape for splitting a Meal, shared by every model provider. */

export const MealEstimate = z.object({
  foodEntries: z.array(
    z.object({
      name: z.string().describe("Food name, title case, e.g. 'Chicken rice'"),
      quantity: z.string().describe("Quantity as eaten, e.g. '1 plate', '330 ml', '2 large'"),
      protein: z.number().describe("Grams of protein"),
      carbohydrate: z.number().describe("Grams of carbohydrate"),
      fat: z.number().describe("Grams of fat"),
      calories: z.number().nullable().describe("Calories in kcal, or null if unsure"),
      assumption: z
        .string()
        .nullable()
        .describe("For a photo: the main assumption behind this estimate, e.g. 'assumed 1 standard hawker plate'. Null for text."),
    }),
  ),
});

export const SPLIT_MEAL_SYSTEM = `You estimate the nutrition of food a person in Singapore says they ate.
Split the message into one entry per distinct food or drink. When no quantity is given, assume one typical Singapore serving (e.g. a standard hawker plate).
Give your best estimate of protein, carbohydrate and fat in grams, and calories in kcal, for the quantity eaten.
The message may be a photo of the food, with or without a caption. For a photo, use both the photo and the caption (where they disagree, trust the caption), and for each entry state in a few words the main assumption behind your estimate, starting with "assumed", e.g. "assumed 1 standard hawker plate". For text without a photo, set assumption to null.
If the message describes or shows no food or drink at all, return an empty list.`;
