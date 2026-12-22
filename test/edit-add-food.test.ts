import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import type { EditChange, FoodEntryEstimate, OfficialFacts } from "../src/core/model-port.ts";
import { buttonTap, createRecordingTestBot, fakeOfficialFacts, privateText, scriptedModel, type ScriptedEdit } from "./harness.ts";

const NOON = new Date("2026-12-04T04:00:00Z"); // 12:00 on 4 Dec, UTC+8
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

const LUNCH = {
  "chicken rice and a coke zero": [
    { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600 },
    { name: "Coke Zero", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 2 },
  ],
};

const coke: FoodEntryEstimate = { name: "Coke", quantity: "1 can", protein: 0, carbohydrate: 35, fat: 0, calories: 140 };
const add = (...foodEntries: FoodEntryEstimate[]): EditChange => ({ kind: "add", foodEntries });

const editData = (reply: Reply, n: number) => reply.buttons![n]![0]!.data;

async function setup(edits: Record<string, ScriptedEdit>, facts = fakeOfficialFacts({})) {
  const model = scriptedModel(LUNCH, edits, facts);
  const { bot } = await createRecordingTestBot(LUNCH, { model });
  const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);
  return { bot, meal: meal!, model };
}

/** Taps Edit on the nth Food Entry and sends the reply. */
async function edit(s: Awaited<ReturnType<typeof setup>>, n: number, text: string) {
  await s.bot.handle(buttonTap(111, editData(s.meal, n)), later(1));
  return s.bot.handle(privateText(111, text), later(2));
}

