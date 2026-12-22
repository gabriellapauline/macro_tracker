import { describe, expect, it } from "vitest";
import type { GovernmentFacts } from "../src/core/government-database-port.ts";
import type { FoodEntryEstimate } from "../src/core/model-port.ts";
import { createRecordingTestBot, createTestBot, fakeGovernmentDatabase, fakeOfficialFacts, privateText } from "./harness.ts";

const now = new Date("2026-12-04T05:00:00Z");

const USDA_URL = "https://fdc.nal.usda.gov/food-details/171688/nutrients";
const HPB_URL = "https://pphtpc.hpb.gov.sg/web/sgfoodid/tools/food-search?food=apple";

/** Per 100 g, chosen so 200 g comes to whole numbers. */
const usdaApple: GovernmentFacts = {
  database: "usda",
  description: "Apples, raw, with skin",
  protein: 1,
  carbohydrate: 14,
  fat: 0.5,
  calories: 52,
  url: USDA_URL,
};
const hpbApple: GovernmentFacts = {
  database: "hpb",
  description: "Apple, red, with skin",
  protein: 2,
  carbohydrate: 15,
  fat: 1,
  calories: 80,
  url: HPB_URL,
};

/** The model's estimate of a generic Food, deliberately different from the databases. */
function generic(name: string, grams: number | null = 200): FoodEntryEstimate {
  return { name, quantity: "1 large", protein: 1, carbohydrate: 25, fat: 0, calories: 100, kind: "generic", servings: 1, grams };
}

