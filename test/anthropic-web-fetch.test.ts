import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { createAnthropicModel } from "../src/model/anthropic-model.ts";
import { findOfficialFactsPrompt, THIRD_PARTY_NUTRITION_SITES } from "../src/model/official-facts.ts";
import { modelCallContext, type ModelCallContext } from "../src/core/model-usage-report.ts";
import { costMicros, searchWorstCaseMicros, type ModelUsage } from "../src/core/model-pricing.ts";

const PAGE = "https://app.yakun.com/nutritional-information";
const PDF = "https://app.yakun.com/files/nutrition.pdf";
const FACTS = { brand: "Ya Kun", product: "Kopi", serving: "1 cup", protein: 1, carbohydrate: 10, fat: 2, calories: 70 };

const fetchResult = (url: string) => ({
  type: "web_fetch_tool_result",
  tool_use_id: "f1",
  content: { type: "web_fetch_result", url, retrieved_at: null, content: { type: "document", title: "Nutrition", source: { type: "base64", media_type: "application/pdf", data: "" } } },
});
const searchResult = (url: string) => ({ type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url, title: "Ya Kun" }] });

/** A fake client whose search response holds `content`; step 2 answers `facts`. Remembers every request. */
function fake(content: unknown[], facts: unknown, usage: object = {}, stopReason = "end_turn") {
  const created: any[] = [];
  const parsed: any[] = [];
  const client = {
    messages: {
      async create(params: unknown) {
        created.push(params);
        return {
          content,
          stop_reason: stopReason,
          usage: { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: 1, web_fetch_requests: 1 }, ...usage },
        };
      },
      async parse(params: unknown) {
        parsed.push(params);
        return { parsed_output: { facts }, usage: { input_tokens: 1, output_tokens: 1 } };
      },
    },
  };
  return { client: client as unknown as Anthropic, created, parsed };
}

describe("Official Source search with web fetch", () => {
  it("offers web fetch beside web search: at most 2 fetches, capped content, no third-party sites", async () => {
    const { client, created } = fake([searchResult(PAGE)], null);
    await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" });

    const tools = created[0].tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(["web_search", "web_fetch"]);
    const fetchTool = tools[1];
    expect(fetchTool.max_uses).toBe(2);
    expect(fetchTool.max_content_tokens).toBeGreaterThan(0);
    expect(fetchTool.max_content_tokens).toBeLessThanOrEqual(30_000);
    expect(fetchTool.blocked_domains).toEqual(THIRD_PARTY_NUTRITION_SITES);
  });

  it("accepts facts whose URL was fetched (a PDF linked from a searched page), not only searched", async () => {
    const { client, parsed } = fake([searchResult(PAGE), fetchResult(PDF)], { ...FACTS, url: PDF });
    const facts = await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" });

    expect(facts?.url).toBe(PDF);
    expect(JSON.stringify(parsed[0].messages)).toContain(PDF);
  });

  it("still rejects a fetched third-party site", async () => {
    const url = "https://www.myfitnesspal.com/food/calories/kopi-1";
    const { client } = fake([searchResult(PAGE), fetchResult(url)], { ...FACTS, url });

    expect(await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" })).toBeNull();
  });

  it("still rejects a URL that was neither searched nor fetched", async () => {
    const { client } = fake([searchResult(PAGE), fetchResult(PDF)], { ...FACTS, url: "https://app.yakun.com/made-up.pdf" });

    expect(await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" })).toBeNull();
  });

  it("ignores a fetch that failed", async () => {
    const failed = { type: "web_fetch_tool_result", tool_use_id: "f1", content: { type: "web_fetch_tool_result_error", error_code: "url_not_accessible" } };
    const { client } = fake([searchResult(PAGE), failed], { ...FACTS, url: PAGE });

    expect((await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" }))?.url).toBe(PAGE);
  });

  it("accepts a fetched PDF on a sibling subdomain of a searched page", async () => {
    const pdf = "https://cdn.yakun.com/nutrition.pdf";
    const { client } = fake([searchResult(PAGE), fetchResult(pdf)], { ...FACTS, url: pdf });

    expect((await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" }))?.url).toBe(pdf);
  });

  it("rejects a fetched page on a site no searched page is on, such as one a poisoned page linked to", async () => {
    const url = "https://evil.example/nutrition.pdf";
    const { client } = fake([searchResult(PAGE), fetchResult(url)], { ...FACTS, url });

    expect(await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" })).toBeNull();
  });

  it("resumes a paused search after a fetch, asking the budget for permission first", async () => {
    const { client, created } = fake([searchResult(PAGE), fetchResult(PDF)], null, {}, "pause_turn");
    const asked: unknown[] = [];
    const context: ModelCallContext = {
      record: () => {},
      beginFallback: async () => null,
      beginPaidSearch: async (request) => (asked.push(request), asked.length > 1 ? null : { release: async () => {} }),
    };
    await modelCallContext.run(context, () => createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" }));

    // The budget, used up by the first request, refuses the resumed one before it is sent.
    expect(asked).toHaveLength(2);
    expect(created).toHaveLength(1);
  });

  it("still resumes a search that paused before fetching anything", async () => {
    const { client, created } = fake([searchResult(PAGE)], null, {}, "pause_turn");
    await createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" });

    expect(created.length).toBeGreaterThan(1);
  });

  it("tells the model to open the brand's own page or PDF when the snippet lacks the numbers", () => {
    expect(findOfficialFactsPrompt("Ya Kun Kopi")).toMatch(/fetch|open/i);
  });
});

describe("what a search with fetching costs", () => {
  function recorder() {
    const usages: ModelUsage[] = [];
    const asked: { maxSearches: number; maxFetches?: number }[] = [];
    const context: ModelCallContext = {
      record: (u) => usages.push(u),
      beginFallback: async () => null,
      beginPaidSearch: async (request) => {
        asked.push(request);
        return { release: async () => {} };
      },
    };
    return { usages, asked, context };
  }

  it("counts the fetched tokens, which the response reports as input tokens", async () => {
    const { client } = fake([searchResult(PAGE), fetchResult(PDF)], null, { input_tokens: 140_000 });
    const { usages, context } = recorder();
    await modelCallContext.run(context, () => createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" }));

    const search = usages[0]!;
    expect(search.inputTokens).toBe(140_000);
    // Over 100k prompt tokens: the long-prompt rate ($0.50 per million) applies: $0.07 + 1 search $0.01 + 10 output tokens.
    expect(costMicros(search)).toBe(70_000 + 10_000 + 25);
  });

  it("asks for a worst case that covers the fetches, not only the searches", async () => {
    const { client } = fake([searchResult(PAGE)], null);
    const { asked, context } = recorder();
    await modelCallContext.run(context, () => createAnthropicModel(client).findOfficialFacts({ name: "Ya Kun Kopi" }));

    expect(asked[0]).toMatchObject({ maxSearches: 3, maxFetches: 2 });
    const withFetches = searchWorstCaseMicros({ model: "claude-haiku-5-5", maxSearches: 3, maxFetches: 2 });
    expect(withFetches).toBeGreaterThan(searchWorstCaseMicros({ model: "claude-haiku-5-5", maxSearches: 3 }));
  });
});
