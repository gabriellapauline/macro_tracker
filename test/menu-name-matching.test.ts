import { describe, expect, it, onTestFinished } from "vitest";
import { isSameFood } from "../src/core/food-names.ts";
import { findOfficialSource, saveOfficialSource } from "../src/core/knowledge-store.ts";
import { migrate } from "../src/db/migrate.ts";
import { KNOWN_SOURCES } from "../src/known-sources/registry.ts";
import { seedKnownSources } from "../src/known-sources/seed.ts";
import type { FoodEntryEstimate, OfficialFacts } from "../src/core/model-port.ts";
import { createRecordingTestBot, createTestBot, fakeOfficialFacts, privateText, scriptedModel, testDatabase } from "./harness.ts";

const DAILY = "The Daily Cut";
const GYG = "Guzman y Gomez";
const dailyCut = ["Brown Rice", "Roast Chicken Breast", "Charred Broccoli", "Onsen Egg", "Blackened Salmon"];
const gyg = ["Burrito Mild Grilled Chicken", "Bowl Mild Grilled Chicken", "Burrito Mild Pulled Pork"];

async function store(rows: Array<[brand: string, product: string]> = [], extra: Record<string, unknown> = {}) {
  const db = testDatabase();
  onTestFinished(() => db.close());
  await migrate(db);
  for (const [brand, product] of rows) {
    await saveOfficialSource(db, {
      foodName: `${brand} ${product}`,
      product,
      serving: "1 serving",
      protein: 20,
      carbohydrate: 30,
      fat: 10,
      calories: 310,
      // A Known Source brand's rows are the ones seeded from its page (no contributor); others come from elsewhere.
      url: KNOWN_SOURCES.find((source) => source.brand === brand)?.url ?? "https://example.com/menu",
      retrievedAt: new Date("2026-12-04T10:00:00Z"),
      ...extra,
    });
  }
  return db;
}
const menu = () => [...dailyCut.map((p): [string, string] => [DAILY, p]), ...gyg.map((p): [string, string] => [GYG, p]), ["Ya Kun", "Kopi"] as [string, string]];
const find = (db: Awaited<ReturnType<typeof store>>, name: string, viewer?: number) =>
  findOfficialSource(db, name, ["brand"], viewer, { subName: true });

describe("brand aliases", () => {
  it("treats GYG, yakun and daily cut as the brands' full names", () => {
    const food = (fullName: string, product: string) => ({ fullName, product });
    expect(isSameFood("GYG Burrito Mild Grilled Chicken", food("Guzman y Gomez Burrito Mild Grilled Chicken", "Burrito Mild Grilled Chicken"))).toBe(true);
    expect(isSameFood("yakun kopi", food("Ya Kun Kopi", "Kopi"))).toBe(true);
    expect(isSameFood("Daily Cut Onsen Egg", food("The Daily Cut Onsen Egg", "Onsen Egg"))).toBe(true);
    expect(isSameFood("dailycut Onsen Egg", food("The Daily Cut Onsen Egg", "Onsen Egg"))).toBe(true);
    expect(isSameFood("The Daily Cut Onsen Egg", food("The Daily Cut Onsen Egg", "Onsen Egg"))).toBe(true);
  });

  it("still finds a source stored under the alias spelling", async () => {
    const db = await store([["GYG", "Burrito"]]);
    expect((await findOfficialSource(db, "GYG burrito", ["brand"]))?.foodName).toBe("GYG Burrito");
    expect((await findOfficialSource(db, "Guzman y Gomez burrito", ["brand"]))?.foodName).toBe("GYG Burrito");
  });

  it("finds an exact menu name through an alias, without sub-name matching", async () => {
    const db = await store(menu());
    const found = await findOfficialSource(db, "yakun kopi", ["brand"]);
    expect(found?.foodName).toBe("Ya Kun Kopi");
  });
});

