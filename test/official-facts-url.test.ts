import { describe, expect, it } from "vitest";
import { toOfficialFacts } from "../src/model/official-facts.ts";

/** The model providers share this check: an Official Source's URL must come from the search results. */
describe("accepting an Official Source's URL", () => {
  const facts = {
    foodName: "McDonald's Big Mac",
    serving: "1 burger",
    protein: 26,
    carbohydrate: 45,
    fat: 28,
    calories: 563,
  };
  const searched = ["https://www.mcdonalds.com.sg/nutrition/big-mac/", "https://example.com/other"];

  it("accepts a URL the search returned, giving it as the search did", () => {
    const result = toOfficialFacts({ facts: { ...facts, url: "https://WWW.mcdonalds.com.sg/nutrition/big-mac#table" } }, searched);

    expect(result?.url).toBe("https://www.mcdonalds.com.sg/nutrition/big-mac/");
  });

  it("rejects a URL the model wrote itself", () => {
    expect(toOfficialFacts({ facts: { ...facts, url: "https://www.mcdonalds.com.sg/nutrition" } }, searched)).toBeNull();
    expect(toOfficialFacts({ facts: { ...facts, url: "not a url" } }, searched)).toBeNull();
    expect(toOfficialFacts({ facts: { ...facts, url: "javascript:alert(1)" } }, ["javascript:alert(1)"])).toBeNull();
  });

  it("returns nothing when the model found nothing", () => {
    expect(toOfficialFacts({ facts: null }, searched)).toBeNull();
  });
});
