import { describe, expect, it } from "vitest";
import type { FoodEntryEstimate, OfficialFacts } from "../src/core/model-port.ts";
import { createRecordingTestBot, createTestBot, fakeOfficialFacts, privatePhoto, privateText, scriptedModel } from "./harness.ts";

const now = new Date("2026-12-04T05:00:00Z");

const BIG_MAC_URL = "https://www.mcdonalds.com.sg/nutrition/big-mac";
const bigMacFacts: OfficialFacts = {
  brand: "McDonald's",
  product: "Big Mac",
  serving: "1 burger (219 g)",
  protein: 26,
  carbohydrate: 45,
  fat: 28,
  calories: 563,
  url: BIG_MAC_URL,
};

/** The model's estimate of a Big Mac, deliberately different from the Official Source. */
function bigMac(name: string, servings = 1): FoodEntryEstimate {
  return {
    name,
    quantity: servings === 1 ? "1 burger" : `${servings} burgers`,
    protein: 20,
    carbohydrate: 40,
    fat: 20,
    calories: 500,
    kind: "restaurant",
    servings,
  };
}

describe("Official Sources from web search", () => {
  it("looks up a restaurant item's own Nutrition Facts and links the Official Source instead of an Estimate", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot({ "a big mac": [bigMac("McDonald's Big Mac")] }, { officialFacts: search });

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(search.searches).toEqual(["McDonald's Big Mac"]);
    expect(replies[0]!.text).toBe(
      [
        "Logged:",
        `• McDonald's Big Mac (1 burger): 26p 45c 28f · 563 kcal (source: ${BIG_MAC_URL})`,
        "",
        "Day total: 26p 45c 28f · 563 kcal",
      ].join("\n"),
    );
  });

  it("reuses a stored Official Source for another User, without searching again", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot({ "a big mac": [bigMac("McDonald's Big Mac")] }, { officialFacts: search });

    await bot.handle(privateText(111, "a big mac"), now);
    const replies = await bot.handle(privateText(222, "a big mac"), now);

    expect(search.searches).toEqual(["McDonald's Big Mac"]);
    expect(replies[0]!.text).toContain(`• McDonald's Big Mac (1 burger): 26p 45c 28f · 563 kcal (source: ${BIG_MAC_URL})`);
  });

  it.each([
    ["a typo", "Mcdonlad's Big Mac"],
    ["two typos in a long word", "MacDonalds Big Mac"],
    ["a missing apostrophe", "McDonalds Big Mac"],
    ["a partial name", "Big Mac"],
    ["different capitalisation", "big mac"],
  ])("matches a stored Official Source despite %s", async (_, name) => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot(
      { "a big mac": [bigMac("McDonald's Big Mac")], "the same again": [bigMac(name)] },
      { officialFacts: search },
    );

    await bot.handle(privateText(111, "a big mac"), now);
    const replies = await bot.handle(privateText(222, "the same again"), now);

    expect(search.searches).toEqual(["McDonald's Big Mac"]);
    expect(replies[0]!.text).toContain(`26p 45c 28f · 563 kcal (source: ${BIG_MAC_URL})`);
  });

  it.each([
    "McDonald's Big Breakfast",
    "McDonald's Big Mac Meal",
    "McDonald's Double Big Mac",
    "Double Big Mac",
    "Big Mac Sauce",
  ])("doesn't match a different item from the same restaurant: %s", async (name) => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts, [name]: null });
    const bot = await createTestBot(
      { "a big mac": [bigMac("McDonald's Big Mac")], "something else": [{ ...bigMac(name), quantity: "1 set" }] },
      { officialFacts: search },
    );

    await bot.handle(privateText(111, "a big mac"), now);
    const replies = await bot.handle(privateText(111, "something else"), now);

    expect(search.searches).toEqual(["McDonald's Big Mac", name]);
    expect(replies[0]!.text).toContain(`• ${name} (1 set): 20p 40c 20f · 500 kcal (⚠️ Estimate: no source found)`);
  });

  it.each([
    ["Starbucks Tall Caffe Latte", "Starbucks Venti Caffe Latte"],
    ["Starbucks Iced Caffe Latte", "Starbucks Iced Caffe Mocha"],
    ["KFC 6 pc Nuggets", "KFC 9 pc Nuggets"],
    ["Coca-Cola Lime", "Coca-Cola Lite"],
    ["Nando's Mild Chicken", "Nando's Wild Chicken"],
  ])("doesn't match a different size or variant: %s vs %s", async (stored, other) => {
    const drink = (name: string): FoodEntryEstimate => ({ ...bigMac(name), quantity: "1 cup", kind: "branded" });
    const [brand, ...rest] = stored.split(" ");
    const search = fakeOfficialFacts({
      [stored]: { ...bigMacFacts, brand: brand!, product: rest.join(" "), url: "https://www.starbucks.com.sg/menu/x" },
      [other]: null,
    });
    const bot = await createTestBot({ first: [drink(stored)], second: [drink(other)] }, { officialFacts: search });

    await bot.handle(privateText(111, "first"), now);
    const replies = await bot.handle(privateText(111, "second"), now);

    expect(search.searches).toEqual([stored, other]);
    expect(replies[0]!.text).toContain(`• ${other} (1 cup): 20p 40c 20f · 500 kcal (⚠️ Estimate: no source found)`);
  });

  it("doesn't apply a search result for a different Food, but keeps it as that Food's Official Source", async () => {
    // Searching for the meal finds only the burger's page.
    const search = fakeOfficialFacts({ "McDonald's Big Mac Meal": bigMacFacts });
    const bot = await createTestBot(
      { "a big mac meal": [{ ...bigMac("McDonald's Big Mac Meal"), quantity: "1 meal" }], "a big mac": [bigMac("Big Mac")] },
      { officialFacts: search },
    );

    const meal = await bot.handle(privateText(111, "a big mac meal"), now);
    const burger = await bot.handle(privateText(222, "a big mac"), now);

    expect(meal[0]!.text).toContain("• McDonald's Big Mac Meal (1 meal): 20p 40c 20f · 500 kcal (⚠️ Estimate: no source found)");
    expect(search.searches).toEqual(["McDonald's Big Mac Meal"]);
    expect(burger[0]!.text).toContain(`• McDonald's Big Mac (1 burger): 26p 45c 28f · 563 kcal (source: ${BIG_MAC_URL})`);
  });

  it("matches when typo'd words could pair up more than one way", async () => {
    const search = fakeOfficialFacts({ "Acme Cakes Carts": { ...bigMacFacts, brand: "Acme", product: "Cakes Carts" } });
    const bot = await createTestBot(
      { first: [bigMac("Acme Cakes Carts")], second: [bigMac("Acme Cares Cakes")] },
      { officialFacts: search },
    );

    await bot.handle(privateText(111, "first"), now);
    const replies = await bot.handle(privateText(111, "second"), now);

    expect(search.searches).toEqual(["Acme Cakes Carts"]);
    expect(replies[0]!.text).toContain("• Acme Cakes Carts (1 burger)");
  });

  it("doesn't repeat the brand when the source's product name already starts with it", async () => {
    const search = fakeOfficialFacts({ "Big Mac": { ...bigMacFacts, product: "McDonalds Big Mac" } });
    const bot = await createTestBot({ "a big mac": [bigMac("Big Mac")] }, { officialFacts: search });

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(replies[0]!.text).toContain("• McDonalds Big Mac (1 burger): 26p 45c 28f · 563 kcal (source:");
  });

  it("searches once for two spellings of the same Food in one Meal", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot(
      { "two big macs": [bigMac("McDonald's Big Mac"), bigMac("Mcdonalds Big Mac")] },
      { officialFacts: search },
    );

    const replies = await bot.handle(privateText(111, "two big macs"), now);

    expect(search.searches).toEqual(["McDonald's Big Mac"]);
    expect(replies[0]!.text).toContain("Day total: 52p 90c 56f · 1126 kcal");
  });

  it("doesn't match a brand's other variant when only the brand is named", async () => {
    const zeroSugar: OfficialFacts = {
      brand: "Coca-Cola",
      product: "Zero Sugar",
      serving: "1 can (320 ml)",
      protein: 0,
      carbohydrate: 0,
      fat: 0,
      calories: 1,
      url: "https://www.coca-cola.com/sg/en/brands/coca-cola/zero-sugar",
    };
    const drink = (name: string): FoodEntryEstimate => ({
      name,
      quantity: "1 can",
      protein: 0,
      carbohydrate: 35,
      fat: 0,
      calories: 140,
      kind: "branded",
      servings: 1,
    });
    const search = fakeOfficialFacts({ "Coca-Cola Zero Sugar": zeroSugar, "Coca-Cola": null });
    const bot = await createTestBot(
      { "a coke zero": [drink("Coca-Cola Zero Sugar")], "a coke": [drink("Coca-Cola")] },
      { officialFacts: search },
    );

    await bot.handle(privateText(111, "a coke zero"), now);
    const replies = await bot.handle(privateText(111, "a coke"), now);

    expect(search.searches).toEqual(["Coca-Cola Zero Sugar", "Coca-Cola"]);
    expect(replies[0]!.text).toContain("• Coca-Cola (1 can): 0p 35c 0f · 140 kcal (⚠️ Estimate: no source found)");
  });

  it("searches for at most 3 Foods per Meal, logging the rest as Estimates", async () => {
    const names = ["Brand A Bar", "Brand B Bar", "Brand C Bar", "Brand D Bar"];
    const search = fakeOfficialFacts(Object.fromEntries(names.map((n) => [n, null])));
    const bot = await createTestBot(
      { "four bars": names.map((name) => ({ ...bigMac(name), quantity: "1 bar", kind: "branded" as const })) },
      { officialFacts: search },
    );

    const replies = await bot.handle(privateText(111, "four bars"), now);

    expect(search.searches).toHaveLength(3);
    expect(replies[0]!.text).toContain("• Brand D Bar (1 bar): 20p 40c 20f · 500 kcal (⚠️ Estimate: no source found)");
  });

  it("never stores an Estimate: with no Official Source found, the next User's Meal searches again", async () => {
    const search = fakeOfficialFacts({ "Ah Seng Curry Puff": null });
    const curryPuff: FoodEntryEstimate = {
      name: "Ah Seng Curry Puff",
      quantity: "1 piece",
      protein: 5,
      carbohydrate: 30,
      fat: 15,
      calories: 280,
      kind: "branded",
      servings: 1,
    };
    const bot = await createTestBot({ "a curry puff": [curryPuff] }, { officialFacts: search });

    const first = await bot.handle(privateText(111, "a curry puff"), now);
    await bot.handle(privateText(222, "a curry puff"), now);

    expect(first[0]!.text).toContain("• Ah Seng Curry Puff (1 piece): 5p 30c 15f · 280 kcal (⚠️ Estimate: no source found)");
    expect(search.searches).toEqual(["Ah Seng Curry Puff", "Ah Seng Curry Puff"]);
  });

  it("doesn't look for a brand's own facts for generic Foods, only a snippet-only unofficial search", async () => {
    const search = fakeOfficialFacts({});
    const bot = await createTestBot(
      { "an apple": [{ name: "Apple", quantity: "1 medium", protein: 0, carbohydrate: 25, fat: 0, calories: 95, kind: "generic" }] },
      { officialFacts: search },
    );

    const replies = await bot.handle(privateText(111, "an apple"), now);

    expect(search.searches).toEqual([]);
    expect(search.modes).toEqual([{ name: "Apple", unofficial: "only" }]);
    expect(replies[0]!.text).toContain("• Apple (1 medium): 0p 25c 0f · 95 kcal (⚠️ Estimate: no source found)");
  });

  it("takes Calories from the Official Source, not from the Macros", async () => {
    // 26×4 + 45×4 + 28×9 = 536, but the source says 563.
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot({ "a big mac": [bigMac("McDonald's Big Mac")] }, { officialFacts: search });

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(replies[0]!.text).toContain("26p 45c 28f · 563 kcal (source:");
  });

  it("works out Calories as 4/4/9 when the Official Source doesn't give them", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": { ...bigMacFacts, calories: null } });
    const bot = await createTestBot({ "a big mac": [bigMac("McDonald's Big Mac")] }, { officialFacts: search });

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(replies[0]!.text).toContain("26p 45c 28f · 536 kcal (source:");
  });

  it("scales the Official Source's Nutrition Facts per serving to the servings eaten", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot(
      { "two big macs": [bigMac("McDonald's Big Mac", 2)], "half a big mac": [bigMac("McDonald's Big Mac", 0.5)] },
      { officialFacts: search },
    );

    const two = await bot.handle(privateText(111, "two big macs"), now);
    const half = await bot.handle(privateText(111, "half a big mac"), now);

    expect(two[0]!.text).toContain("• McDonald's Big Mac (2 burgers): 52p 90c 56f · 1126 kcal (source:");
    expect(half[0]!.text).toContain("• McDonald's Big Mac (0.5 burgers): 13p 23c 14f · 282 kcal (source:");
    expect(half[0]!.text).toContain("Day total: 65p 113c 70f · 1408 kcal");
  });

  it("searches once for a Food that appears twice in one Meal", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot(
      { "big mac and another big mac": [bigMac("McDonald's Big Mac"), bigMac("McDonald's Big Mac")] },
      { officialFacts: search },
    );

    const replies = await bot.handle(privateText(111, "big mac and another big mac"), now);

    expect(search.searches).toEqual(["McDonald's Big Mac"]);
    expect(replies[0]!.text).toContain("Day total: 52p 90c 56f · 1126 kcal");
  });

  it("logs an Estimate when the search fails", async () => {
    const bot = await createTestBot(
      { "a big mac": [bigMac("McDonald's Big Mac")] },
      {
        officialFacts: {
          searches: [], modes: [],
          find: async () => {
            throw new Error("search is down");
          },
        },
      },
    );

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(replies[0]!.text).toContain("• McDonald's Big Mac (1 burger): 20p 40c 20f · 500 kcal (⚠️ Estimate: no source found)");
  });

  it("ignores an Official Source with impossible Nutrition Facts, and doesn't store it", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": { ...bigMacFacts, fat: -28 } });
    const bot = await createTestBot({ "a big mac": [bigMac("McDonald's Big Mac")] }, { officialFacts: search });

    const first = await bot.handle(privateText(111, "a big mac"), now);
    await bot.handle(privateText(222, "a big mac"), now);

    expect(first[0]!.text).toContain("(⚠️ Estimate: no source found)");
    expect(search.searches).toHaveLength(2);
  });
});

