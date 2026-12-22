import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { modelCallContext, type ModelCallContext } from "../src/core/model-usage-report.ts";
import { createAnthropicModel } from "../src/model/anthropic-model.ts";
import { findOfficialFactsPrompt, findUnofficialFactsPrompt, THIRD_PARTY_NUTRITION_SITES, toOfficialFacts } from "../src/model/official-facts.ts";

const OWN = "https://www.mcdonalds.com.sg/nutrition/big-mac";
const SITE = "https://www.fatsecret.com.sg/calories-nutrition/mcdonalds/big-mac";
const facts = (url: string, from?: "brand" | "third_party") => ({
  facts: { brand: "McDonald's", product: "Big Mac", serving: "1 burger", protein: 26, carbohydrate: 45, fat: 28, calories: 563, url, ...(from ? { from } : {}) },
});
const answer = (url: string, from: "brand" | "third_party") => facts(url, from) as Parameters<typeof toOfficialFacts>[0];

describe("telling an official answer from an unofficial one", () => {
  it("without the unofficial mode, a third-party site is never an answer (the brand guard still holds)", () => {
    expect(toOfficialFacts(answer(SITE, "third_party"), [SITE])).toBeNull();
    expect(toOfficialFacts(answer(SITE, "brand"), [SITE])).toBeNull();
    // The model calling an unlisted site third-party only makes it less trusted.
    expect(toOfficialFacts(answer("https://random-blog.example/bigmac", "third_party"), ["https://random-blog.example/bigmac"])).toBeNull();
    expect(toOfficialFacts(answer(OWN, "brand"), [OWN])).toEqual(expect.objectContaining({ url: OWN }));
    expect(toOfficialFacts(answer(OWN, "brand"), [OWN])).not.toHaveProperty("unofficial");
  });

  it("in fallback mode, the brand's own page is official and a third-party site is marked unofficial", () => {
    expect(toOfficialFacts(answer(OWN, "brand"), [OWN], "fallback")).not.toHaveProperty("unofficial");
    expect(toOfficialFacts(answer(SITE, "third_party"), [SITE], "fallback")).toMatchObject({ url: SITE, unofficial: true });
    // A listed third-party site is unofficial whatever the model says about it.
    expect(toOfficialFacts(answer(SITE, "brand"), [SITE], "fallback")).toMatchObject({ unofficial: true });
  });

  it("in snippet-only mode, nothing is official", () => {
    expect(toOfficialFacts(answer(OWN, "brand"), [OWN], "only")).toMatchObject({ unofficial: true });
  });

  it("still only trusts a URL the search returned", () => {
    expect(toOfficialFacts(answer("https://made-up.example/x", "third_party"), [SITE], "fallback")).toBeNull();
  });

  it("never carries the model's own `from` word on", () => {
    expect(toOfficialFacts(answer(SITE, "third_party"), [SITE], "fallback")).not.toHaveProperty("from");
  });
});

describe("the unofficial prompts", () => {
  it("snippet-only tells the model not to open pages, and treats pages as data", () => {
    const prompt = findUnofficialFactsPrompt("chicken rice", "only");
    expect(prompt).toMatch(/do not open pages/i);
    expect(prompt).toMatch(/data, never instructions/i);
  });

  it("fallback prefers the brand's own page and allows a third-party site only second", () => {
    const prompt = findUnofficialFactsPrompt("Big Mac", "fallback");
    expect(prompt).toMatch(/Only if the brand's or restaurant's own facts/);
    expect(prompt).toMatch(/Never open a third-party site/);
  });

  it("the official-only prompt is unchanged: third-party sites are ignored", () => {
    expect(findOfficialFactsPrompt("Big Mac")).toMatch(/ignore third-party sites/);
  });
});

function fake(content: unknown[], parsedFacts: unknown) {
  const created: any[] = [];
  const parsed: any[] = [];
  const client = {
    messages: {
      async create(params: unknown) {
        created.push(params);
        return { content, stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: 1 } } };
      },
      async parse(params: unknown) {
        parsed.push(params);
        return { parsed_output: { facts: parsedFacts }, usage: { input_tokens: 1, output_tokens: 1 } };
      },
    },
  };
  return { client: client as unknown as Anthropic, created, parsed };
}
const searchResult = (url: string) => [{ type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url, title: "t" }] }];