describe("Official Sources from government databases", () => {
  it("backs a generic Food with the USDA entry, scaled to its weight, and links the entry", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const search = fakeOfficialFacts({});
    const bot = await createTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database, officialFacts: search });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(search.searches).toEqual([]);
    expect(replies[0]!.text).toBe(
      ["Logged:", `• Apple (1 large): 2p 28c 1f · 104 kcal (source: ${USDA_URL})`, "", "Day total: 2p 28c 1f · 104 kcal"].join(
        "\n",
      ),
    );
  });

  it("prefers HPB over USDA when both have the Food", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple, hpbApple] });
    const bot = await createTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).toContain(`• Apple (1 large): 4p 30c 2f · 160 kcal (source: ${HPB_URL})`);
  });

  it("works out Calories as 4/4/9 when the database gives none", async () => {
    const database = fakeGovernmentDatabase({ Apple: [{ ...usdaApple, calories: null }] });
    const bot = await createTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).toContain(`• Apple (1 large): 2p 28c 1f · 129 kcal (source: ${USDA_URL})`);
  });

  it("reuses the stored Official Source for the same Food, even for another User", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple], Apples: [] });
    const bot = await createTestBot(
      { "an apple": [generic("Apple")], "the same apple": [generic("apple", 100)] },
      { governmentDatabase: database },
    );

    await bot.handle(privateText(111, "an apple"), now);
    const replies = await bot.handle(privateText(222, "the same apple"), now);

    expect(database.lookups).toEqual(["Apple"]);
    expect(replies[0]!.text).toContain(`• apple (1 large): 1p 14c 1f · 52 kcal (source: ${USDA_URL})`);
  });

  it("leaves an Estimate when no database has the Food, and looks again next time", async () => {
    const database = fakeGovernmentDatabase({});
    const bot = await createTestBot(
      { "a mystery": [generic("Mystery Dish")], "again": [generic("Mystery Dish")] },
      { governmentDatabase: database },
    );

    const replies = await bot.handle(privateText(111, "a mystery"), now);
    await bot.handle(privateText(111, "again"), now);

    expect(replies[0]!.text).toContain("• Mystery Dish (1 large): 1p 25c 0f · 100 kcal (⚠️ Estimate: no source found)");
    expect(database.lookups).toEqual(["Mystery Dish", "Mystery Dish"]);
  });

  it("keeps the Meal as an Estimate when the databases fail", async () => {
    const database = fakeGovernmentDatabase({ Apple: new Error("USDA is down") });
    const bot = await createTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).toContain("• Apple (1 large): 1p 25c 0f · 100 kcal (⚠️ Estimate: no source found)");
  });

  it("looks up only generic Foods, not branded or restaurant ones", async () => {
    const database = fakeGovernmentDatabase({ "McDonald's Big Mac": [usdaApple] });
    const search = fakeOfficialFacts({ "McDonald's Big Mac": null });
    const bot = await createTestBot(
      { "a big mac": [{ ...generic("McDonald's Big Mac"), kind: "restaurant" }] },
      { governmentDatabase: database, officialFacts: search },
    );

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(database.lookups).toEqual([]);
    expect(replies[0]!.text).toContain("(⚠️ Estimate: no source found)");
  });

  it("keeps the Estimate when the database's facts are far from it, as with a weight or a match gone wrong", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const bot = await createTestBot(
      { "an apple": [generic("Apple", 2000)], "a real apple": [generic("Apple", 200)] },
      { governmentDatabase: database },
    );

    const replies = await bot.handle(privateText(111, "an apple"), now);
    const next = await bot.handle(privateText(222, "a real apple"), now);

    expect(replies[0]!.text).toContain("(⚠️ Estimate: no source found)");
    // The bad match for the first Meal wasn't stored for everyone: the next Meal looked up again.
    expect(database.lookups).toEqual(["Apple", "Apple"]);
    expect(next[0]!.text).toContain(`(source: ${USDA_URL})`);
  });

  it("looks up at most 10 Foods of a Meal, since every User shares the key's rate limit", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `Food${String.fromCharCode(97 + i)}${String.fromCharCode(113 + i)}`);
    const database = fakeGovernmentDatabase({});
    const bot = await createTestBot({ lunch: names.map((name) => generic(name)) }, { governmentDatabase: database });

    await bot.handle(privateText(111, "lunch"), now);

    expect(database.lookups).toHaveLength(10);
  });

  it("doesn't count Foods already stored toward the cap on lookups", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `Food${String.fromCharCode(97 + i)}${String.fromCharCode(113 + i)}`);
    const database = fakeGovernmentDatabase(Object.fromEntries(names.map((name) => [name, [usdaApple]])));
    const bot = await createTestBot(
      { first: names.slice(0, 10).map((name) => generic(name, 200)), second: names.map((name) => generic(name, 200)) },
      { governmentDatabase: database },
    );

    await bot.handle(privateText(111, "first"), now);
    const replies = await bot.handle(privateText(111, "second"), now);

    expect(database.lookups).toHaveLength(12);
    expect(replies[0]!.text).not.toContain("(⚠️ Estimate: no source found)");
  });

  it("makes no model call beyond splitting the Meal", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const { bot, modelCalls } = await createRecordingTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database });

    await bot.handle(privateText(111, "an apple"), now);

    expect(modelCalls.map((call) => call.method)).toEqual(["splitMeal"]);
  });

  it("logs Estimates when no government database is configured", async () => {
    const bot = await createTestBot({ "an apple": [generic("Apple")] });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).toContain("• Apple (1 large): 1p 25c 0f · 100 kcal (⚠️ Estimate: no source found)");
  });

  it("does not pass off a stored Official Source for a different Food", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple], "Apple Pie": [] });
    const bot = await createTestBot(
      { "an apple": [generic("Apple")], "a pie": [generic("Apple Pie")] },
      { governmentDatabase: database },
    );

    await bot.handle(privateText(111, "an apple"), now);
    const replies = await bot.handle(privateText(111, "a pie"), now);

    expect(database.lookups).toEqual(["Apple", "Apple Pie"]);
    expect(replies[0]!.text).toContain("• Apple Pie (1 large): 1p 25c 0f · 100 kcal (⚠️ Estimate: no source found)");
  });

  it("reuses the stored Official Source when the same Food is named in plural", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const bot = await createTestBot(
      { "an apple": [generic("Apple")], "apples": [generic("Apples", 100)] },
      { governmentDatabase: database },
    );

    await bot.handle(privateText(111, "an apple"), now);
    const replies = await bot.handle(privateText(111, "apples"), now);

    expect(database.lookups).toEqual(["Apple"]);
    expect(replies[0]!.text).toContain(`(source: ${USDA_URL})`);
  });

  it("looks a Food up once when a Meal names it in singular and plural", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple], Apples: [usdaApple] });
    const bot = await createTestBot({ lunch: [generic("Apple", 100), generic("Apples", 100)] }, { governmentDatabase: database });

    await bot.handle(privateText(111, "lunch"), now);

    expect(database.lookups).toHaveLength(1);
  });

  it("does not reuse a stored Official Source for a Food whose name differs by a typo, since that is another Food", async () => {
    const roast = { ...usdaApple, description: "Roast" };
    const database = fakeGovernmentDatabase({ Roast: [roast], Toast: [] });
    const bot = await createTestBot(
      { "a roast": [generic("Roast")], "a toast": [generic("Toast")] },
      { governmentDatabase: database },
    );

    await bot.handle(privateText(111, "a roast"), now);
    const replies = await bot.handle(privateText(111, "a toast"), now);

    expect(database.lookups).toEqual(["Roast", "Toast"]);
    expect(replies[0]!.text).toContain("(⚠️ Estimate: no source found)");
  });
});

