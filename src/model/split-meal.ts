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
    }),
  ),
});

export const SPLIT_MEAL_SYSTEM = `You estimate the nutrition of food a person in Singapore says they ate.
Split the message into one entry per distinct food or drink. When no quantity is given, assume one typical Singapore serving (e.g. a standard hawker plate).
Give your best estimate of protein, carbohydrate and fat in grams, and calories in kcal, for the quantity eaten.
If the message describes no food or drink at all, return an empty list.`;