describe("unique sub-name matches within a brand", () => {
  it("matches 'GYG chicken burrito' to the one burrito with chicken", async () => {
    const db = await store(menu());
    expect((await find(db, "GYG chicken burrito"))?.foodName).toBe("Guzman y Gomez Burrito Mild Grilled Chicken");
  });

  it("matches 'The Daily Cut Chicken Breast' to the Roast Chicken Breast", async () => {
    const db = await store(menu());
    expect((await find(db, "The Daily Cut Chicken Breast"))?.foodName).toBe("The Daily Cut Roast Chicken Breast");
    expect((await find(db, "daily cut chicken breast"))?.foodName).toBe("The Daily Cut Roast Chicken Breast");
  });

  it("matches 'yakun kopi' and tolerates typos and plurals", async () => {
    const db = await store(menu());
    expect((await find(db, "yakun kopi"))?.foodName).toBe("Ya Kun Kopi");
    expect((await find(db, "GYG chiken burritos"))?.foodName).toBe("Guzman y Gomez Burrito Mild Grilled Chicken");
  });

  it("matches nothing when two or more products qualify", async () => {
    const db = await store(menu());
    expect(await find(db, "GYG chicken")).toBeNull();
    expect(await find(db, "GYG mild")).toBeNull();
  });

  it("matches nothing for the brand alone", async () => {
    const db = await store(menu());
    expect(await find(db, "GYG")).toBeNull();
  });

  it("never matches across brands", async () => {
    const db = await store(menu());
    expect(await find(db, "McDonald's Chicken")).toBeNull();
    expect(await find(db, "McDonald's Chicken Burrito")).toBeNull();
    expect(await find(db, "Daily Cut Burrito")).toBeNull();
    expect(await find(db, "chicken burrito")).toBeNull();
  });

  it("does not match when a word is not in the product", async () => {
    const db = await store(menu());
    expect(await find(db, "GYG chicken burrito extra cheese")).toBeNull();
  });

  it("is off unless asked for, so exact lookups stay exact", async () => {
    const db = await store(menu());
    expect(await findOfficialSource(db, "GYG chicken burrito", ["brand"])).toBeNull();
  });

  it("never applies to government sources or label photos", async () => {
    const db = await store();
    await saveOfficialSource(db, { kind: "hpb", foodName: "Guzman y Gomez Burrito Mild Grilled Chicken", product: "Burrito Mild Grilled Chicken", serving: "100 g", basis: "per_100", protein: 1, carbohydrate: 1, fat: 1, calories: 17, url: null, retrievedAt: new Date() });
    await saveOfficialSource(db, { kind: "label_photo", foodName: "Guzman y Gomez Burrito Mild Grilled Chicken", product: "Burrito Mild Grilled Chicken", serving: "1", protein: 1, carbohydrate: 1, fat: 1, calories: 17, url: null, retrievedAt: new Date() });
    expect(await findOfficialSource(db, "GYG chicken burrito", ["hpb", "usda"], undefined, { subName: true })).toBeNull();
    expect(await find(db, "GYG chicken burrito")).toBeNull();
    expect(await findOfficialSource(db, "GYG chicken burrito", ["brand", "label_photo"], undefined, { subName: true })).toBeNull();
  });

  it("prefers the mild default over a spicy variant, and nothing else", async () => {
    const db = await store([...menu(), [GYG, "Burrito Spicy Grilled Chicken"]]);
    expect((await find(db, "GYG chicken burrito"))?.product).toBe("Burrito Mild Grilled Chicken");
    expect((await find(db, "GYG spicy chicken burrito"))?.product).toBe("Burrito Spicy Grilled Chicken");
    expect(await find(db, "GYG chicken")).toBeNull();
  });

  it("picks the newest source when one product has been stored twice", async () => {
    const db = await store(menu());
    await saveOfficialSource(db, { foodName: `${GYG} Burrito Mild Grilled Chicken`, product: "Burrito Mild Grilled Chicken", serving: "1", protein: 1, carbohydrate: 1, fat: 1, calories: 17, url: KNOWN_SOURCES.find((source) => source.brand === GYG)!.url, retrievedAt: new Date("2026-12-10T00:00:00Z") });
    expect((await find(db, "GYG chicken burrito"))?.calories).toBe(17);
  });
});

