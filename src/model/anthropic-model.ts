import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { FoodEntryEstimate, ModelPort } from "../core/model-port.ts";

const MODEL = "claude-haiku-5-5";

const MealEstimate = z.object({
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

const SPLIT_MEAL_SYSTEM = `You estimate the nutrition of food a person in Singapore says they ate.
Split the message into one entry per distinct food or drink. When no quantity is given, assume one typical Singapore serving (e.g. a standard hawker plate).
Give your best estimate of protein, carbohydrate and fat in grams, and calories in kcal, for the quantity eaten.
If the message describes no food or drink at all, return an empty list.`;

export function createAnthropicModel(client = new Anthropic()): ModelPort {
  return {
    async splitMeal({ text }): Promise<FoodEntryEstimate[]> {
      const response = await client.messages.parse({
        model: MODEL,
        max_tokens: 4096,
        system: SPLIT_MEAL_SYSTEM,
        messages: [{ role: "user", content: text }],
        output_config: { format: zodOutputFormat(MealEstimate) },
      });
      if (response.stop_reason === "refusal") throw new Error("The model declined to estimate this Meal");
      if (!response.parsed_output) throw new Error(`Model returned no parseable output (stop_reason: ${response.stop_reason})`);
      return response.parsed_output.foodEntries;
    },
  };
}
