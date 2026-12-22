import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import type { GovernmentFacts } from "../src/core/government-database-port.ts";
import type { FoodEntryEstimate } from "../src/core/model-port.ts";
import { buttonTap, createRecordingTestBot, fakeGovernmentDatabase, privateText, scriptedModel, type ScriptedEdit } from "./harness.ts";

const NOON = new Date("2026-12-04T04:00:00Z"); // 12:00 on 4 Dec, UTC+8
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
const NEXT_DAY = new Date("2026-12-05T04:00:00Z");

const RICE = { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600 };
const BREAST: FoodEntryEstimate = {
  name: "chicken breast",
  quantity: "100 g",
  protein: 25,
  carbohydrate: 0,
  fat: 3,
  calories: 130,
  kind: "generic",
  servings: 1,
  grams: 100,
};
const USDA_BREAST: GovernmentFacts = {
  database: "usda",
  description: "Chicken, broilers or fryers, breast, cooked",
  protein: 31,
  carbohydrate: 0,
  fat: 3.6,
  calories: 165,
  url: "https://fdc.nal.usda.gov/food-details/171477/nutrients",
};
const SCRIPT = { "chicken rice": [RICE], "chicken breast": [BREAST] };

const OIL: ScriptedEdit = { kind: "preparation", protein: 0, carbohydrate: 0, fat: 25, calories: 225, wording: "a lot of oil" };

/** Logs a Meal, taps Edit on its first Food Entry and returns a way to send the reply. */
async function editing(meal: string, edits: Record<string, ScriptedEdit>, governmentDatabase = fakeGovernmentDatabase({}), script: typeof SCRIPT = SCRIPT) {
  const { bot } = await createRecordingTestBot(script, { model: scriptedModel(script, edits), governmentDatabase });
  const [logged] = await bot.handle(privateText(111, meal), NOON);
  const data = (r: Reply) => r.buttons![0]![0]!.data;
  await bot.handle(buttonTap(111, data(logged!)), later(1));
  const today = async () => (await bot.handle(privateText(111, "/today"), later(5)))[0]!.text;
  return { bot, logged: logged!, reply: (text: string) => bot.handle(privateText(111, text), later(2)), today };
}

