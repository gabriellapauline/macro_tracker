import { type ContentListUnion, GoogleGenAI } from "@google/genai";
import { z } from "zod";
import type { LabelReading, MealReading, EditReading, ModelPort, OfficialFacts } from "../core/model-port.ts";
import { reportModelUsage } from "../core/model-usage-report.ts";
import {
  findOfficialFactsPrompt,
  findUnofficialFactsPrompt,
  READ_UNOFFICIAL_NOTES_SYSTEM,
  OfficialFactsAnswer,
  READ_RESEARCH_NOTES_SYSTEM,
  researchNotesPrompt,
  toOfficialFacts,
  withCitations,
} from "./official-facts.ts";
import { LabelAnswer, labelPrompt, READ_LABEL_SYSTEM, toLabelReading } from "./read-label.ts";
import { EditOutput, editPrompt, READ_EDIT_SYSTEM, toEditReading } from "./read-edit.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM, toMealReading } from "./split-meal.ts";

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

/** The longest one Gemini request may take. */
const REQUEST_TIMEOUT_MS = 90_000;

const mealEstimateJsonSchema = z.toJSONSchema(MealEstimate);
const officialFactsJsonSchema = z.toJSONSchema(OfficialFactsAnswer);
const labelAnswerJsonSchema = z.toJSONSchema(LabelAnswer);
const editOutputJsonSchema = z.toJSONSchema(EditOutput);

export function createGeminiModel(apiKey: string, { searchModel = DEFAULT_SEARCH_MODEL } = {}): ModelPort {
  // A stalled request ends in an AbortError, which the Anthropic fallback can answer instead of hanging forever.
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: REQUEST_TIMEOUT_MS } });
  /** Every request reports its tokens; Gemini's free tier costs nothing, but the bot counts and records the call. */
  const generate = async (params: Parameters<typeof ai.models.generateContent>[0]) => {
    const response = await ai.models.generateContent(params);
    const usage = response.usageMetadata;
    reportModelUsage({
      provider: "gemini",
      model: params.model,
      inputTokens: usage?.promptTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
    });
    return response;
  };
  return {
    async splitMeal({ text, image }): Promise<MealReading> {
      const contents: ContentListUnion = image
        ? [
            { inlineData: { mimeType: image.mimeType, data: Buffer.from(image.data).toString("base64") } },
            // A photo may have no caption; send no empty text part.
            ...(text ? [{ text }] : []),
          ]
        : text;
      const response = await generate({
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
      return toMealReading(MealEstimate.parse(JSON.parse(output)));
    },

    /**
     * Two steps, so the search can run on any Gemini model, including those
     * that can't combine Search grounding with JSON output: (1) search and
     * answer in prose, (2) read that answer into JSON. The grounding sources
     * are Google redirect links, so each is followed to its real URL before the
     * model's URL is checked against them.
     */
    async findOfficialFacts({ name, signal, unofficial }): Promise<OfficialFacts | null> {
      const search = await generate({
        model: searchModel,
        contents: unofficial ? findUnofficialFactsPrompt(name, unofficial) : findOfficialFactsPrompt(name),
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
      // Only pages still listed can be cited; a page whose link couldn't be followed isn't.
      const listed = new Set(searchedPages.map(({ citation }) => citation));
      const claims = (grounding?.groundingSupports ?? []).map(({ segment, groundingChunkIndices }) => ({
        text: segment?.text ?? "",
        citations: (groundingChunkIndices ?? []).map((index) => index + 1).filter((citation) => listed.has(citation)),
      }));
      const notes = withCitations(text, claims);

      const read = await generate({
        model: MODEL,
        contents: researchNotesPrompt(name, notes, searchedPages),
        config: {
          systemInstruction: unofficial ? READ_UNOFFICIAL_NOTES_SYSTEM : READ_RESEARCH_NOTES_SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: officialFactsJsonSchema,
          abortSignal: signal,
        },
      });
      const output = read.text;
      if (!output) return null;
      const answer = OfficialFactsAnswer.parse(JSON.parse(output));
      if (!answer.facts) return null;
      const facts = toOfficialFacts(answer, searchedUrls, unofficial);
      if (!facts) console.warn(`Gemini's URL for ${name} wasn't among its search results`, answer.facts.url, searchedUrls);
      return facts;
    },

    async readLabel({ image, text }): Promise<LabelReading | null> {
      const response = await generate({
        model: MODEL,
        contents: [
          { inlineData: { mimeType: image.mimeType, data: Buffer.from(image.data).toString("base64") } },
          { text: labelPrompt(text) },
        ],
        config: {
          systemInstruction: READ_LABEL_SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: labelAnswerJsonSchema,
        },
      });
      // Not reading a label is the safe answer, also for a malformed one: the photo is then treated as food.
      let parsed;
      try {
        parsed = LabelAnswer.safeParse(JSON.parse(response.text ?? ""));
      } catch {
        return null;
      }
      return parsed.success ? toLabelReading(parsed.data) : null;
    },

    async readEdit(input): Promise<EditReading> {
      const response = await generate({
        model: MODEL,
        contents: editPrompt(input),
        config: {
          systemInstruction: READ_EDIT_SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: editOutputJsonSchema,
        },
      });
      // Changing nothing is the safe answer when the model won't say, or says something malformed.
      let parsed;
      try {
        parsed = EditOutput.safeParse(JSON.parse(response.text ?? ""));
      } catch {
        return { kind: "unclear" };
      }
      return parsed.success ? toEditReading(parsed.data) : { kind: "unclear" };
    },
  };
}

/**
 * Where a grounding redirect link leads; null if that can't be found out, so
 * the expiring redirect link itself is never stored as a source. Tries HEAD
 * first, then GET, in case HEAD isn't answered with the redirect.
 */
async function followRedirect(link: string, signal?: AbortSignal): Promise<string | null> {
  // A link that is already the page itself needs no following.
  if (!isGroundingRedirect(link)) return link;
  for (const method of ["HEAD", "GET"]) {
    signal?.throwIfAborted();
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

/** Google's grounding links point at its own redirect service, which expires; the page is wherever it redirects. */
function isGroundingRedirect(link: string): boolean {
  try {
    return new URL(link).hostname === "vertexaisearch.cloud.google.com";
  } catch {
    return false;
  }
}
