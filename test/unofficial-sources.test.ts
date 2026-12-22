import { describe, expect, it } from "vitest";
import type { GovernmentFacts } from "../src/core/government-database-port.ts";
import type { FoodEntryEstimate, OfficialFacts } from "../src/core/model-port.ts";
import type { PackagedFoodFacts } from "../src/core/packaged-food-port.ts";
import { seedKnownSources } from "../src/known-sources/seed.ts";
import {
  buttonTap,
  createRecordingTestBot,
  fakeGovernmentDatabase,
  fakeOfficialFacts,
  fakePackagedFoods,
  privateText,
  scriptedModel,
} from "./harness.ts";

const NOW = new Date("2026-12-22T05:00:00Z");
const OWNER = 1;
const ALICE = 111;
const BOB = 222;

const FATSECRET = "https://www.fatsecret.com.sg/calories-nutrition/generic/chicken-rice";
const OFFICIAL = "https://www.mcdonalds.com.sg/nutrition/big-mac";

/** The model's Estimate of a hawker dish: no brand, so no brand's own facts to search for. */
const chickenRice: FoodEntryEstimate = {
  name: "chicken rice",
  quantity: "1 plate",
  protein: 25,
  carbohydrate: 70,
  fat: 15,
  calories: 520,
  kind: "generic",
  servings: 1,
};
const bigMac = (kind: FoodEntryEstimate["kind"] = "restaurant"): FoodEntryEstimate => ({
  name: "McDonald's Big Mac",
  quantity: "1 burger",
  protein: 20,
  carbohydrate: 40,
  fat: 20,
  calories: 500,
  kind,
  servings: 1,
});
const cereal: FoodEntryEstimate = {
  name: "Nestle Milo Cereal",
  quantity: "1 bowl",
  protein: 5,
  carbohydrate: 30,
  fat: 3,
  calories: 170,
  kind: "branded",
  servings: 1,
};

const thirdParty = (over: Partial<OfficialFacts> = {}): OfficialFacts => ({
  brand: "",
  product: "chicken rice",
  serving: "1 plate (350 g)",
  protein: 24,
  carbohydrate: 68,
  fat: 16,
  calories: 520,
  url: FATSECRET,
  unofficial: true,
  ...over,
});
const brandFacts = (over: Partial<OfficialFacts> = {}): OfficialFacts => ({
  brand: "McDonald's",
  product: "Big Mac",
  serving: "1 burger (219 g)",
  protein: 26,
  carbohydrate: 45,
  fat: 28,
  calories: 563,
  url: OFFICIAL,
  ...over,
});
const off = (over: Partial<PackagedFoodFacts> = {}): PackagedFoodFacts => ({
  brand: "Nestle",
  product: "Milo Cereal",
  serving: "1 serving (30 g)",
  basis: "serving",
  servingSize: { amount: 30, unit: "g" },
  protein: 3,
  carbohydrate: 21,
  fat: 2,
  calories: 120,
  url: "https://world.openfoodfacts.org/product/123",
  ...over,
});
const usda = (calories: number): GovernmentFacts => ({
  database: "usda",
  description: "Chicken and rice",
  protein: 8,
  carbohydrate: 20,
  fat: 4,
  calories,
  url: "https://fdc.nal.usda.gov/x",
});

async function setup(
  script: Parameters<typeof scriptedModel>[0],
  parts: { search?: Record<string, OfficialFacts | null>; off?: Record<string, PackagedFoodFacts | Error | null>; gov?: Record<string, GovernmentFacts[]>; seed?: boolean } = {},
) {
  const search = fakeOfficialFacts(parts.search ?? {});
  const packaged = fakePackagedFoods(parts.off ?? {});
  const gov = fakeGovernmentDatabase(parts.gov ?? {});
  const made = await createRecordingTestBot(script, {
    model: scriptedModel(script, {}, search),
    ownerTelegramId: OWNER,
    packagedFoods: packaged,
    governmentDatabase: gov,
  });
  for (const id of [ALICE, BOB]) {
    await made.db.query(`INSERT INTO users (telegram_id, admitted_at, first_name) VALUES ($1, $2, $3)`, [id, NOW, `User${id}`]);
  }
  if (parts.seed) await seedKnownSources(made.db);
  return { ...made, search, packaged, gov };
}
const stored = async (db: { query: (sql: string) => Promise<{ rows: any[] }> }) =>
  (await db.query(`SELECT kind, site, shared, review, contributed_by, food_name FROM official_sources ORDER BY id`)).rows;

