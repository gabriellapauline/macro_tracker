import { describe, expect, it } from "vitest";
import type { ModelPort } from "../src/core/model-port.ts";
import { modelFromEnv, type ModelProviders } from "../src/model/model-from-env.ts";

/** A model port whose every method reports which provider answered. */
function labelled(provider: string): ModelPort {
  return {
    splitMeal: async () => ({
      kind: "meal",
      foodEntries: [{ name: provider, quantity: "1", protein: 0, carbohydrate: 0, fat: 0, calories: 0 }],
    }),
    readPortion: async () => ({ kind: "unclear" }),
    readLabel: async () => null,
    findOfficialFacts: async () => ({
      brand: provider,
      product: "Big Mac",
      serving: "1 burger",
      protein: 26,
      carbohydrate: 45,
      fat: 28,
      calories: 563,
      url: `https://${provider}.example/big-mac`,
    }),
  };
}

const providers: ModelProviders = {
  gemini: (apiKey) => labelled(`gemini:${apiKey}`),
  anthropic: () => labelled("anthropic"),
};

async function whoAnswers(model: ModelPort) {
  const reading = await model.splitMeal({ text: "a big mac" });
  const entry = reading.kind === "meal" ? reading.foodEntries[0] : undefined;
  const facts = await model.findOfficialFacts({ name: "Big Mac" });
  return { meals: entry?.name, search: facts?.brand };
}

describe("modelFromEnv", () => {
  it("uses the free Gemini tier for everything by default", async () => {
    const model = modelFromEnv({ GEMINI_API_KEY: "g" }, providers);
    expect(await whoAnswers(model)).toEqual({ meals: "gemini:g", search: "gemini:g" });
  });

  it("uses Anthropic for everything with MODEL_PROVIDER=anthropic", async () => {
    const model = modelFromEnv({ MODEL_PROVIDER: "anthropic" }, providers);
    expect(await whoAnswers(model)).toEqual({ meals: "anthropic", search: "anthropic" });
  });

  it("searches for Official Sources with SEARCH_PROVIDER while Meals stay on MODEL_PROVIDER", async () => {
    const model = modelFromEnv({ GEMINI_API_KEY: "g", SEARCH_PROVIDER: "anthropic" }, providers);
    expect(await whoAnswers(model)).toEqual({ meals: "gemini:g", search: "anthropic" });
  });

  it("reads portions with MODEL_PROVIDER, not SEARCH_PROVIDER", async () => {
    let portionsReadBy = "";
    const model = modelFromEnv({ GEMINI_API_KEY: "g", SEARCH_PROVIDER: "anthropic" }, {
      gemini: () => ({ ...labelled("gemini"), readPortion: async () => ((portionsReadBy = "gemini"), { kind: "unclear" }) }),
      anthropic: () => ({ ...labelled("anthropic"), readPortion: async () => ((portionsReadBy = "anthropic"), { kind: "unclear" }) }),
    });
    await model.readPortion({ foodEntry: { name: "Chicken rice", quantity: "1 plate" }, reply: "half" });
    expect(portionsReadBy).toBe("gemini");
  });

  it("reads provider names in any case, with stray spaces", async () => {
    const model = modelFromEnv({ GEMINI_API_KEY: "g", MODEL_PROVIDER: " Gemini", SEARCH_PROVIDER: "Anthropic " }, providers);
    expect(await whoAnswers(model)).toEqual({ meals: "gemini:g", search: "anthropic" });
  });

  it("refuses an unknown provider", () => {
    expect(() => modelFromEnv({ MODEL_PROVIDER: "openai" }, providers)).toThrow(/Unknown MODEL_PROVIDER: openai/);
    expect(() => modelFromEnv({ GEMINI_API_KEY: "g", SEARCH_PROVIDER: "bing" }, providers)).toThrow(
      /Unknown SEARCH_PROVIDER: bing/,
    );
  });

  it("needs GEMINI_API_KEY whenever Gemini is used", () => {
    expect(() => modelFromEnv({}, providers)).toThrow(/GEMINI_API_KEY/);
    expect(() => modelFromEnv({ MODEL_PROVIDER: "anthropic", SEARCH_PROVIDER: "gemini" }, providers)).toThrow(
      /GEMINI_API_KEY/,
    );
  });
});
