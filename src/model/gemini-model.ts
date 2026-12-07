import { type ContentListUnion, GoogleGenAI, type GroundingSupport } from "@google/genai";
import { z } from "zod";
import type { FoodEntryEstimate, ModelPort, OfficialFacts, PortionReading } from "../core/model-port.ts";
import {
  findOfficialFactsPrompt,
  OfficialFactsAnswer,
  READ_RESEARCH_NOTES_SYSTEM,
  researchNotesPrompt,
  toOfficialFacts,
} from "./official-facts.ts";
import { PortionOutput, portionPrompt, READ_PORTION_SYSTEM, toPortionReading } from "./read-portion.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM } from "./split-meal.ts";

/** Stable and free on the Gemini API free tier, where Google may use inputs to improve its products. */
const MODEL = "gemini-3.5-flash-lite";

/**
 * Runs the Google Search for Official Sources. Google's free tier includes no
 * Search grounding on Gemini 3 models, so searches need a project with
 * billing (5,000 free searches a month); without it they fail and Foods fall
 * back to Estimates. Gemini 2.5, whose free tier did include Search, is closed
 * to new users. Override with GEMINI_SEARCH_MODEL.
 */
export const DEFAULT_SEARCH_MODEL = MODEL;

const mealEstimateJsonSchema = z.toJSONSchema(MealEstimate);
const officialFactsJsonSchema = z.toJSONSchema(OfficialFactsAnswer);
const portionOutputJsonSchema = z.toJSONSchema(PortionOutput);

export function createGeminiModel(apiKey: string, { searchModel = DEFAULT_SEARCH_MODEL } = {}): ModelPort {
  const ai = new GoogleGenAI({ apiKey });
  return {
    async splitMeal({ text, image }): Promise<FoodEntryEstimate[]> {
      const contents: ContentListUnion = image
        ? [
            { inlineData: { mimeType: image.mimeType, data: Buffer.from(image.data).toString("base64") } },
            // A photo may have no caption; send no empty text part.
            ...(text ? [{ text }] : []),
          ]
        : text;
      const response = await ai.models.generateContent({
        model: MODEL,
        contents,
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
     * Two steps, so the search can run on any Gemini model, including those
     * that can't combine Search grounding with JSON output: (1) search and
     * answer in prose, (2) read that answer into JSON. The grounding sources
     * are Google redirect links, so each is followed to its real URL before the
     * model's URL is checked against them.
     */
    async findOfficialFacts({ name, signal }): Promise<OfficialFacts | null> {
      const search = await ai.models.generateContent({
        model: searchModel,
        contents: findOfficialFactsPrompt(name),
        config: { tools: [{ googleSearch: {} }], abortSignal: signal },
      });
      const text = search.text;
      const grounding = search.candidates?.[0]?.groundingMetadata;
      const chunks = grounding?.groundingChunks ?? [];
      // Numbered from 1 by chunk position, so the citations in the notes still point at the right page.
      const sources = chunks.flatMap((chunk, index) =>
        chunk.web?.uri ? [{ link: chunk.web.uri, title: chunk.web.title, citation: index + 1 }] : [],
      );
      if (sources.length === 0) {
        console.warn(`${searchModel} answered without searching for ${name}`);
        return null;
      }
      if (!text) {
        console.warn(`${searchModel} searched for ${name} but wrote no answer`);
        return null;
      }
      const resolved = await Promise.all(
        sources.map(async ({ link, title, citation }) => ({ url: await followRedirect(link, signal), title, citation })),
      );
      const searchedPages = resolved.flatMap(({ url, title, citation }) => (url ? [{ url, title, citation }] : []));
      if (searchedPages.length === 0) {
        console.warn(`None of the ${sources.length} search links for ${name} could be followed to a page`);
        return null;
      }
      const searchedUrls = searchedPages.map(({ url }) => url);
      const notes = withCitations(text, grounding?.groundingSupports ?? []);

      const read = await ai.models.generateContent({
        model: MODEL,
        contents: researchNotesPrompt(name, notes, searchedPages),
        config: {
          systemInstruction: READ_RESEARCH_NOTES_SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: officialFactsJsonSchema,
          abortSignal: signal,
        },
      });
      const output = read.text;
      if (!output) return null;
      const answer = OfficialFactsAnswer.parse(JSON.parse(output));
      if (!answer.facts) return null;
      const facts = toOfficialFacts(answer, searchedUrls);
      if (!facts) console.warn(`Gemini's URL for ${name} wasn't among its search results`, answer.facts.url, searchedUrls);
      return facts;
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

/**
 * The search's prose, followed by the searched pages Google credits for each
 * claim, so the reading step can tell which page the facts come from.
 */
function withCitations(text: string, supports: GroundingSupport[]): string {
  const claims = supports.flatMap(({ segment, groundingChunkIndices }) =>
    segment?.text && groundingChunkIndices?.length
      ? [`- "${segment.text}" [${groundingChunkIndices.map((index) => index + 1).join(", ")}]`]
      : [],
  );
  return claims.length ? `${text}\n\nWhich searched pages support each claim:\n${claims.join("\n")}` : text;
}