describe("resolution order", () => {
  it("asks one search for a restaurant Food that may answer with the brand's own facts or a third-party site's", async () => {
    const { bot, search } = await setup({ big: [bigMac()] }, { search: { "McDonald's Big Mac": brandFacts() } });
    const [reply] = await bot.handle(privateText(ALICE, "big"), NOW);
    expect(search.modes).toEqual([{ name: "McDonald's Big Mac", unofficial: "fallback" }]);
    expect(reply!.text).toContain(`563 kcal (source: ${OFFICIAL})`);
  });

  it("falls back to a third-party site found by that same one search, labelled as unofficial", async () => {
    const site = thirdParty({ brand: "McDonald's", product: "Big Mac", calories: 540, url: "https://www.eatsbible.com/big-mac" });
    const { bot, search, db } = await setup({ big: [bigMac()] }, { search: { "McDonald's Big Mac": site } });
    const [reply] = await bot.handle(privateText(ALICE, "big"), NOW);
    expect(search.searches).toEqual(["McDonald's Big Mac"]);
    expect(reply!.text).toContain("540 kcal (🌐 eatsbible.com (unofficial) · https://www.eatsbible.com/big-mac)");
    expect(await stored(db)).toEqual([expect.objectContaining({ kind: "unofficial", site: "eatsbible.com", shared: true, contributed_by: ALICE })]);
  });

  it("backs a generic hawker dish the databases miss with an unofficial, snippet-only search", async () => {
    const { bot, search, gov } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": thirdParty() } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(gov.lookups).toEqual(["chicken rice"]);
    expect(search.modes).toEqual([{ name: "chicken rice", unofficial: "only" }]);
    expect(reply!.text).toContain("24p 68c 16f · 520 kcal (🌐 fatsecret.com.sg (unofficial) · " + FATSECRET + ")");
  });

  it("never searches a generic Food the databases answer credibly", async () => {
    const { bot, search } = await setup({ rice: [{ ...chickenRice, grams: 350 }] }, { gov: { "chicken rice": [usda(150)] } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(search.searches).toEqual([]);
    expect(reply!.text).toContain("source: https://fdc.nal.usda.gov");
  });

  it("searches again for a generic Food when the database's answer isn't credible", async () => {
    const { bot, search } = await setup({ rice: [{ ...chickenRice, grams: 350 }] }, { gov: { "chicken rice": [usda(5000)] }, search: { "chicken rice": thirdParty() } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(search.searches).toEqual(["chicken rice"]);
    expect(reply!.text).toContain("🌐 fatsecret.com.sg");
  });

  it("uses a stored source of any kind before anything is searched", async () => {
    const { bot, search, packaged } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": thirdParty() } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    const [again] = await bot.handle(privateText(BOB, "rice"), NOW);
    expect(search.searches).toEqual(["chicken rice"]);
    expect(packaged.lookups).toEqual([]);
    expect(again!.text).toContain("🌐 fatsecret.com.sg");
  });

  it("asks Open Food Facts for a packaged Food alongside the search, and prefers it to a third-party site", async () => {
    const site = thirdParty({ brand: "Nestle", product: "Milo Cereal", serving: "1 bowl", calories: 190, url: "https://www.fatsecret.com/milo" });
    const { bot, packaged, search } = await setup({ milo: [cereal] }, { search: { "Nestle Milo Cereal": site }, off: { "Nestle Milo Cereal": off() } });
    const [reply] = await bot.handle(privateText(ALICE, "milo"), NOW);
    expect(packaged.lookups).toEqual(["Nestle Milo Cereal"]);
    expect(search.searches).toEqual(["Nestle Milo Cereal"]);
    expect(reply!.text).toContain("120 kcal (🌐 world.openfoodfacts.org (unofficial)");
  });

  it("prefers the brand's own facts to Open Food Facts", async () => {
    const own = brandFacts({ brand: "Nestle", product: "Milo Cereal", serving: "1 bowl", protein: 5, carbohydrate: 30, fat: 3, calories: 170, url: "https://www.nestle.com.sg/milo" });
    const { bot } = await setup({ milo: [cereal] }, { search: { "Nestle Milo Cereal": own }, off: { "Nestle Milo Cereal": off() } });
    const [reply] = await bot.handle(privateText(ALICE, "milo"), NOW);
    expect(reply!.text).toContain("170 kcal (source: https://www.nestle.com.sg/milo)");
  });

  it("uses Open Food Facts when the search finds nothing, and a failing Open Food Facts is no match", async () => {
    const a = await setup({ milo: [cereal] }, { search: { "Nestle Milo Cereal": null }, off: { "Nestle Milo Cereal": off() } });
    expect((await a.bot.handle(privateText(ALICE, "milo"), NOW))[0]!.text).toContain("🌐 world.openfoodfacts.org");
    const b = await setup({ milo: [cereal] }, { search: { "Nestle Milo Cereal": null }, off: { "Nestle Milo Cereal": new Error("down") } });
    expect((await b.bot.handle(privateText(ALICE, "milo"), NOW))[0]!.text).toContain("⚠️ Estimate: no source found");
  });

  it("doesn't ask Open Food Facts about restaurant or generic Foods", async () => {
    const { bot, packaged } = await setup({ both: [bigMac(), chickenRice] }, { search: { "McDonald's Big Mac": null, "chicken rice": null } });
    await bot.handle(privateText(ALICE, "both"), NOW);
    expect(packaged.lookups).toEqual([]);
  });

  it("runs a Known Source brand through neither the search nor Open Food Facts", async () => {
    const kopi: FoodEntryEstimate = { name: "Ya Kun Kopi", quantity: "1 cup", protein: 1, carbohydrate: 10, fat: 1, calories: 60, kind: "branded", servings: 1 };
    const { bot, search, packaged } = await setup({ kopi: [kopi] }, { seed: true });
    const [reply] = await bot.handle(privateText(ALICE, "kopi"), NOW);
    expect(search.searches).toEqual([]);
    expect(packaged.lookups).toEqual([]);
    expect(reply!.text).toContain("yakun");
  });

  it("is left an Estimate, flagged, when no source of any kind is found", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": null } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(reply!.text).toContain("25p 70c 15f · 520 kcal (⚠️ Estimate: no source found)");
    expect(await stored(db)).toEqual([]);
  });

  it("is left an Estimate when the search fails, rather than failing the Meal", async () => {
    const { bot } = await setup({ big: [bigMac()] }, {});
    const [reply] = await bot.handle(privateText(ALICE, "big"), NOW);
    expect(reply!.text).toContain("⚠️ Estimate: no source found");
  });

  it("searches at most three Foods per Meal, brand Foods first", async () => {
    const names = ["a", "b", "c", "d"].map((n) => ({ ...chickenRice, name: `dish ${n}` }));
    const { bot, search } = await setup({ meal: [...names, bigMac()] }, { search: Object.fromEntries([...names.map((n) => [n.name, null]), ["McDonald's Big Mac", null]]) });
    await bot.handle(privateText(ALICE, "meal"), NOW);
    expect(search.searches).toHaveLength(3);
    expect(search.searches).toContain("McDonald's Big Mac");
  });
});

describe("credibility and sharing of unofficial sources", () => {
  const wild = thirdParty({ protein: 2, carbohydrate: 5, fat: 1, calories: 40 });

  it("doesn't use facts that aren't credible against the Estimate, and stores them unshared", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": wild } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(reply!.text).toContain("⚠️ Estimate: no source found");
    expect(await stored(db)).toEqual([expect.objectContaining({ kind: "unofficial", shared: false, contributed_by: ALICE })]);
  });

  it("doesn't use its own unconfirmed source on the next Meal either", async () => {
    const { bot, search } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": wild } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    const [again] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(again!.text).toContain("⚠️ Estimate");
    expect(search.searches).toHaveLength(2);
  });

  it("doesn't hand an unconfirmed source to another User without a search of their own", async () => {
    const { bot } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": wild } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    const bobs = await createRecordingTestBot({ rice: [chickenRice] }, { model: scriptedModel({ rice: [chickenRice] }, {}, fakeOfficialFacts({ "chicken rice": null })), packagedFoods: fakePackagedFoods({}) });
    expect((await bobs.bot.handle(privateText(BOB, "rice"), NOW))[0]!.text).toContain("⚠️ Estimate");
  });

  it("shares both once a second User's source agrees, and then uses them", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": wild } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    await bot.handle(privateText(BOB, "rice"), NOW);
    expect((await stored(db)).map((row) => row.shared)).toEqual([true, true]);
    // Shared, but each Food Entry still judges it against its own Estimate (it is still 40 kcal for 520).
    const [third] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(third!.text).toContain("⚠️ Estimate: no source found");
  });

  it("shares a credible one at once", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": thirdParty() } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    expect((await stored(db))[0]!.shared).toBe(true);
  });

  it("holds back facts with no https link", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": thirdParty({ url: "http://fatsecret.com/x" }) } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(reply!.text).toContain("⚠️ Estimate");
    expect(await stored(db)).toEqual([]);
  });
});

