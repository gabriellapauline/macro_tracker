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
      kind: z
        .enum(["generic", "branded", "restaurant"])
        .describe("branded: a packaged product of a named brand; restaurant: a named chain's menu item; generic: anything else"),
      servings: z
        .number()
        .describe("How many items as sold were eaten (burgers, cans, bars, packs), e.g. 2 or 0.5; 1 for generic Foods"),
      grams: z
        .number()
        .nullable()
        .describe("For a generic single-ingredient Food: the total weight in grams of the quantity eaten (e.g. 182 for one medium apple, 100 for two eggs). Null for composite dishes, branded and restaurant Foods, or if unsure."),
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
For a branded product or a chain restaurant's menu item, name it in full with the brand first and the exact variant (e.g. "McDonald's Big Mac", "Coca-Cola Zero Sugar"), and count servings in items as sold.
For a generic single-ingredient Food (an apple, two eggs, a chicken breast), also give the total weight in grams of the quantity eaten. Leave grams null for composite dishes (chicken rice, laksa), and for branded and restaurant items.
The message may be a photo of the food, with or without a caption. For a photo, use both the photo and the caption (where they disagree, trust the caption), and for each entry state in a few words the main assumption behind your estimate, starting with "assumed", e.g. "assumed 1 standard hawker plate". For text without a photo, set assumption to null.
If the message describes or shows no food or drink at all, return an empty list.`;