describe("adding a forgotten Food in an Edit", () => {
  it("adds it to the tapped Meal and shows the Day total", async () => {
    const s = await setup({ "also had a coke": add(coke) });

    const [reply] = await edit(s, 0, "also had a coke");

    expect(reply!.text).toBe(["➕ Coke · 0p 35c 0f · 140 kcal · ⚠️ Estimate: no source found", "", "Day total: 30p 115c 20f · 742 kcal"].join("\n"));
    const [today] = await s.bot.handle(privateText(111, "/today"), later(3));
    expect(today!.text).toContain("Coke");
  });

  it("gives the added Food Entry an Edit button", async () => {
    const s = await setup({ "also had a coke": add(coke), half: { kind: "portion", quantity: "0.5 can", scale: 0.5 } });

    const [reply] = await edit(s, 0, "also had a coke");
    expect(reply!.buttons!.map((row) => row[0]!.text)).toEqual(["Edit Coke"]);

    await s.bot.handle(buttonTap(111, editData(reply!, 0)), later(3));
    const [halved] = await s.bot.handle(privateText(111, "half"), later(4));
    expect(halved!.text).toContain("Updated the portion of Coke to 0.5 can: 0p 18c 0f · 70 kcal");
    expect(halved!.text).toContain("Day total: 30p 98c 20f · 672 kcal");
  });

  it("adds several Foods in one Edit", async () => {
    const egg = { name: "Egg", quantity: "2", protein: 12, carbohydrate: 1, fat: 10, calories: 140 };
    const s = await setup({ "and a coke and 2 eggs": add(coke, egg) });

    const [reply] = await edit(s, 1, "and a coke and 2 eggs");

    expect(reply!.text).toBe(
      [
        "➕ Coke · 0p 35c 0f · 140 kcal · ⚠️ Estimate: no source found",
        "➕ Egg · 12p 1c 10f · 140 kcal · ⚠️ Estimate: no source found",
        "",
        "Day total: 42p 116c 30f · 882 kcal",
      ].join("\n"),
    );
    expect(reply!.buttons).toHaveLength(2);
  });

  it("looks the Food up like a new Meal's and cites its Official Source", async () => {
    const url = "https://www.coca-cola.com/sg/nutrition";
    const official: OfficialFacts = { brand: "Coca-Cola", product: "Coke", serving: "1 can (330 ml)", protein: 0, carbohydrate: 35, fat: 0, calories: 139, url };
    const facts = fakeOfficialFacts({ "Coca-Cola Coke": official });
    const s = await setup({ "also had a coke": add({ ...coke, name: "Coca-Cola Coke", kind: "branded", servings: 1 }) }, facts);

    const [reply] = await edit(s, 0, "also had a coke");

    expect(facts.searches).toEqual(["Coca-Cola Coke"]);
    expect(reply!.text).toContain(`➕ Coca-Cola Coke · 0p 35c 0f · 139 kcal · source: ${url}`);
  });

  it("counts the added Foods against the per-Meal search cap", async () => {
    const names = ["Alpha Bar", "Beta Bar", "Gamma Bar", "Delta Bar"];
    const facts = fakeOfficialFacts(Object.fromEntries(names.map((n) => [n, null])));
    const foods = names.map((name) => ({ ...coke, name, kind: "branded" as const, servings: 1 }));
    const s = await setup({ "four bars": add(...foods) }, facts);

    await edit(s, 0, "four bars");

    expect(facts.searches).toHaveLength(3);
  });

  it("changes nothing when another change of the same Edit fails", async () => {
    const s = await setup({
      "coke and remove the sprite": [add(coke), { kind: "delete", target: "named", name: "sprite" }],
    });

    const [reply] = await edit(s, 0, "coke and remove the sprite");

    expect(reply!.text).toContain("failed, so nothing changed");
    const [today] = await s.bot.handle(privateText(111, "/today"), later(3));
    expect(today!.text).not.toContain("Coke (1 can)");
  });

  it("refuses a Food with a blank name and changes nothing", async () => {
    const s = await setup({ "also had a coke": add({ ...coke, name: "  " }) });

    const [reply] = await edit(s, 0, "also had a coke");

    expect(reply!.text).toContain("failed, so nothing changed");
  });

  it("refuses an implausible Food and changes nothing", async () => {
    const s = await setup({ "also had a coke": add({ ...coke, protein: Number.NaN }) });

    const [reply] = await edit(s, 0, "also had a coke");

    expect(reply!.text).toContain("failed, so nothing changed");
  });

  it("never removes the Food it just added when a partial name also matches a logged one", async () => {
    const friedRice = { ...coke, name: "Fried rice", quantity: "1 plate" };
    const s = await setup({
      "replace the rice with fried rice": [add(friedRice), { kind: "delete", target: "named", name: "rice" }],
    });

    const [reply] = await edit(s, 0, "replace the rice with fried rice");

    expect(reply!.text).toContain("More than one food in that meal matches");
    const [today] = await s.bot.handle(privateText(111, "/today"), later(3));
    expect(today!.text).not.toContain("Fried rice");
  });

  it("refuses an add whose reply would be too long for Telegram, and changes nothing", async () => {
    const foods = Array.from({ length: 45 }, (_, i) => ({ ...coke, name: `${"Long name ".repeat(12)}${i}` }));
    const s = await setup({ "lots": add(...foods) });

    const [reply] = await edit(s, 0, "lots");

    expect(reply!.text).toContain("failed, so nothing changed");
    expect(reply!.text.length).toBeLessThan(4096);
    expect(reply!.text).not.toContain("didn't log it");
  });

  it("refuses an Edit whose whole reply would be too long for Telegram, though each bullet fits", async () => {
    const foods = Array.from({ length: 40 }, (_, i) => ({ ...coke, name: `${"Long name ".repeat(10)}${i}` }));
    const s = await setup({ "lots then delete": [add(...foods), { kind: "delete", target: "meal" }] });

    const [reply] = await edit(s, 0, "lots then delete");

    expect(reply!.text).toContain("failed, so nothing changed");
    const [today] = await s.bot.handle(privateText(111, "/today"), later(3));
    expect(today!.text).toContain("Chicken rice");
  });

  it("merges several adds in one Edit into one, sharing one search cap", async () => {
    const names = ["Alpha Bar", "Beta Bar"];
    const facts = fakeOfficialFacts(Object.fromEntries(names.map((n) => [n, null])));
    const bar = (name: string) => ({ ...coke, name, kind: "branded" as const, servings: 1 });
    const s = await setup({ "two adds": [add(bar("Alpha Bar"), bar("Beta Bar"), bar("Gamma Bar")), add(bar("Delta Bar"))] }, facts);

    const [reply] = await edit(s, 0, "two adds");

    expect(reply!.text).toContain("➕ Delta Bar");
    expect(reply!.text).toContain("➕ Alpha Bar");
    expect(facts.searches).toHaveLength(3);
  });

  it('moves only the newly added coke on "also had a coke yesterday", though the Meal already has a coke', async () => {
    const zero = { ...coke, name: "Coke Zero", carbohydrate: 0, calories: 2 };
    const s = await setup({
      "also had a coke zero yesterday": [add(zero), { kind: "move", target: "named", name: "coke zero", day: "2026-12-03" }],
    });

    const [reply] = await edit(s, 0, "also had a coke zero yesterday");

    expect(reply!.text).toContain("➕ Coke Zero");
    expect(reply!.text).toContain("📅 moved to");
    const [today] = await s.bot.handle(privateText(111, "/today"), later(3));
    expect(today!.text).toContain("Coke Zero (330 ml)");
    expect(today!.text).not.toContain("Coke Zero (1 can)");
    const [yesterday] = await s.bot.handle(privateText(111, "/day 2026-12-03"), later(3));
    expect(yesterday!.text).toContain("Coke Zero (1 can)");
    expect(reply!.buttons!.map((row) => row[0]!.text)).toContain("Edit Coke Zero");
  });

  it("deletes the logged Food, not the one it just added, in \"replace the coke zero with a bigger coke zero\"", async () => {
    const bigger = { ...coke, name: "Coke Zero", quantity: "500 ml", calories: 3, carbohydrate: 0 };
    const s = await setup({
      "replace the coke zero with a bigger one": [add(bigger), { kind: "delete", target: "named", name: "coke zero" }],
    });

    const [reply] = await edit(s, 0, "replace the coke zero with a bigger one");

    expect(reply!.text).toContain("Day total: 30p 80c 20f · 603 kcal");
    const [today] = await s.bot.handle(privateText(111, "/today"), later(3));
    expect(today!.text).toContain("Coke Zero (500 ml)");
    expect(today!.text).not.toContain("330 ml");
  });

  it("reserves room for the totals of every Day the Edit touches", async () => {
    const foods = Array.from({ length: 27 }, (_, i) => ({ ...coke, name: `${"Long name ".repeat(10)}${i}` }));
    const s = await setup({
      "lots yesterday": [add(...foods), { kind: "move", target: "meal", day: "2026-12-03" }],
    });

    const [reply] = await edit(s, 0, "lots yesterday");

    expect(reply!.text.length).toBeLessThanOrEqual(4096);
  });
});