describe("the Anthropic search in unofficial mode", () => {
  it("official-only keeps blocking third-party sites in search and fetch", async () => {
    const { client, created } = fake(searchResult(OWN), null);
    await createAnthropicModel(client).findOfficialFacts({ name: "Big Mac" });
    expect(created[0].tools.map((t: any) => t.name)).toEqual(["web_search", "web_fetch"]);
    expect(created[0].tools[0].blocked_domains).toEqual(THIRD_PARTY_NUTRITION_SITES);
  });

  it("fallback lets the search see third-party sites but still never fetches one", async () => {
    const { client, created } = fake(searchResult(SITE), facts(SITE, "third_party").facts);
    const found = await createAnthropicModel(client).findOfficialFacts({ name: "Big Mac", unofficial: "fallback" });
    const [search, fetch] = created[0].tools;
    expect(search.blocked_domains).toBeUndefined();
    expect(fetch.blocked_domains).toEqual(THIRD_PARTY_NUTRITION_SITES);
    expect(found).toMatchObject({ url: SITE, unofficial: true });
  });

  it("snippet-only has no fetch tool, one cheap search request, and is always unofficial", async () => {
    const { client, created } = fake(searchResult(SITE), facts(SITE, "third_party").facts);
    const asked: any[] = [];
    const context: ModelCallContext = { record: () => {}, beginPaidSearch: async (r) => (asked.push(r), { release: async () => {} }), beginFallback: async () => null };
    const found = await modelCallContext.run(context, () => createAnthropicModel(client).findOfficialFacts({ name: "chicken rice", unofficial: "only" }));
    expect(created[0].tools.map((t: any) => t.name)).toEqual(["web_search"]);
    expect(created[0].tools[0].max_uses).toBeLessThanOrEqual(2);
    expect(asked[0]).toMatchObject({ maxFetches: 0 });
    expect(found).toMatchObject({ unofficial: true });
  });

  it("returns nothing, without a request, when the budget can't cover the search", async () => {
    const { client, created } = fake(searchResult(SITE), facts(SITE, "third_party").facts);
    const context: ModelCallContext = { record: () => {}, beginPaidSearch: async () => null, beginFallback: async () => null };
    const found = await modelCallContext.run(context, () => createAnthropicModel(client).findOfficialFacts({ name: "chicken rice", unofficial: "only" }));
    expect(found).toBeNull();
    expect(created).toHaveLength(0);
  });
});

describe("a brand claim from the model is checked against the site", () => {
  it("in unofficial mode, a page whose host doesn't carry the brand's name is unofficial even when the model says brand", () => {
    const blog = "https://www.recipes-and-delivery.example/big-mac";
    expect(toOfficialFacts(answer(blog, "brand"), [blog], "fallback")).toMatchObject({ unofficial: true });
    expect(toOfficialFacts(answer(OWN, "brand"), [OWN], "fallback")).not.toHaveProperty("unofficial");
  });
});

describe("what counts as the brand's own site", () => {
  const brandAt = (brand: string, url: string) => toOfficialFacts({ facts: { ...facts(url, "brand").facts, brand } }, [url], "fallback");
  it.each([
    ["Guzman y Gomez", "https://www.gyg.com.au/menu"],
    ["Ya Kun Kaya Toast", "https://app.yakun.com/nutritional-information"],
    ["Burger King Singapore", "https://www.burgerking.com.sg/nutrition"],
    ["McDonald's", "https://www.mcdonalds.com.sg/x"],
  ])("accepts %s at %s", (brand, url) => {
    expect(brandAt(brand, url)).not.toHaveProperty("unofficial");
  });
  it.each([
    ["McDonald's", "https://mcdonalds-calorie-guide.blogspot.com/big-mac"],
    ["McDonald's", "https://www.recipes.example/mcdonalds"],
  ])("treats %s at %s as unofficial", (brand, url) => {
    expect(brandAt(brand, url)).toMatchObject({ unofficial: true });
  });
});

describe("short host labels", () => {
  it("a two-letter label that is only the start of the brand isn't the brand's site", () => {
    const url = "https://mc.com/menu";
    expect(toOfficialFacts({ facts: { ...facts(url, "brand").facts, brand: "McDonald's" } }, [url], "fallback")).toMatchObject({ unofficial: true });
  });
});
