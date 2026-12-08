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

    expect(replies[0]!.text).toContain("• Mystery Dish (1 large): 1p 25c 0f · 100 kcal (estimate)");
    expect(database.lookups).toEqual(["Mystery Dish", "Mystery Dish"]);
  });

  it("keeps the Meal as an Estimate when the databases fail", async () => {
    const database = fakeGovernmentDatabase({ Apple: new Error("USDA is down") });
    const bot = await createTestBot({ "an apple": [generic("Apple")] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(replies[0]!.text).toContain("• Apple (1 large): 1p 25c 0f · 100 kcal (estimate)");
  });

  it("is an Estimate when the Food's weight is unknown, since the database's facts are per 100 g", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const bot = await createTestBot({ "an apple": [generic("Apple", null)] }, { governmentDatabase: database });

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(database.lookups).toEqual([]);
    expect(replies[0]!.text).toContain("(estimate)");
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
    expect(replies[0]!.text).toContain("(estimate)");
  });

  it("keeps the Estimate when the database's facts are far from it, as with a weight or a match gone wrong", async () => {
    const database = fakeGovernmentDatabase({ Apple: [usdaApple] });
    const bot = await createTestBot(
      { "an apple": [generic("Apple", 2000)], "a real apple": [generic("Apple", 200)] },
      { governmentDatabase: database },
    );

    const replies = await bot.handle(privateText(111, "an apple"), now);
    const next = await bot.handle(privateText(222, "a real apple"), now);

    expect(replies[0]!.text).toContain("(estimate)");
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
    expect(replies[0]!.text).not.toContain("(estimate)");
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

    expect(replies[0]!.text).toContain("• Apple (1 large): 1p 25c 0f · 100 kcal (estimate)");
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
    expect(replies[0]!.text).toContain("• Apple Pie (1 large): 1p 25c 0f · 100 kcal (estimate)");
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
    expect(replies[0]!.text).toContain("(estimate)");
  });
});
