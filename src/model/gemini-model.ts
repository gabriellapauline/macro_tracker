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
    async findOfficialFacts({ name, signal }): Promise<OfficialFacts | null> {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: findOfficialFactsPrompt(name),
        config: {
          tools: [{ googleSearch: {} }],
          responseMimeType: "application/json",
          responseJsonSchema: officialFactsJsonSchema,
          abortSignal: signal,
        },
      });
      const output = response.text;
      if (!output) return null;
      const answer = OfficialFactsAnswer.parse(JSON.parse(output));
      if (!answer.facts) return null;
      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const sourceLinks = chunks.flatMap((chunk) => (chunk.web?.uri ? [chunk.web.uri] : []));
      const resolved = await Promise.all(sourceLinks.map((link) => followRedirect(link, signal)));
      const searchedUrls = resolved.filter((url) => url !== null);
      const facts = toOfficialFacts(answer, searchedUrls);
      if (!facts) console.warn(`Gemini's URL for ${name} wasn't among its search results`, answer.facts.url, searchedUrls);
      return facts;
    },
  };
}

/**
 * Where a grounding redirect link leads; null if that can't be found out, so
 * the expiring redirect link itself is never stored as a source. Tries HEAD
 * first, then GET, in case HEAD isn't answered with the redirect.
 */
async function followRedirect(link: string, signal?: AbortSignal): Promise<string | null> {
  for (const method of ["HEAD", "GET"]) {
    try {
      const timeout = AbortSignal.timeout(5000);
      const response = await fetch(link, {
        method,
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (location) return new URL(location, link).toString();
    } catch {
      // try the next method
    }
  }
  return null;
}
