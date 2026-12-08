import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { LabelReading, MealReading, ModelPort, OfficialFacts, PortionReading } from "../core/model-port.ts";
import {
  findOfficialFactsPrompt,
  matchSearchedUrl,
  OfficialFactsAnswer,
  READ_RESEARCH_NOTES_SYSTEM,
  researchNotesPrompt,
  THIRD_PARTY_NUTRITION_SITES,
  toOfficialFacts,
  withCitations,
} from "./official-facts.ts";
import { LabelAnswer, labelPrompt, READ_LABEL_SYSTEM, toLabelReading } from "./read-label.ts";
import { PortionOutput, portionPrompt, READ_PORTION_SYSTEM, toPortionReading } from "./read-portion.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM, toMealReading } from "./split-meal.ts";

const MODEL = "claude-haiku-5-5";

/** How often a paused search turn is resumed before giving up. */
const MAX_SEARCH_CONTINUATIONS = 3;

export function createAnthropicModel(client = new Anthropic()): ModelPort {
  return {
    async splitMeal({ text, image }): Promise<MealReading> {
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
      return toMealReading(response.parsed_output);
    },

    /**
     * Two steps, because web search always returns citations and structured
     * output doesn't accept them: (1) search and answer in prose, (2) read that
     * answer into JSON.
     *
     * Search stays on Haiku with the basic web_search_20250305 tool. Anthropic's
     * docs list dynamic filtering (web_search_20260209 and later) for Claude 4.6
     * and later models, which should include Haiku 5.5, but it runs searches
     * inside code execution, so results can be filtered out of the response.
     * Called directly, every search result comes back for the URL check, and a
     * lookup needs only a few short pages, so filtering saves little.
     */
    async findOfficialFacts({ name, signal }): Promise<OfficialFacts | null> {
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: findOfficialFactsPrompt(name) }];
      /** Searched pages by URL, numbered in the order the search returned them. */
      const searched = new Map<string, { title?: string; citation: number }>();
      const answer: string[] = [];
      /** Each passage of Claude's answer, with the URLs of the searched pages it cites. */
      const cited: { text: string; urls: string[] }[] = [];
      for (let turn = 0; turn <= MAX_SEARCH_CONTINUATIONS; turn++) {
        const response = await client.messages.create({
          model: MODEL,
          max_tokens: 4096,
          messages,
          tools: [
            {
              type: "web_search_20250305",
              name: "web_search",
              max_uses: 3,
              blocked_domains: THIRD_PARTY_NUTRITION_SITES,
            },
          ],
        }, { signal });
        for (const block of response.content) {
          if (block.type === "web_search_tool_result" && !Array.isArray(block.content)) {
            console.warn(`Claude's web search for ${name} failed: ${block.content.error_code}`);
          }
          if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
            for (const result of block.content) {
              if (!searched.has(result.url)) {
                searched.set(result.url, { title: result.title ?? undefined, citation: searched.size + 1 });
              }
            }
          }
          if (block.type === "text") {
            answer.push(block.text);
            const urls = (block.citations ?? []).flatMap((c) => (c.type === "web_search_result_location" ? [c.url] : []));
            if (urls.length) cited.push({ text: block.text, urls });
          }
        }
        if (response.stop_reason !== "pause_turn") break;
        messages.push({ role: "assistant", content: response.content });
      }
      if (searched.size === 0) {
        console.warn(`Claude answered without searching for ${name}; is web search enabled in the Claude Console?`);
        return null;
      }
      const searchedUrls = [...searched.keys()];
      const searchedPages = [...searched].map(([url, { title, citation }]) => ({ url, title, citation }));
      const claims = cited.map(({ text, urls }) => ({
        text,
        // A citation's URL can differ trivially from the result's (a #fragment, a trailing slash).
        citations: [
          ...new Set(urls.flatMap((url) => searched.get(matchSearchedUrl(url, searchedUrls) ?? "")?.citation ?? [])),
        ],
      }));

      const parsed = await client.messages.parse({
        model: MODEL,
        max_tokens: 1024,
        system: READ_RESEARCH_NOTES_SYSTEM,
        messages: [
          {
            role: "user",
            content: researchNotesPrompt(name, withCitations(answer.join(""), claims), searchedPages),
          },
        ],
        output_config: { format: zodOutputFormat(OfficialFactsAnswer) },
      }, { signal });
      if (!parsed.parsed_output) return null;
      return toOfficialFacts(parsed.parsed_output, searchedUrls);
    },

    async readLabel({ image, text }): Promise<LabelReading | null> {
      const response = await client.messages.parse({
        model: MODEL,
        max_tokens: 1024,
        system: READ_LABEL_SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: image.mimeType, data: Buffer.from(image.data).toString("base64") },
              },
              { type: "text", text: labelPrompt(text) },
            ],
          },
        ],
        output_config: { format: zodOutputFormat(LabelAnswer) },
      });
      // Not reading a label is the safe answer: the photo is then treated as food.
      if (!response.parsed_output) return null;
      return toLabelReading(response.parsed_output);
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
