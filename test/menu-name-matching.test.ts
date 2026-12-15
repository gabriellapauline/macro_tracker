import { describe, expect, it, onTestFinished } from "vitest";
import { isSameFood } from "../src/core/food-names.ts";
import { findOfficialSource, saveOfficialSource } from "../src/core/knowledge-store.ts";
import { migrate } from "../src/db/migrate.ts";
import type { FoodEntryEstimate, OfficialFacts } from "../src/core/model-port.ts";
import { createTestBot, fakeOfficialFacts, privateText, testDatabase } from "./harness.ts";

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
      url: "https://example.com/menu",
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

  it("sub-name matches a source stored under the alias spelling", async () => {
    const db = await store([["GYG", "Burrito Mild Grilled Chicken"]]);
    expect((await find(db, "GYG chicken burrito"))?.foodName).toBe("GYG Burrito Mild Grilled Chicken");
    expect((await find(db, "Guzman y Gomez chicken burrito"))?.foodName).toBe("GYG Burrito Mild Grilled Chicken");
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
    await saveOfficialSource(db, { foodName: `${GYG} Burrito Mild Grilled Chicken`, product: "Burrito Mild Grilled Chicken", serving: "1", protein: 1, carbohydrate: 1, fat: 1, calories: 17, url: "https://example.com/new", retrievedAt: new Date("2026-12-10T00:00:00Z") });
    expect((await find(db, "GYG chicken burrito"))?.calories).toBe(17);
  });
});

describe("shared-source rules hold for sub-name matches", () => {
  it("ignores another User's unshared source, but uses the viewer's own", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"]], { contributedBy: 7, shared: false });
    expect(await find(db, "GYG chicken burrito")).toBeNull();
    expect(await find(db, "GYG chicken burrito", 8)).toBeNull();
    expect((await find(db, "GYG chicken burrito", 7))?.contributedBy).toBe(7);
  });

  it("never matches a removed source", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"]]);
    await db.query(`UPDATE official_sources SET review = 'removed'`);
    expect(await find(db, "GYG chicken burrito")).toBeNull();
  });

  it("does not let a hidden source make a visible match ambiguous", async () => {
    const db = await store([[GYG, "Burrito Mild Grilled Chicken"]]);
    await saveOfficialSource(db, { foodName: `${GYG} Bowl Mild Grilled Chicken`, product: "Bowl Mild Grilled Chicken", serving: "1", protein: 1, carbohydrate: 1, fat: 1, calories: 17, url: "https://example.com/b", retrievedAt: new Date(), contributedBy: 7, shared: false });
    expect((await find(db, "GYG chicken", 8))?.product).toBe("Burrito Mild Grilled Chicken");
    expect(await find(db, "GYG chicken", 7)).toBeNull();
  });
});

describe("after a web search", () => {
  const estimate: FoodEntryEstimate = { name: "GYG chicken burrito", quantity: "1 burrito", protein: 30, carbohydrate: 60, fat: 15, calories: 500, kind: "restaurant", servings: 1 };
  const facts: OfficialFacts = { brand: GYG, product: "Burrito Mild Grilled Chicken", serving: "1 burrito", protein: 32, carbohydrate: 62, fat: 16, calories: 520, url: "https://www.guzmanygomez.com.sg/nutrition" };

  it("uses a found source with a longer menu name", async () => {
    const search = fakeOfficialFacts({ "GYG chicken burrito": facts });
    const bot = await createTestBot({ "a gyg burrito": [estimate] }, { officialFacts: search });
    const replies = await bot.handle(privateText(111, "a gyg burrito"), new Date("2026-12-04T05:00:00Z"));
    expect(replies[0]!.text).toContain("Guzman y Gomez Burrito Mild Grilled Chicken");
    expect(replies[0]!.text).toContain("520 kcal");
    expect(replies[0]!.text).toContain("guzmanygomez.com.sg");
  });
});