describe("Official Sources alongside other flows", () => {
  const photo = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;

  it("keeps a photo's assumption next to the Official Source", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot(
      { "": [{ ...bigMac("McDonald's Big Mac"), assumption: "assumed 1 burger from the box" }] },
      { officialFacts: search },
    );

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain(
      `• McDonald's Big Mac (1 burger): 26p 45c 28f · 563 kcal (source: ${BIG_MAC_URL}, assumed 1 burger from the box)`,
    );
  });

  it("logs a 'yesterday' Meal backed by an Official Source on the previous Day", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const bot = await createTestBot({ "a big mac": [bigMac("McDonald's Big Mac")] }, { officialFacts: search });

    const replies = await bot.handle(privateText(111, "yesterday a big mac"), now);

    expect(replies[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:\n• McDonald's Big Mac .*\(source: /);
  });

  it("counts each search against the daily model-call limit", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const model = scriptedModel({ "a big mac": [bigMac("McDonald's Big Mac")] }, {}, search);
    const { bot, modelCalls } = await createRecordingTestBot({}, { model, modelCallsPerDay: 2 });

    await bot.handle(privateText(111, "a big mac"), now);
    const replies = await bot.handle(privateText(222, "a big mac"), now); // reuses the stored source: one call

    expect(modelCalls.map((call) => call.method)).toEqual(["splitMeal", "findOfficialFacts", "splitMeal"]);
    expect(replies[0]!.text).toContain("(source: ");
  });

  it("falls back to an Estimate, rather than refusing the Meal, when the search would pass the limit", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const model = scriptedModel({ "a big mac": [bigMac("McDonald's Big Mac")] }, {}, search);
    const { bot } = await createRecordingTestBot({}, { model, modelCallsPerDay: 1 });

    const replies = await bot.handle(privateText(111, "a big mac"), now);

    expect(search.searches).toEqual([]);
    expect(replies[0]!.text).toContain("• McDonald's Big Mac (1 burger): 20p 40c 20f · 500 kcal (⚠️ Estimate: no source found)");
  });
});

describe("a Meal refused for too many foods", () => {
  it("is refused before any search, so it costs no searches", async () => {
    const search = fakeOfficialFacts({ "McDonald's Big Mac": bigMacFacts });
    const tooMany = Array.from({ length: 51 }, (_, i) => bigMac(i === 0 ? "McDonald's Big Mac" : `Food ${i}`));
    const bot = await createTestBot({ "a feast": tooMany }, { officialFacts: search });

    const replies = await bot.handle(privateText(111, "a feast"), now);

    expect(replies[0]!.text).toMatch(/^That's too many foods/);
    expect(search.searches).toEqual([]);
  });
});
