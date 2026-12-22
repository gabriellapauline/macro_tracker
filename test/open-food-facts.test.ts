import { describe, expect, it } from "vitest";
import { createOpenFoodFacts } from "../src/open-food-facts/open-food-facts.ts";

const respond = (products: unknown[], init: { ok?: boolean } = {}) => {
  const requests: { url: URL; headers: Record<string, string> }[] = [];
  const fetch = (async (url: URL, options: { headers: Record<string, string> }) => {
    requests.push({ url, headers: options.headers });
    return { ok: init.ok ?? true, status: init.ok === false ? 503 : 200, json: async () => ({ products }) };
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests };
};
const milo = {
  code: "9556001234567",
  product_name: "Milo Cereal",
  brands: "Nestle, Nestle Singapore",
  serving_quantity: 30,
  nutriments: { proteins_100g: 10, carbohydrates_100g: 70, fat_100g: 6.67, "energy-kcal_100g": 400 },
};

describe("Open Food Facts", () => {
  it("turns a product into per serving facts when the entry says what a serving weighs", async () => {
    const { fetch, requests } = respond([milo]);
    const found = await createOpenFoodFacts({ fetch }).lookUp({ name: "Nestle Milo Cereal" });
    expect(found).toEqual({
      brand: "Nestle",
      product: "Milo Cereal",
      serving: "1 serving (30 g)",
      basis: "serving",
      servingSize: { amount: 30, unit: "g" },
      protein: 3,
      carbohydrate: 21,
      fat: 2,
      calories: 120,
      url: "https://world.openfoodfacts.org/product/9556001234567",
    });
    expect(requests[0]!.url.searchParams.get("search_terms")).toBe("Nestle Milo Cereal");
    expect(requests[0]!.headers["User-Agent"]).toBe("macro-tracker-bot/1.0");
  });

  it("keeps per 100 g facts when the entry has no serving weight", async () => {
    const { fetch } = respond([{ ...milo, serving_quantity: undefined }]);
    const found = await createOpenFoodFacts({ fetch }).lookUp({ name: "Nestle Milo Cereal" });
    expect(found).toMatchObject({ basis: "per_100", serving: "100 g", servingSize: null, protein: 10, calories: 400 });
  });

  it("skips a product that isn't the Food asked for, one without all three Macros, and one without a plain numeric code", async () => {
    const { fetch } = respond([
      { ...milo, product_name: "Milo Cereal Bar Chocolate" },
      { ...milo, nutriments: { proteins_100g: 10, "energy-kcal_100g": 400 } },
      { ...milo, code: "../../evil" },
    ]);
    expect(await createOpenFoodFacts({ fetch }).lookUp({ name: "Nestle Milo Cereal" })).toBeNull();
  });

  it("fails the lookup when the service is down, for the caller to treat as no match", async () => {
    const { fetch } = respond([], { ok: false });
    await expect(createOpenFoodFacts({ fetch }).lookUp({ name: "Milo" })).rejects.toThrow(/503/);
  });
});