describe("ranking against other kinds", () => {
  it("never lets a newer unofficial source replace a stored brand source", async () => {
    const { bot, db, search } = await setup({ big: [bigMac()] }, { search: { "McDonald's Big Mac": brandFacts() } });
    await bot.handle(privateText(ALICE, "big"), NOW);
    await db.query(
      `INSERT INTO official_sources (kind, food_name, product, name_key, product_key, serving, protein, carbohydrate, fat, calories, url, retrieved_at, site)
       VALUES ('unofficial', 'McDonald''s Big Mac', 'Big Mac', 'mcdonalds big mac', 'big mac', '1 burger', 1, 1, 1, 500, 'https://fatsecret.com/x', '2026-12-30T00:00:00Z', 'fatsecret.com')`,
    );
    const [reply] = await bot.handle(privateText(BOB, "big"), NOW);
    expect(reply!.text).toContain(`563 kcal (source: ${OFFICIAL})`);
    expect(search.searches).toHaveLength(1);
  });
});

describe("reporting an unofficial source", () => {
  it("offers 🚩 wrong, stops sharing it when reported, and lists it for the owner", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": thirdParty() } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    const flag = reply!.buttons![0]!.find((button) => button.text === "🚩 wrong")!;
    const [reported] = await bot.handle(buttonTap(ALICE, flag.data), NOW);
    expect(reported!.text).toContain("🚩 Thanks, reported");
    expect((await stored(db))[0]).toMatchObject({ shared: false, review: "reported" });
    const [list] = await bot.handle(privateText(OWNER, "/sources reported"), NOW);
    expect(list!.text).toContain("🌐 unofficial (fatsecret.com.sg)");
    await bot.handle(privateText(OWNER, "/sources remove 1"), NOW);
    const [bobs] = await bot.handle(privateText(BOB, "rice"), NOW);
    expect(bobs!.text).not.toContain("fatsecret");
  });
});

