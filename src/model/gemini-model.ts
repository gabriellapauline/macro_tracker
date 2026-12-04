import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import type { FoodEntryEstimate, ModelPort, OfficialFacts } from "../core/model-port.ts";
import { findOfficialFactsPrompt, OfficialFactsAnswer, toOfficialFacts } from "./official-facts.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM } from "./split-meal.ts";

/** Stable and free on the Gemini API free tier, where Google may use inputs to improve its products. */
const MODEL = "gemini-3.5-flash-lite";

const mealEstimateJsonSchema = z.toJSONSchema(MealEstimate);
const officialFactsJsonSchema = z.toJSONSchema(OfficialFactsAnswer);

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

    /**
     * One step: Gemini 3 models combine Google Search grounding with JSON
     * output. The grounding sources are Google redirect links, so each is
     * followed to its real URL before the model's URL is checked against them.
     */
    async findOfficialFacts({ name }): Promise<OfficialFacts | null> {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: findOfficialFactsPrompt(name),
        config: {
          tools: [{ googleSearch: {} }],
          responseMimeType: "application/json",
          responseJsonSchema: officialFactsJsonSchema,
        },
      });
      const output = response.text;
      if (!output) return null;
      const answer = OfficialFactsAnswer.parse(JSON.parse(output));
      if (!answer.facts) return null;
      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const sourceLinks = chunks.flatMap((chunk) => (chunk.web?.uri ? [chunk.web.uri] : []));
      const searchedUrls = await Promise.all(sourceLinks.map(followRedirect));
      return toOfficialFacts(answer, searchedUrls);
    },
  };
}

/** Where a grounding redirect link leads; the link itself if it doesn't redirect. */
async function followRedirect(link: string): Promise<string> {
  try {
    const response = await fetch(link, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
    const location = response.headers.get("location");
    return location ? new URL(location, link).toString() : link;
  } catch {
    return link;
  }
}
