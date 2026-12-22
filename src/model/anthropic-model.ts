import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { LabelReading, MealReading, EditReading, ModelPort, OfficialFacts } from "../core/model-port.ts";
import {
  findOfficialFactsPrompt,
  findUnofficialFactsPrompt,
  READ_UNOFFICIAL_NOTES_SYSTEM,
  matchSearchedUrl,
  sameSite,
  OfficialFactsAnswer,
  READ_RESEARCH_NOTES_SYSTEM,
  researchNotesPrompt,
  THIRD_PARTY_NUTRITION_SITES,
  toOfficialFacts,
  withCitations,
} from "./official-facts.ts";
import { DEFAULT_ANTHROPIC_MODEL } from "../core/model-pricing.ts";
import { beginPaidSearch, reportModelUsage } from "../core/model-usage-report.ts";
import { LabelAnswer, labelPrompt, READ_LABEL_SYSTEM, toLabelReading } from "./read-label.ts";
import { EditOutput, editPrompt, READ_EDIT_SYSTEM, toEditReading } from "./read-edit.ts";
import { MealEstimate, SPLIT_MEAL_SYSTEM, toMealReading } from "./split-meal.ts";

const MODEL = DEFAULT_ANTHROPIC_MODEL;

/** Most web searches one search request may run. */
const MAX_SEARCHES_PER_REQUEST = 3;

/** Most pages or PDFs one search request may fetch. */
const MAX_FETCHES_PER_REQUEST = 2;

/** The snippet-only search for a Food with no brand's own facts (ADR-0002) is the cheap one: fewer searches, no fetching. */
const MAX_SEARCHES_UNOFFICIAL_ONLY = 2;

/**
 * Most tokens of a fetched web page that reach the model. It doesn't apply to PDFs
 * (Anthropic can't cap those), whose real tokens are still recorded and priced.
 */
const MAX_FETCH_CONTENT_TOKENS = 25_000;

