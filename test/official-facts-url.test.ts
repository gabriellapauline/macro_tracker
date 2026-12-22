import { describe, expect, it } from "vitest";
import { sameSite, toOfficialFacts, withCitations } from "../src/model/official-facts.ts";

/** The model providers share this check: an Official Source's URL must come from the search results. */
describe("accepting an Official Source's URL", () => {
  const facts = {
    brand: "McDonald's",
    product: "Big Mac",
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

  it("rejects third-party nutrition sites even when the search returned them", () => {
    const url = "https://www.myfitnesspal.com/food/calories/big-mac-123";

    expect(toOfficialFacts({ facts: { ...facts, url } }, [url])).toBeNull();
    expect(toOfficialFacts({ facts: { ...facts, url: "https://fatsecret.com.sg/x" } }, ["https://fatsecret.com.sg/x"])).toBeNull();
  });

  it("returns nothing when the model found nothing", () => {
    expect(toOfficialFacts({ facts: null }, searched)).toBeNull();
  });
});

describe("withCitations", () => {
  it("lists the searched pages credited for each claim after the notes", () => {
    const notes = withCitations("A Big Mac has 563 kcal.", [
      { text: "A Big Mac has 563 kcal.", citations: [2, 3] },
      { text: "", citations: [1] },
      { text: "Uncited claim", citations: [] },
    ]);
    expect(notes).toBe(
      'A Big Mac has 563 kcal.\n\nWhich searched pages support each claim:\n- "A Big Mac has 563 kcal." [2, 3]',
    );
  });

  it("cuts a long or multi-line claim to one line of 200 characters", () => {
    const claim = `Big Mac:\n${"protein 26 g, ".repeat(30)}`;
    const line = withCitations("Notes.", [{ text: claim, citations: [1] }]).split("\n").at(-1) ?? "";
    expect(line).toMatch(/^- "Big Mac: protein 26 g, .*…" \[1\]$/);
    expect(line.length).toBeLessThanOrEqual(200 + '- "" [1]'.length);
  });

  it("leaves notes without citations as they are", () => {
    expect(withCitations("No facts found.", [])).toBe("No facts found.");
  });
});

describe("telling whether two URLs are on the same site", () => {
  it("counts a brand's subdomains, with or without a country suffix, as one site", () => {
    expect(sameSite("https://app.yakun.com/a", "https://cdn.yakun.com/b.pdf")).toBe(true);
    expect(sameSite("https://www.mcdonalds.com.sg/a", "https://assets.mcdonalds.com.sg/b.pdf")).toBe(true);
    expect(sameSite("https://yakun.com/a", "https://evil.example/b")).toBe(false);
    expect(sameSite("https://yakun.com.sg/a", "https://other.com.sg/b")).toBe(false);
  });

  it("doesn't join strangers on a shared host or IP address", () => {
    expect(sameSite("https://brand.github.io/a", "https://attacker.github.io/b")).toBe(false);
    expect(sameSite("https://brand.github.io/a", "https://brand.github.io/b")).toBe(true);
    expect(sameSite("https://yakun.com.sg./a", "https://app.yakun.com.sg/b")).toBe(true);
    expect(sameSite("https://a.or.jp/a", "https://b.or.jp/b")).toBe(false);
    expect(sameSite("https://brand.me.uk/a", "https://evil.me.uk/b")).toBe(false);
    expect(sameSite("https://10.1.2.3/a", "https://203.0.2.3/b")).toBe(false);
  });
});