describe("a Preparation Correction", () => {
  it('raises the fat and Calories of "cooked in a lot of oil", showing before → after', async () => {
    const { reply, today } = await editing("chicken rice", { "cooked in a lot of oil": OIL });

    const [replied] = await reply("cooked in a lot of oil");

    expect(replied!.text).toBe(
      [
        "🍳 Chicken rice, a lot of oil",
        "• 30p 80c 20f · 600 kcal → 30p 80c 45f · 825 kcal",
        "• 🙈 Only this entry: later Chicken rice is unchanged",
        "",
        "Day total: 30p 80c 45f · 825 kcal",
      ].join("\n"),
    );
    expect(await today()).toContain("  30p 80c 45f · 825 kcal");
  });

  it("turns an Official Source entry into an Estimate whose assumption names the source and the correction", async () => {
    const database = fakeGovernmentDatabase({ "chicken breast": [USDA_BREAST] });
    const fried: ScriptedEdit = { ...OIL, fat: 16, calories: 135 } as ScriptedEdit;
    const { logged, reply, today } = await editing("chicken breast", { "fried in a lot of oil": fried }, database);
    expect(logged.text).toContain("source: https://fdc.nal.usda.gov");

    const [replied] = await reply("fried in a lot of oil");

    expect(replied!.text).toContain("31p 0c 4f · 165 kcal → 31p 0c 20f · 300 kcal");
    expect(replied!.text).not.toContain("source:");
    expect(await today()).toContain("🍳 a lot of oil · USDA chicken breast");
  });

  it("shows the correction before a long source name, so only the source is cut in the Today view", async () => {
    const name = "Chicken, broilers or fryers, breast, meat only, cooked, roasted";
    const database = fakeGovernmentDatabase({ [name]: [{ ...USDA_BREAST, description: name }] });
    const { reply, today } = await editing("chicken breast", { "fried in a lot of oil": OIL }, database, { ...SCRIPT, "chicken breast": [{ ...BREAST, name }] });
    await reply("fried in a lot of oil");

    const line = (await today()).split("\n").find((l) => l.includes("🍳"))?.replace("</pre>", "");

    expect(line).toBe("  🍳 a lot of oil · USDA Chicken, broile…");
  });

  it("keeps a source name that contains a plus sign whole", async () => {
    const script = { ...SCRIPT, "rice + beans": [{ ...RICE, name: "Rice + beans" }] };
    const { reply, today } = await editing("rice + beans", { oily: { ...OIL, wording: "oil" } as ScriptedEdit }, fakeGovernmentDatabase({}), script);
    await reply("oily");

    expect(await today()).toContain("🍳 oil · Rice + beans");
  });

  it("cuts a correction that alone is longer than the line, with …", async () => {
    const wording = "fried in a great deal of very hot oil with extra butter";
    const { reply, today } = await editing("chicken rice", { oily: { ...OIL, wording } as ScriptedEdit });
    await reply("oily");

    const line = (await today()).split("\n").find((l) => l.includes("🍳"))?.replace("</pre>", "");

    expect(line).toBe("  🍳 fried in a great deal of very hot o…");
  });

  it("doesn't change later Food Entries of the same Food, and saves no Nutrition Correction", async () => {
    const { bot, reply } = await editing("chicken rice", { "cooked in a lot of oil": OIL });
    await reply("cooked in a lot of oil");

    const [again] = await bot.handle(privateText(111, "chicken rice"), later(3));

    expect(again!.text).toContain("Chicken rice (1 plate): 30p 80c 20f · 600 kcal (⚠️ Estimate: no source found)");
    expect(again!.text).not.toContain("Nutrition Correction");
  });

  it("clamps a macro that the change would take below 0, and keeps the others' change", async () => {
    const { reply, today } = await editing("chicken rice", { "no carbs at all": { ...OIL, carbohydrate: -200, fat: 0, calories: -400, wording: "no carbs" } as ScriptedEdit });

    const [replied] = await reply("no carbs at all");

    expect(replied!.text).toContain("30p 80c 20f · 600 kcal → 30p 0c 20f · 200 kcal");
    expect(await today()).toContain("  30p 0c 20f · 200 kcal");
  });

  it("clamps Calories at 0 too", async () => {
    const { reply } = await editing("chicken rice", { zero: { ...OIL, fat: 0, calories: -700, wording: "nothing" } as ScriptedEdit });

    const [replied] = await reply("zero");

    expect(replied!.text).toContain("→ 30p 80c 20f · 0 kcal");
  });

  it("takes a reduction, as in no rice", async () => {
    const { reply } = await editing("chicken rice", { "no rice": { kind: "preparation", protein: -2, carbohydrate: -30, fat: 0, calories: -85, wording: "no rice" } });

    const [replied] = await reply("no rice");

    expect(replied!.text).toContain("30p 80c 20f · 600 kcal → 28p 50c 20f · 515 kcal");
  });

  it.each([
    ["more than +1500 kcal", { calories: 1_501 }],
    ["more than -1500 kcal", { calories: -1_501 }],
    ["a macro change over 1000 g", { fat: 1_001 }],
    ["not a number", { protein: Number.NaN }],
    ["no change at all", { protein: 0, carbohydrate: 0, fat: 0, calories: 0 }],
  ])("refuses an implausible change (%s), changing nothing", async (_name, bad) => {
    const { reply, today } = await editing("chicken rice", { oily: { ...OIL, fat: 0, calories: 0, ...bad } as ScriptedEdit });

    const [replied] = await reply("oily");

    expect(replied!.text).toContain("🍳");
    expect(replied!.text).toContain("nothing changed");
    const view = await today();
    expect(view).toContain("  30p 80c 20f · 600 kcal");
    expect(view).not.toContain("a lot of oil");
  });

  it("drops an earlier assumption that a Nutrition Correction in the same Edit replaced", async () => {
    const both = [{ kind: "nutrition", facts: { protein: 30, carbohydrate: 80, fat: 20, calories: 600 } }, { ...OIL, wording: "more oil" }];
    const { bot, reply, today } = await editing("chicken rice", { oily: OIL, both: both as ScriptedEdit });
    const [first] = await reply("oily");
    await bot.handle(buttonTap(111, first!.buttons![0]![0]!.data), later(3));

    await bot.handle(privateText(111, "both"), later(4));

    const view = await today();
    expect(view).toContain("🍳 more oil · your numbers for Chicken…");
    expect(view).not.toContain("a lot of oil");
  });

  it("adds a second correction to the first one's assumption", async () => {
    const { bot, reply, today } = await editing("chicken rice", {
      oily: { ...OIL, wording: "oil" },
      "no rice": { kind: "preparation", protein: -2, carbohydrate: -30, fat: 0, calories: -85, wording: "no rice" },
    });
    const [first] = await reply("oily");
    await bot.handle(buttonTap(111, first!.buttons![0]![0]!.data), later(3));
    await bot.handle(privateText(111, "no rice"), later(4));

    expect(await today()).toContain("🍳 oil + no rice · Chicken rice");
  });
});

describe("a Note", () => {
  it("changes no numbers and shows in the Today and Day views", async () => {
    const { bot, reply, today } = await editing("chicken rice", { "it was for lunch": { kind: "note", text: "it was for lunch" } });

    const [replied] = await reply("it was for lunch");

    expect(replied!.text).toBe(["📝 noted", "", "Day total: 30p 80c 20f · 600 kcal"].join("\n"));
    const view = await today();
    expect(view).toContain("📝 it was for lunch");
    expect(view).toContain("  30p 80c 20f · 600 kcal");
    const [day] = await bot.handle(privateText(111, "/day yesterday"), NEXT_DAY);
    expect(day!.text).toContain("📝 it was for lunch");
  });

  it("is escaped in the views and kept to the table's width", async () => {
    const note = "<b>great</b> & so tasty that I want to write far more than a table has room for";
    const { reply, today } = await editing("chicken rice", { n: { kind: "note", text: note } });

    await reply("n");

    const view = await today();
    expect(view).toContain("📝 &lt;b&gt;great&lt;/b&gt; &amp; so");
    expect(view).not.toContain("<b>great");
    const noteLine = view.split("\n").find((l) => l.includes("📝"))!;
    expect(Array.from(noteLine.replace(/&(lt|gt|amp);/g, "?").replace("</pre>", "")).length).toBeLessThanOrEqual(40);
  });

  it("is stored on one line", async () => {
    const { reply, today } = await editing("chicken rice", { n: { kind: "note", text: "line1\nline2" } });

    await reply("n");

    expect(await today()).toContain("📝 line1 line2");
  });

  it("goes with a Preparation Correction in one Edit", async () => {
    const { reply, today } = await editing("chicken rice", { both: [OIL, { kind: "note", text: "post-gym" }] });

    const [replied] = await reply("both");

    expect(replied!.text).toContain("🍳 Chicken rice, a lot of oil");
    expect(replied!.text).toContain("📝 noted");
    const view = await today();
    expect(view).toContain("🍳 a lot of oil · Chicken rice");
    expect(view).toContain("📝 post-gym");
  });
});
