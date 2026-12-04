import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import type { FoodEntryEstimate, ModelPort, PortionReading } from "../core/model-port.ts";
import { PortionOutput, portionPrompt, READ_PORTION_SYSTEM, toPortionReading } from "./read-portion.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM } from "./split-meal.ts";

/** Stable and free on the Gemini API free tier, where Google may use inputs to improve its products. */
const MODEL = "gemini-3.5-flash-lite";

const mealEstimateJsonSchema = z.toJSONSchema(MealEstimate);
const portionOutputJsonSchema = z.toJSONSchema(PortionOutput);

export function createGeminiModel(apiKey: string): ModelPort {
  const ai = new GoogleGenAI({ apiKey });
  return {
    async splitMeal({ text }): Promise<FoodEntryEstimate[]> {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: text,
        config: {
          systemInstruction: SPLIT_MEAL_SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: mealEstimateJsonSchema,
        },
      });
      const output = response.text;
      if (!output) throw new Error("Gemini returned no text");
      return MealEstimate.parse(JSON.parse(output)).foodEntries;
    },

    async readPortion(input): Promise<PortionReading> {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: portionPrompt(input),
        config: {
          systemInstruction: READ_PORTION_SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: portionOutputJsonSchema,
        },
      });
      // Changing nothing is the safe answer when the model won't say, or says something malformed.
      let parsed;
      try {
        parsed = PortionOutput.safeParse(JSON.parse(response.text ?? ""));
      } catch {
        return { kind: "unclear" };
      }
      return parsed.success ? toPortionReading(parsed.data) : { kind: "unclear" };
    },
  };
}