describe("only a Known Source's own seeded rows count", () => {
  it("ignores a User's contribution under a Known Source brand, even when shared", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"]], { contributedBy: 7, shared: true });
    expect(await find(db, "GYG chicken burrito", 7)).toBeNull();
  });

  it("ignores a row that is not from the brand's registered page", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"]], { url: "https://example.com/other" });
    expect(await find(db, "GYG chicken burrito")).toBeNull();
  });

  it("ignores an unshared seeded row, as an exact match does", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"]], { shared: false });
    expect(await find(db, "GYG chicken burrito")).toBeNull();
  });

  it("applies no sub-name matching to a brand that is not a Known Source", async () => {
    const db = await store([["Quest", "Chocolate Chip Cookie Dough Protein Bar"]]);
    expect(await find(db, "Quest chocolate chip cookie dough")).toBeNull();
    expect((await find(db, "Quest Chocolate Chip Cookie Dough Protein Bar"))?.product).toBe("Chocolate Chip Cookie Dough Protein Bar");
  });

  it("never matches a removed source, and a removed one does not make a match ambiguous", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"], [GYG, "Bowl Mild Grilled Chicken"]]);
    await db.query(`UPDATE official_sources SET review = 'removed' WHERE food_name LIKE '%Bowl%'`);
    expect((await find(db, "GYG chicken"))?.product).toBe("Burrito Mild Grilled Chicken");
    await db.query(`UPDATE official_sources SET review = 'removed'`);
    expect(await find(db, "GYG chicken burrito")).toBeNull();
  });
});

describe("the real Known Sources snapshot, seeded as at startup", () => {
  async function seeded() {
    const db = testDatabase();
    onTestFinished(() => db.close());
    await migrate(db);
    await seedKnownSources(db);
    return db;
  }
  const lookup = async (db: Awaited<ReturnType<typeof seeded>>, name: string) => (await find(db, name))?.foodName ?? null;

  it("matches GYG's names to the mild grilled chicken burrito", async () => {
    const db = await seeded();
    expect(await lookup(db, "Guzman y Gomez Chicken Burrito")).toBe("Guzman y Gomez Burrito Mild Grilled Chicken");
    expect(await lookup(db, "GYG chicken burrito")).toBe("Guzman y Gomez Burrito Mild Grilled Chicken");
  });

  it("matches nothing for 'GYG chicken', which fits many dishes", async () => {
    expect(await lookup(await seeded(), "GYG chicken")).toBeNull();
  });

  it("matches Daily Cut names", async () => {
    const db = await seeded();
    expect(await lookup(db, "The Daily Cut Chicken Breast")).toBe("The Daily Cut Roast Chicken Breast");
    expect(await lookup(db, "The Daily Cut Brown Rice")).toBe("The Daily Cut Brown Rice");
    // The real menu has two chicken dishes (Roast Chicken Breast, Rosemary-Garlic Chicken Leg), so this is ambiguous.
    expect(await lookup(db, "The Daily Cut Chicken")).toBeNull();
  });

  it("reads a plain Ya Kun drink as the hot 8 oz one, and coffee as kopi", async () => {
    const db = await seeded();
    for (const name of ["yakun kopi", "Ya Kun Coffee", "ya kun kopi"]) expect(await lookup(db, name)).toBe("Ya Kun Kopi");
    expect(await lookup(db, "yakun kopi o")).toBe("Ya Kun Kopi O");
    expect(await lookup(db, "Ya Kun Iced Kopi")).toBe("Ya Kun Iced Kopi");
    expect(await lookup(db, "Ya Kun Tea")).toBe("Ya Kun Teh");
    expect(await lookup(db, "Ya Kun Iced Tea")).toBe("Ya Kun Iced Teh");
  });

  it("answers the sizes only when asked for", async () => {
    const db = await seeded();
    expect(await lookup(db, "Ya Kun Kopi 12 oz")).toBe("Ya Kun Kopi 12 oz");
    expect(await lookup(db, "yakun coffee canister")).toBe("Ya Kun Kopi Canister");
  });

  it("matches nothing for a Ya Kun item not on the page", async () => {
    expect(await lookup(await seeded(), "Ya Kun Kaya Toast Set")).toBeNull();
  });

  it("never matches another chain's name to these brands", async () => {
    const db = await seeded();
    for (const name of ["McDonald's Chicken", "McDonald's Chicken Burrito", "McDonald's Brown Rice"]) expect(await lookup(db, name)).toBeNull();
  });
});