describe("review fixes", () => {
  const wild = thirdParty({ protein: 2, carbohydrate: 5, fat: 1, calories: 40 });

  it("doesn't store another row each time the same User's unconfirmed facts are found again", async () => {
    const { bot, db } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": wild } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(await stored(db)).toHaveLength(1);
  });

  it("finds a brand Food's stored unofficial source again under a tolerant spelling of its name", async () => {
    const site = thirdParty({ brand: "McDonald's", product: "Big Mac", calories: 540, url: "https://www.eatsbible.com/big-mac" });
    const { bot, search } = await setup({ big: [bigMac()], again: [{ ...bigMac(), name: "Mcdonalds big mac" }] }, { search: { "McDonald's Big Mac": site } });
    await bot.handle(privateText(ALICE, "big"), NOW);
    const [reply] = await bot.handle(privateText(BOB, "again"), NOW);
    expect(search.searches).toHaveLength(1);
    expect(reply!.text).toContain("eatsbible.com");
  });

  it("reads a serving's weight from the site's wording, to scale a stated weight", async () => {
    const { bot } = await setup({ rice: [{ ...chickenRice, grams: 700 }] }, { search: { "chicken rice": thirdParty({ calories: 520, protein: 24, carbohydrate: 68, fat: 16 }) } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(reply!.text).toContain("1040 kcal");
  });

  it("doesn't use a per-serving unofficial source for a stated weight it can't scale", async () => {
    const { bot } = await setup({ rice: [{ ...chickenRice, grams: 350 }] }, { search: { "chicken rice": thirdParty({ serving: "1 plate" }) } });
    const [reply] = await bot.handle(privateText(ALICE, "rice"), NOW);
    expect(reply!.text).toContain("⚠️ Estimate: no source found");
  });

  it("uses a source that a second User's agreeing source just shared, even if it wasn't credible alone", async () => {
    const light = { ...chickenRice, calories: 200, protein: 8, carbohydrate: 25, fat: 5 };
    const { bot } = await setup({ rice: [chickenRice], light: [light] }, { search: { "chicken rice": wild } });
    await bot.handle(privateText(ALICE, "rice"), NOW);
    const [bobs] = await bot.handle(privateText(BOB, "light"), NOW);
    expect(bobs!.text).toContain("🌐 fatsecret.com.sg");
  });

  it("still tries Open Food Facts when the brand search returns a different Food", async () => {
    const other = brandFacts({ product: "Big Mac Meal", brand: "Nestle Milo Cereal Brand", url: "https://www.nestle.com.sg/x" });
    const { bot } = await setup({ milo: [cereal] }, { search: { "Nestle Milo Cereal": other }, off: { "Nestle Milo Cereal": off() } });
    const [reply] = await bot.handle(privateText(ALICE, "milo"), NOW);
    expect(reply!.text).toContain("🌐 world.openfoodfacts.org");
  });
});

describe("review fixes, round 2", () => {
  it("judges a stored unofficial source again against each Food Entry's own amount", async () => {
    const pizza: FoodEntryEstimate = { ...chickenRice, name: "pizza", quantity: "1 whole pizza", calories: 2000, protein: 80, carbohydrate: 250, fat: 80 };
    const slices: FoodEntryEstimate = { ...pizza, quantity: "2 slices", calories: 570, protein: 24, carbohydrate: 70, fat: 20, servings: 2 };
    const site = thirdParty({ product: "pizza", serving: "1 whole pizza (800 g)", calories: 2000, protein: 80, carbohydrate: 250, fat: 80 });
    const { bot } = await setup({ whole: [pizza], two: [slices] }, { search: { pizza: site } });
    await bot.handle(privateText(ALICE, "whole"), NOW);
    const [reply] = await bot.handle(privateText(BOB, "two"), NOW);
    expect(reply!.text).toContain("⚠️ Estimate: no source found");
  });

  it("takes no serving weight from per-piece or multipack wording", async () => {
    for (const serving of ["2 pieces (30 g each)", "1 pack (3 x 25 g)"]) {
      const { bot } = await setup({ rice: [{ ...chickenRice, grams: 350 }] }, { search: { "chicken rice": thirdParty({ serving }) } });
      expect((await bot.handle(privateText(ALICE, "rice"), NOW))[0]!.text).toContain("⚠️ Estimate: no source found");
    }
  });
});

describe("review fixes, round 3", () => {
  it("shares the User's own waiting source once the same facts are found credible for a later Food Entry", async () => {
    const small = { ...chickenRice, calories: 200, protein: 8, carbohydrate: 25, fat: 5 };
    const wild = thirdParty({ protein: 2, carbohydrate: 5, fat: 1, calories: 40 });
    const { bot, db } = await setup({ big: [chickenRice], small: [small] }, { search: { "chicken rice": wild } });
    await bot.handle(privateText(ALICE, "big"), NOW);
    await bot.handle(privateText(ALICE, "small"), NOW);
    expect((await stored(db)).map((row) => row.shared)).toEqual([true]);
  });

  it("doesn't start another paid search because a stored Open Food Facts source is per 100 g", async () => {
    const per100 = off({ basis: "per_100", servingSize: null, serving: "100 g", protein: 10, carbohydrate: 70, fat: 7, calories: 400 });
    const { bot, search } = await setup({ milo: [cereal], weighed: [{ ...cereal, grams: 30 }] }, { search: { "Nestle Milo Cereal": null }, off: { "Nestle Milo Cereal": per100 } });
    await bot.handle(privateText(ALICE, "weighed"), NOW);
    await bot.handle(privateText(BOB, "milo"), NOW);
    expect(search.searches).toHaveLength(1);
  });
});

describe("review fixes, round 4", () => {
  it("doesn't scale a stated weight by a stored serving of unknown weight", async () => {
    const { bot } = await setup({ plate: [chickenRice], grams: [{ ...chickenRice, grams: 350 }] }, { search: { "chicken rice": thirdParty({ serving: "1 plate" }) } });
    await bot.handle(privateText(ALICE, "plate"), NOW);
    expect((await bot.handle(privateText(BOB, "grams"), NOW))[0]!.text).toContain("⚠️ Estimate: no source found");
  });

  it("refuses a generic Food's snippet for a different product", async () => {
    const laksa = { ...chickenRice, name: "laksa" };
    const { bot, db } = await setup({ laksa: [laksa] }, { search: { laksa: thirdParty({ product: "Laksa Instant Noodle Cup" }) } });
    expect((await bot.handle(privateText(ALICE, "laksa"), NOW))[0]!.text).toContain("⚠️ Estimate: no source found");
    expect(await stored(db)).toEqual([]);
  });

  it("accepts a fuller name for the same Food", async () => {
    const { bot } = await setup({ rice: [chickenRice] }, { search: { "chicken rice": thirdParty({ product: "Hainanese Chicken Rice" }) } });
    expect((await bot.handle(privateText(ALICE, "rice"), NOW))[0]!.text).toContain("🌐 fatsecret.com.sg");
  });
});

describe("review fixes, round 5", () => {
  it("never backs a generic Food with a brand's product that shares its name", async () => {
    const laksa = { ...chickenRice, name: "laksa" };
    const { bot, db, search } = await setup({ cup: [{ ...cereal, name: "Maggi Laksa" }], plain: [laksa] }, { search: { "Maggi Laksa": null, laksa: null }, off: { "Maggi Laksa": off({ brand: "Maggi", product: "Laksa" }) } });
    await bot.handle(privateText(ALICE, "cup"), NOW);
    expect((await stored(db)).length).toBe(1);
    const [reply] = await bot.handle(privateText(BOB, "plain"), NOW);
    expect(reply!.text).toContain("⚠️ Estimate: no source found");
    expect(search.modes).toContainEqual({ name: "laksa", unofficial: "only" });
  });
});