/** Tells the bot what a response used, so it can be recorded, priced and limited. */
function reportUsage(usage: Anthropic.Usage): void {
  reportModelUsage({
    provider: "anthropic",
    model: MODEL,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    // As the response reports them: Anthropic doesn't bill a search that failed with an error.
    webSearches: usage.server_tool_use?.web_search_requests ?? 0,
  });
}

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
      reportUsage(response.usage);
      if (response.stop_reason === "refusal") throw new Error("The model declined to estimate this Meal");
      if (!response.parsed_output) throw new Error(`Model returned no parseable output (stop_reason: ${response.stop_reason})`);
      return toMealReading(response.parsed_output);
    },

    /**
     * Two steps, because web search always returns citations and structured
     * output doesn't accept them: (1) search and answer in prose, (2) read that
     * answer into JSON.
     *
     * Search stays on Haiku with the basic web_search_20250305 and web_fetch_20250910 tools. Anthropic's
     * docs list dynamic filtering (web_search_20260209 and later) for Claude 4.6
     * and later models, which should include Haiku 5.5, but it runs searches
     * inside code execution, so results can be filtered out of the response.
     * Called directly, every search result comes back for the URL check, and a
     * lookup needs only a few short pages, so filtering saves little. The same
     * goes for fetch: it can open a page or PDF the search found, and the URLs
     * it opened count as searched ones for the URL check. Fetching has no fee,
     * only the tokens of what it read, which the response reports as input.
     */
    async findOfficialFacts({ name, signal, unofficial }): Promise<OfficialFacts | null> {
      // "only" is snippet-only: nothing is fetched, so no page is read that could carry a poisoned instruction past the snippet.
      const maxSearches = unofficial === "only" ? MAX_SEARCHES_UNOFFICIAL_ONLY : MAX_SEARCHES_PER_REQUEST;
      const maxFetches = unofficial === "only" ? 0 : MAX_FETCHES_PER_REQUEST;
      const messages: Anthropic.MessageParam[] = [
        { role: "user", content: unofficial ? findUnofficialFactsPrompt(name, unofficial) : findOfficialFactsPrompt(name) },
      ];
      /** Searched and fetched pages by URL, numbered in the order the search returned them. */
      const searched = new Map<string, { title?: string; citation: number }>();
      /** The URLs the search itself returned, which a fetched page has to be on the site of. */
      const resultUrls = new Set<string>();
      const answer: string[] = [];
      let budgetUsedUp = false;
      /** Each passage of Claude's answer, with the URLs of the searched pages it cites. */
      const cited: { text: string; urls: string[] }[] = [];
      for (let turn = 0; turn <= MAX_SEARCH_CONTINUATIONS; turn++) {
        // Asked for before every request, so a search budget used up mid-lookup stops the next one.
        const permit = await beginPaidSearch({
          model: MODEL,
          maxSearches,
          maxFetches,
          continuation: turn > 0,
        });
        if (!permit) {
          budgetUsedUp = true;
          break;
        }
        // An abort that came before the request was sent ran no search.
        const abortedBefore = signal?.aborted === true;
        let response: Anthropic.Message;
        try {
          response = await client.messages.create({
            model: MODEL,
            max_tokens: 4096,
            messages,
            tools: [
              {
                type: "web_search_20250305",
                name: "web_search",
                max_uses: maxSearches,
                // A search that may answer with a third-party site (ADR-0002) has to be able to see one; fetching never opens one.
                ...(unofficial ? {} : { blocked_domains: THIRD_PARTY_NUTRITION_SITES }),
              },
              // Opens the brand's own page or PDF when the search snippet has no numbers. Only URLs already in the conversation can be fetched.
              ...(maxFetches > 0
                ? [
                    {
                      type: "web_fetch_20250910" as const,
                      name: "web_fetch" as const,
                      max_uses: maxFetches,
                      max_content_tokens: MAX_FETCH_CONTENT_TOKENS,
                      blocked_domains: THIRD_PARTY_NUTRITION_SITES,
                    },
                  ]
                : []),
            ],
          }, { signal });
          reportUsage(response.usage);
        } catch (error) {
          // Cut off by the timeout, the request may have run its searches without a response to say so: count them as run.
          if (signal?.aborted && !abortedBefore) reportModelUsage({ provider: "anthropic", model: MODEL, webSearches: maxSearches });
          throw error;
        } finally {
          await permit.release();
        }
        for (const block of response.content) {
          if (block.type === "web_search_tool_result" && !Array.isArray(block.content)) {
            console.warn(`Claude's web search for ${name} failed: ${block.content.error_code}`);
          }
          if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
            for (const result of block.content) {
              resultUrls.add(result.url);
              if (!searched.has(result.url)) {
                searched.set(result.url, { title: result.title ?? undefined, citation: searched.size + 1 });
              }
            }
          }
          // A page or PDF the model opened counts like a searched one: facts may cite it (it still can't be a third-party site).
          if (block.type === "web_fetch_tool_result") {
            const fetched = block.content;
            if (fetched.type === "web_fetch_tool_result_error") {
              console.warn(`Claude's web fetch for ${name} failed: ${fetched.error_code}`);
            } else if (![...resultUrls].some((url) => sameSite(url, fetched.url))) {
              // Fetching can follow a link to anywhere, and a poisoned page can link to a site of its own: not an Official Source.
              console.warn(`Claude's web fetch for ${name} opened ${fetched.url}, a site no search result was on; ignored`);
            } else if (!matchSearchedUrl(fetched.url, searched.keys())) {
              searched.set(fetched.url, { title: fetched.content.title ?? undefined, citation: searched.size + 1 });
            }
          }
          if (block.type === "text") {
            answer.push(block.text);
            const urls = (block.citations ?? []).flatMap((c) => (c.type === "web_search_result_location" ? [c.url] : []));
            if (urls.length) cited.push({ text: block.text, urls });
          }
        }
        if (response.stop_reason !== "pause_turn") break;
        // Resuming sends the response back as input, a fetched PDF included (billed again): the budget is asked before each request.
        messages.push({ role: "assistant", content: response.content });
      }
      if (searched.size === 0) {
        // Skipped, not failed: the User's or everyone's search budget didn't cover another request.
        if (budgetUsedUp) return null;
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
        system: unofficial ? READ_UNOFFICIAL_NOTES_SYSTEM : READ_RESEARCH_NOTES_SYSTEM,
        messages: [
          {
            role: "user",
            content: researchNotesPrompt(name, withCitations(answer.join(""), claims), searchedPages),
          },
        ],
        output_config: { format: zodOutputFormat(OfficialFactsAnswer) },
      }, { signal });
      reportUsage(parsed.usage);
      if (!parsed.parsed_output) return null;
      return toOfficialFacts(parsed.parsed_output, searchedUrls, unofficial);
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
      reportUsage(response.usage);
      // Not reading a label is the safe answer: the photo is then treated as food.
      if (!response.parsed_output) return null;
      return toLabelReading(response.parsed_output);
    },

    async readEdit(input): Promise<EditReading> {
      const response = await client.messages.parse({
        model: MODEL,
        max_tokens: 4096,
        system: READ_EDIT_SYSTEM,
        messages: [{ role: "user", content: editPrompt(input) }],
        output_config: { format: zodOutputFormat(EditOutput) },
      });
      reportUsage(response.usage);
      // Changing nothing is the safe answer when the model won't or can't say.
      if (!response.parsed_output) return { kind: "unclear" };
      return toEditReading(response.parsed_output);
    },
  };
}