describe("variant words lose a tie unless the name asks for them", () => {
  it("prefers the plain item over iced, sized, canister and mini variants", async () => {
    const db = await store([
      ["Ya Kun", "Iced Kopi 22 oz"], ["Ya Kun", "Kopi 12 oz"], ["Ya Kun", "Kopi 8 oz"], ["Ya Kun", "Kopi Canister"],
      [GYG, "Burrito Mild Grilled Chicken"], [GYG, "Mini Burrito Mild Grilled Chicken"], [GYG, "Cali Burrito Mild Grilled Chicken"], [GYG, "Breakfast Burrito Mild Grilled Chicken"],
    ]);
    expect((await find(db, "GYG brekfast chicken burrito"))?.foodName).toBe("Guzman y Gomez Breakfast Burrito Mild Grilled Chicken");
    expect((await find(db, "yakun kopi"))?.foodName).toBe("Ya Kun Kopi 8 oz");
    expect((await find(db, "yakun kopi 12 oz"))?.foodName).toBe("Ya Kun Kopi 12 oz");
    expect((await find(db, "yakun iced kopi"))?.foodName).toBe("Ya Kun Iced Kopi 22 oz");
    expect((await find(db, "GYG chicken burrito"))?.foodName).toBe("Guzman y Gomez Burrito Mild Grilled Chicken");
    expect((await find(db, "GYG mini chicken burrito"))?.foodName).toBe("Guzman y Gomez Mini Burrito Mild Grilled Chicken");
    expect((await find(db, "GYG minni chicken burrito"))).toBeNull(); // 4-letter words allow no typo
  });

  it("stays ambiguous when two sized variants are all that is left", async () => {
    const db = await store([["Ya Kun", "Iced Kopi 12 oz"], ["Ya Kun", "Iced Kopi 22 oz"]]);
    expect(await find(db, "yakun iced kopi")).toBeNull();
  });
});

describe("Known Source brands skip the web search", () => {
  const kayaToast: FoodEntryEstimate = { name: "Ya Kun Kaya Toast Set", quantity: "1 set", protein: 8, carbohydrate: 40, fat: 12, calories: 300, kind: "restaurant", servings: 1 };
  const burrito: FoodEntryEstimate = { name: "GYG chicken burrito", quantity: "1 burrito", protein: 30, carbohydrate: 60, fat: 15, calories: 500, kind: "restaurant", servings: 1 };
  const facts: OfficialFacts = { brand: GYG, product: "Burrito Mild Grilled Chicken", serving: "1 burrito", protein: 32, carbohydrate: 62, fat: 16, calories: 520, url: "https://example.com/web" };

  it("keeps an item missing from the brand's page an Estimate, with no search", async () => {
    const search = fakeOfficialFacts({});
    const bot = await createTestBot({ "kaya toast set": [kayaToast] }, { officialFacts: search });
    const replies = await bot.handle(privateText(111, "kaya toast set"), new Date("2026-12-04T05:00:00Z"));
    expect(replies[0]!.text).not.toContain("source:");
    expect(search.searches).toEqual([]);
  });

  it("uses the seeded row for a short name, not a web result", async () => {
    const search = fakeOfficialFacts({ "GYG chicken burrito": facts });
    const { bot, db } = await createRecordingTestBot({ "a gyg burrito": [burrito] }, { model: scriptedModel({ "a gyg burrito": [burrito] }, {}, search) });
    await seedKnownSources(db);
    const replies = await bot.handle(privateText(111, "a gyg burrito"), new Date("2026-12-04T05:00:00Z"));
    expect(replies[0]!.text).toContain("Guzman y Gomez Burrito Mild Grilled Chicken");
    expect(replies[0]!.text).not.toContain("example.com/web");
    expect(search.searches).toEqual([]);
  });

  it("still searches for other chains", async () => {
    const mc: FoodEntryEstimate = { ...burrito, name: "McDonald's Chicken Burrito" };
    const search = fakeOfficialFacts({ "McDonald's Chicken Burrito": null });
    const bot = await createTestBot({ "mc burrito": [mc] }, { officialFacts: search });
    await bot.handle(privateText(111, "mc burrito"), new Date("2026-12-04T05:00:00Z"));
    expect(search.searches).toEqual(["McDonald's Chicken Burrito"]);
  });
});