/** USDA's only boiled egg, per 100 g. */
const usdaHardBoiledEgg: GovernmentFacts = {
  database: "usda",
  description: "Egg, whole, cooked, hard-boiled",
  protein: 12.6,
  carbohydrate: 1.1,
  fat: 10.6,
  calories: 155,
  url: "https://fdc.nal.usda.gov/food-details/173424/nutrients",
  nearMatch: true,
};
const EGG_URL = usdaHardBoiledEgg.url;

/** Two eggs as the model estimates them. */
function eggs(name: string, extra: Partial<FoodEntryEstimate> = {}): FoodEntryEstimate {
  return {
    name,
    quantity: "2 large",
    protein: 12,
    carbohydrate: 1,
    fat: 10,
    calories: 156,
    kind: "generic",
    servings: 2,
    grams: 100,
    ...extra,
  };
}

describe("near matches and Foods without a weight", () => {
  it.each(["Soft Boiled Egg", "Half-Boiled Egg", "Kampung Egg"])(
    "backs %s with the near USDA entry and names that entry in the reply",
    async (name) => {
      const database = fakeGovernmentDatabase({ [name]: [usdaHardBoiledEgg] });
      const bot = await createTestBot({ "2 eggs": [eggs(name)] }, { governmentDatabase: database });

      const replies = await bot.handle(privateText(111, "2 eggs"), now);

      expect(replies[0]!.text).toContain(`(source: ${EGG_URL}, 🇺🇸 USDA: Egg, whole, cooked, hard-boiled)`);
      expect(replies[0]!.text).not.toContain("(⚠️ Estimate: no source found)");
    },
  );

  it("names the entry again when a stored near match backs another User's Food", async () => {
    const database = fakeGovernmentDatabase({ "Soft Boiled Egg": [usdaHardBoiledEgg] });
    const bot = await createTestBot({ one: [eggs("Soft Boiled Egg")], two: [eggs("soft boiled eggs")] }, { governmentDatabase: database });

    await bot.handle(privateText(111, "one"), now);
    const replies = await bot.handle(privateText(222, "two"), now);

    expect(database.lookups).toEqual(["Soft Boiled Egg"]);
    expect(replies[0]!.text).toContain("🇺🇸 USDA: Egg, whole, cooked, hard-boiled");
  });

  it("does not name the entry of an exact match", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const bot = await createTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).not.toContain("USDA:");
  });

  it("rejects a near match whose Calories aren't credible against the Estimate", async () => {
    const database = fakeGovernmentDatabase({ "Soft Boiled Egg": [usdaHardBoiledEgg] });
    const bot = await createTestBot({ "2 eggs": [eggs("Soft Boiled Egg", { calories: 20, protein: 1, fat: 1 })] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "2 eggs"), now);

    expect(replies[0]!.text).toContain("(⚠️ Estimate: no source found)");
  });

  it("scales a Food with no grams by the entry's common portion times the quantity", async () => {
    const withPortion = { ...usdaHardBoiledEgg, nearMatch: undefined, portion: { grams: 50, label: "large" } };
    const database = fakeGovernmentDatabase({ Eggs: [withPortion] });
    const bot = await createTestBot({ "2 eggs": [eggs("Eggs", { grams: null })] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "2 eggs"), now);

    // 2 x 50 g at 155 kcal per 100 g.
    expect(replies[0]!.text).toContain("• Eggs (2 large): 13p 1c 11f · 155 kcal");
    expect(replies[0]!.text).toContain("⚖️ 2 × 1 large = 50 g");
    expect(replies[0]!.text).toContain(`source: ${EGG_URL}`);
  });

  it("keeps the portion with the stored Official Source, so another User's lookup needs no call", async () => {
    const withPortion = { ...usdaHardBoiledEgg, nearMatch: undefined, portion: { grams: 50, label: "large" } };
    const database = fakeGovernmentDatabase({ Egg: [withPortion] });
    const bot = await createTestBot(
      { one: [eggs("Egg", { grams: null, servings: 1, quantity: "1 large" })], two: [eggs("Eggs", { grams: null, servings: 3, quantity: "3" })] },
      { governmentDatabase: database },
    );

    await bot.handle(privateText(111, "one"), now);
    const replies = await bot.handle(privateText(222, "two"), now);

    expect(database.lookups).toEqual(["Egg"]);
    expect(replies[0]!.text).toContain("⚖️ 3 × 1 large = 50 g");
    expect(replies[0]!.text).toMatch(/23[23] kcal/); // 150 g
  });

  it("falls back to 1 serving at the model's typical weight, and shows it as the assumption", async () => {
    const database = fakeGovernmentDatabase({ Egg: [{ ...usdaHardBoiledEgg, nearMatch: undefined }] });
    const bot = await createTestBot(
      { egg: [eggs("Egg", { grams: null, servings: 1, quantity: "1", typicalServingGrams: 60, calories: 90 })] },
      { governmentDatabase: database },
    );

    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies[0]!.text).toContain("• Egg (1): 8p 1c 6f · 93 kcal");
    expect(replies[0]!.text).toContain("⚖️ assumed 1 serving = 60 g");
  });

  it("multiplies a typical serving by the number of servings", async () => {
    const database = fakeGovernmentDatabase({ Egg: [{ ...usdaHardBoiledEgg, nearMatch: undefined }] });
    const bot = await createTestBot(
      { egg: [eggs("Egg", { grams: null, typicalServingGrams: 50 })] },
      { governmentDatabase: database },
    );

    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies[0]!.text).toContain("⚖️ assumed 1 serving = 50 g × 2");
    expect(replies[0]!.text).toContain("155 kcal");
  });

  it("leaves an Estimate when there is neither a grams weight, a portion nor a typical weight", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const bot = await createTestBot({ "an apple": [generic("Apple", null)] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).toContain("(⚠️ Estimate: no source found)");
  });

  it("checks the Calories of a weight worked out from a portion too", async () => {
    const withPortion = { ...usdaHardBoiledEgg, nearMatch: undefined, portion: { grams: 500, label: "large" } };
    const database = fakeGovernmentDatabase({ Eggs: [withPortion] });
    const bot = await createTestBot({ "2 eggs": [eggs("Eggs", { grams: null })] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "2 eggs"), now);

    expect(replies[0]!.text).toContain("(⚠️ Estimate: no source found)");
  });

  it("still makes no model call beyond splitting the Meal", async () => {
    const database = fakeGovernmentDatabase({ Egg: [usdaHardBoiledEgg] });
    const { bot, modelCalls } = await createRecordingTestBot({ egg: [eggs("Egg", { grams: null, typicalServingGrams: 50 })] }, { governmentDatabase: database });

    await bot.handle(privateText(111, "egg"), now);

    expect(modelCalls.map((call) => call.method)).toEqual(["splitMeal"]);
  });
});
