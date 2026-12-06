import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { FoodEntryEstimate, ModelPort, PortionReading } from "../core/model-port.ts";
import { PortionOutput, portionPrompt, READ_PORTION_SYSTEM, toPortionReading } from "./read-portion.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM } from "./split-meal.ts";

const MODEL = "claude-haiku-5-5";

export function createAnthropicModel(client = new Anthropic()): ModelPort {
  return {
    async splitMeal({ text, image }): Promise<FoodEntryEstimate[]> {
      const content: string | Anthropic.ContentBlockParam[] = image
        ? [
            {
              type: "image",
              source: { type: "base64", media_type: image.mimeType, data: Buffer.from(image.data).toString("base64") },
            },
            // The API rejects an empty text block, and a photo may have no caption.
            ...(text ? [{ type: "text" as const, text }] : []),
          ]
        : text;
      const response = await client.messages.parse({
        model: MODEL,
        max_tokens: 4096,
        system: SPLIT_MEAL_SYSTEM,
        messages: [{ role: "user", content }],
        output_config: { format: zodOutputFormat(MealEstimate) },
      });
      if (response.stop_reason === "refusal") throw new Error("The model declined to estimate this Meal");
      if (!response.parsed_output) throw new Error(`Model returned no parseable output (stop_reason: ${response.stop_reason})`);
      return response.parsed_output.foodEntries;
    },

    async readPortion(input): Promise<PortionReading> {
      const response = await client.messages.parse({
        model: MODEL,
        max_tokens: 1024,
        system: READ_PORTION_SYSTEM,
        messages: [{ role: "user", content: portionPrompt(input) }],
        output_config: { format: zodOutputFormat(PortionOutput) },
      });
      // Changing nothing is the safe answer when the model won't or can't say.
      if (!response.parsed_output) return { kind: "unclear" };
      return toPortionReading(response.parsed_output);
    },
  };
}
