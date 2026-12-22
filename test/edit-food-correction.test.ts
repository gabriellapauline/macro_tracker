import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import type { GovernmentFacts } from "../src/core/government-database-port.ts";
import type { FoodEntryEstimate } from "../src/core/model-port.ts";
import {
  buttonTap,
  createRecordingTestBot,
  fakeGovernmentDatabase,
  fakeOfficialFacts,
  privateText,
  scriptedModel,
  type ScriptedEdit,
} from "./harness.ts";

const NOON = new Date("2026-12-04T04:00:00Z"); // 12:00 on 4 Dec, UTC+8
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

const food = (name: string, extra: Partial<FoodEntryEstimate> = {}): FoodEntryEstimate => ({
  name,
  quantity: "1 plate",
  protein: 10,
  carbohydrate: 5,
  fat: 8,
  calories: 130,
  kind: "generic",
  servings: 1,
  grams: null,
  ...extra,
});

const PANEER = food("Paneer curry", { protein: 20, carbohydrate: 10, fat: 25, calories: 345 });
const LUNCH = {
  "paneer curry and a coke zero": [
    PANEER,
    food("Coke Zero", { quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 2 }),
  ],
  paneer: [PANEER],
  tofu: [food("Tofu")],
};

const editData = (reply: Reply, n: number) => reply.buttons![n]![0]!.data;

/** Logs lunch, taps Edit on Paneer curry, and returns a way to send the reply. */
async function editing(
  edits: Record<string, ScriptedEdit>,
  extra: {
    officialFacts?: ReturnType<typeof fakeOfficialFacts>;
    governmentDatabase?: ReturnType<typeof fakeGovernmentDatabase>;
  } = {},
) {
  const model = scriptedModel(LUNCH, edits, extra.officialFacts);
  const { bot } = await createRecordingTestBot(LUNCH, { model, governmentDatabase: extra.governmentDatabase });
  const [meal] = await bot.handle(privateText(111, "paneer curry and a coke zero"), NOON);
  await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
  const today = async () => (await bot.handle(privateText(111, "/today"), later(5)))[0]!.text;
  return { bot, today, reply: (text: string) => bot.handle(privateText(111, text), later(2)) };
}

const TOFU = food("Tofu", { protein: 12, carbohydrate: 3, fat: 7, calories: 120 });

describe("a Food Correction", () => {
  it("renames the Food Entry and replaces its nutrition, as an Estimate when nothing backs it", async () => {
    const { reply, today } = await editing({ "it was tofu, not paneer": { kind: "food", foods: [TOFU] } });

    const replies = await reply("it was tofu, not paneer");

    expect(replies[0]!.text).toBe(
      ["🔄 Paneer curry → Tofu (1 plate): 12p 3c 7f · 120 kcal (⚠️ Estimate: no source found)", "", "Day total: 12p 3c 7f · 122 kcal"].join("\n"),
    );
    const view = await today();
    expect(view).toContain("Tofu");
    expect(view).not.toContain("Paneer");
    expect(view).toContain("Coke Zero");
  });

  it("cites the Official Source of a generic Food found in a government database", async () => {
    const url = "https://fdc.nal.usda.gov/food-details/1/nutrients";
    const tofu100: GovernmentFacts = { database: "usda", description: "Tofu, raw", protein: 8, carbohydrate: 2, fat: 5, calories: 80, url };
    const { reply } = await editing(
      { tofu: { kind: "food", foods: [{ ...TOFU, grams: 200 }] } },
      { governmentDatabase: fakeGovernmentDatabase({ Tofu: [tofu100] }) },
    );

    const replies = await reply("tofu");

    expect(replies[0]!.text).toContain(`🔄 Paneer curry → Tofu (1 plate): 16p 4c 10f · 160 kcal (source: ${url})`);
  });

  it("searches a branded Food's own Nutrition Facts, and cites them", async () => {
    const url = "https://example.com/curry-puff";
    const search = fakeOfficialFacts({
      "Old Chang Kee Curry Puff": { brand: "Old Chang Kee", product: "Curry Puff", serving: "1 puff", protein: 3, carbohydrate: 20, fat: 12, calories: 200, url },
    });
    const puff = food("Old Chang Kee Curry Puff", { quantity: "1 puff", kind: "branded", servings: 1 });
    const { reply } = await editing({ "it's the old chang kee curry puff": { kind: "food", foods: [puff] } }, { officialFacts: search });

    const replies = await reply("it's the old chang kee curry puff");

    expect(search.searches).toEqual(["Old Chang Kee Curry Puff"]);
    expect(replies[0]!.text).toContain(`🔄 Paneer curry → Old Chang Kee Curry Puff (1 plate): 3p 20c 12f · 200 kcal (source: ${url})`);
  });

  it("keeps the quantity logged", async () => {
    const { reply } = await editing({ tofu: { kind: "food", foods: [{ ...TOFU, quantity: "1 portion" }] } });

    const replies = await reply("tofu");

    expect(replies[0]!.text).toContain("Tofu (1 plate)");
  });

  it("takes a new quantity from a Portion Correction in the same Edit", async () => {
    const { reply } = await editing({
      "it was 2 pieces of tofu, not paneer": [{ kind: "portion", quantity: "2 pieces", scale: 2 }, { kind: "food", foods: [TOFU] }],
    });

    const replies = await reply("it was 2 pieces of tofu, not paneer");

    expect(replies[0]!.text).toContain("🔄 Paneer curry → Tofu (1 plate): 12p 3c 7f · 120 kcal (⚠️ Estimate: no source found)");
    expect(replies[0]!.text).toContain("⚖️ Updated the portion of Tofu to 2 pieces: 24p 6c 14f · 240 kcal");
    expect(replies[0]!.text).toContain("Day total: 24p 6c 14f · 242 kcal");
  });

  it("replaces one Food Entry with several in the same Meal, each with an Edit button", async () => {
    const rice = food("Rice", { carbohydrate: 45, protein: 4, fat: 0, calories: 200 });
    const egg = food("Egg", { quantity: "1 egg", protein: 6, carbohydrate: 0, fat: 5, calories: 70 });
    const { reply, today, bot } = await editing({ "rice and egg, not fried rice": { kind: "food", foods: [rice, egg] } });

    const replies = await reply("rice and egg, not fried rice");

    expect(replies[0]!.text).toContain("🔄 Paneer curry → Rice + Egg");
    expect(replies[0]!.text).toContain("• Rice (1 plate): 4p 45c 0f · 200 kcal (⚠️ Estimate: no source found)");
    expect(replies[0]!.text).toContain("• Egg (1 egg): 6p 0c 5f · 70 kcal (⚠️ Estimate: no source found)");
    expect(replies[0]!.text).toContain("Day total: 10p 45c 5f · 272 kcal");
    expect(replies[0]!.buttons!.map((b) => b[0]!.text)).toEqual(["Edit Rice", "Edit Egg"]);
    const view = await today();
    expect(view).toContain("Rice");
    expect(view).toContain("Egg");
    // The new Food Entries are editable like any other.
    const [prompt] = await bot.handle(buttonTap(111, editData(replies[0]!, 1)), later(3));
    expect(prompt!.text).toContain("Egg (1 egg)");
  });

  it("leaves later Meals with the old Food alone", async () => {
    const { reply, bot } = await editing({ tofu: { kind: "food", foods: [TOFU] } });
    await reply("tofu");

    const [again] = await bot.handle(privateText(111, "paneer"), later(10));

    expect(again!.text).toContain("• Paneer curry (1 plate): 20p 10c 25f · 345 kcal (⚠️ Estimate: no source found)");
  });

  it("applies together with other changes or not at all", async () => {
    const { reply, today } = await editing({
      "tofu and remove the pizza": [{ kind: "food", foods: [TOFU] }, { kind: "delete", target: "named", name: "pizza" }],
    });

    const replies = await reply("tofu and remove the pizza");

    expect(replies[0]!.text).toContain("pizza");
    expect(replies[0]!.text).toContain("nothing changed");
    const view = await today();
    expect(view).toContain("Paneer curry");
    expect(view).not.toContain("Tofu");
  });

  const RICE = food("Rice", { carbohydrate: 45, protein: 4, fat: 0, calories: 200 });
  const EGG = food("Egg", { quantity: "1 egg", protein: 6, carbohydrate: 0, fat: 5, calories: 70 });

  it("puts the new Foods where the old one was", async () => {
    const { reply, today } = await editing({ "rice and egg": { kind: "food", foods: [RICE, EGG] } });
    await reply("rice and egg");

    const view = await today();

    expect(view.indexOf("Rice")).toBeGreaterThan(-1);
    expect(view.indexOf("Rice")).toBeLessThan(view.indexOf("Egg"));
    expect(view.indexOf("Egg")).toBeLessThan(view.indexOf("Coke Zero"));
  });

  it("lets a later change in the same Edit remove one of the new Foods", async () => {
    const { reply, today } = await editing({
      "rice and egg, no egg": [{ kind: "food", foods: [RICE, EGG] }, { kind: "delete", target: "named", name: "egg" }],
    });

    const replies = await reply("rice and egg, no egg");

    expect(replies[0]!.text).toContain("🗑️");
    expect(replies[0]!.buttons!.map((b) => b[0]!.text)).toEqual(["Edit Rice"]);
    const view = await today();
    expect(view).toContain("Rice");
    expect(view).not.toContain("Egg");
  });

  it("leaves no Edit buttons for new Foods when the same Edit deletes the whole Meal", async () => {
    const { reply, today } = await editing({
      "rice and egg, delete all": [{ kind: "food", foods: [RICE, EGG] }, { kind: "delete", target: "meal" }],
    });

    const replies = await reply("rice and egg, delete all");

    expect(replies[0]!.buttons).toBeUndefined();
    expect(await today()).not.toContain("Rice");
  });

  it("is not understood when the Edit holds two Food Corrections, and changes nothing", async () => {
    const { reply, today } = await editing({ both: [{ kind: "food", foods: [RICE] }, { kind: "food", foods: [EGG] }] });

    const replies = await reply("both");

    expect(replies[0]!.text).toContain("couldn't work out which food");
    expect(await today()).toContain("Paneer curry");
  });

  it("is not understood when several Foods come with a portion, which would resize only one, and changes nothing", async () => {
    const { reply, today } = await editing({
      "rice and egg, half": [{ kind: "food", foods: [RICE, EGG] }, { kind: "portion", quantity: "0.5 plate", scale: 0.5 }],
    });

    const replies = await reply("rice and egg, half");

    expect(replies[0]!.text).toContain("couldn't work out which food");
    expect(await today()).toContain("Paneer curry");
  });

  it("is not understood when several Foods come with a nutrition fix meant for the whole, and stores no correction", async () => {
    const { reply, today } = await editing({
      "rice and egg, 400 kcal": [{ kind: "food", foods: [RICE, EGG] }, { kind: "nutrition", facts: { calories: 400 } }],
    });

    const replies = await reply("rice and egg, 400 kcal");

    expect(replies[0]!.text).toContain("couldn't work out which food");
    expect(await today()).toContain("Paneer curry");
  });

  it("is not understood when it also deletes the tapped Food Entry or the whole Meal, and changes nothing", async () => {
    for (const target of ["foodEntry", "meal"] as const) {
      const { reply, today } = await editing({
        "rice and egg, delete": [{ kind: "food", foods: [RICE, EGG] }, { kind: "delete", target }],
      });

      const replies = await reply("rice and egg, delete");

      expect(replies[0]!.text).toContain("couldn't work out which food");
      expect(await today()).toContain("Paneer curry");
    }
  });

  it("lets a move in the same Edit name one of the new Foods, or take the whole Meal with them", async () => {
    const { reply, bot } = await editing({
      "rice and egg, the egg was yesterday": [
        { kind: "food", foods: [RICE, EGG] },
        { kind: "move", target: "named", name: "egg", day: "2026-12-03" },
      ],
      "rice and egg, all yesterday": [
        { kind: "food", foods: [RICE, EGG] },
        { kind: "move", target: "meal", day: "2026-12-03" },
      ],
    });

    const [moved] = await reply("rice and egg, the egg was yesterday");

    expect(moved!.text).toContain("📅 moved to");
    expect(moved!.buttons!.map((b) => b[0]!.data)).toSatisfy((all: string[]) => all.every((d) => /^edit:\d+$/.test(d)));
    const [yesterday] = await bot.handle(privateText(111, "/day 2026-12-03"), later(6));
    expect(yesterday!.text).toContain("Egg");
    expect(yesterday!.text).not.toContain("Rice");
  });

  it("gives real Edit buttons when the same Edit moves the whole Meal", async () => {
    const { reply } = await editing({
      "rice and egg, all yesterday": [
        { kind: "food", foods: [RICE, EGG] },
        { kind: "move", target: "meal", day: "2026-12-03" },
      ],
    });

    const [moved] = await reply("rice and egg, all yesterday");

    expect(moved!.buttons!.map((b) => b[0]!.text)).toEqual(["Edit Rice", "Edit Egg", "Edit Coke Zero"]);
    for (const row of moved!.buttons!) expect(row[0]!.data).toMatch(/^edit:\d+$/);
  });

  it("applies a Preparation Correction as a change on top of the new Food's numbers, in one Edit", async () => {
    const { reply, today } = await editing({
      "tofu, fried in oil": [
        { kind: "food", foods: [TOFU] },
        { kind: "preparation", protein: 0, carbohydrate: 0, fat: 15, calories: 135, wording: "fried in oil" },
      ],
    });

    const [replied] = await reply("tofu, fried in oil");

    expect(replied!.text).toContain("12p 3c 7f · 120 kcal → 12p 3c 22f · 255 kcal");
    const view = await today();
    expect(view).toContain("Tofu");
    expect(view).not.toContain("Paneer curry");
    expect(view).toContain("  12p 3c 22f · 255 kcal");
    expect(view).toContain("🍳 fried in oil · Tofu");
  });

  it("applies the change the same however the reading orders the two", async () => {
    const { reply, today } = await editing({
      "fried tofu": [
        { kind: "preparation", protein: 0, carbohydrate: 0, fat: 15, calories: 135, wording: "fried in oil" },
        { kind: "food", foods: [TOFU] },
      ],
    });

    await reply("fried tofu");

    expect(await today()).toContain("  12p 3c 22f · 255 kcal");
  });

  it("clamps the change to 0 on the new Food's numbers", async () => {
    const { reply, today } = await editing({
      "tofu, no sauce": [
        { kind: "food", foods: [TOFU] },
        { kind: "preparation", protein: 0, carbohydrate: 0, fat: -20, calories: -200, wording: "no sauce" },
      ],
    });

    await reply("tofu, no sauce");

    expect(await today()).toContain("  12p 3c 0f · 0 kcal");
  });

  it("refuses an implausible preparation change in the same Edit, so the Food is not corrected either", async () => {
    const { reply, today } = await editing({
      "tofu, swimming in oil": [
        { kind: "food", foods: [TOFU] },
        { kind: "preparation", protein: 0, carbohydrate: 0, fat: 400, calories: 3600, wording: "swimming in oil" },
      ],
    });

    const [replied] = await reply("tofu, swimming in oil");

    expect(replied!.text).toContain("nothing changed");
    expect(await today()).toContain("Paneer curry");
  });

  it("is not understood when a Preparation Correction goes with several new Foods", async () => {
    const { reply, today } = await editing({
      "rice and egg, oily": [
        { kind: "food", foods: [RICE, EGG] },
        { kind: "preparation", protein: 0, carbohydrate: 0, fat: 15, calories: 135, wording: "oily" },
      ],
    });

    const replies = await reply("rice and egg, oily");

    expect(replies[0]!.text).toContain("couldn't work out which food");
    expect(await today()).toContain("Paneer curry");
  });

  it("clears the Preparation Correction, which described the old Food, and keeps the Note", async () => {
    const edits: Record<string, ScriptedEdit> = {
      "oily, for lunch": [
        { kind: "preparation", protein: 0, carbohydrate: 0, fat: 15, calories: 135, wording: "a lot of oil" },
        { kind: "note", text: "for lunch" },
      ],
      tofu: { kind: "food", foods: [TOFU] },
    };
    const { bot } = await createRecordingTestBot(LUNCH, { model: scriptedModel(LUNCH, edits) });
    const [meal] = await bot.handle(privateText(111, "paneer"), NOON);
    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    await bot.handle(privateText(111, "oily, for lunch"), later(2));
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain("a lot of oil");
    await bot.handle(buttonTap(111, editData(meal!, 0)), later(4));

    await bot.handle(privateText(111, "tofu"), later(5));

    const view = (await bot.handle(privateText(111, "/today"), later(6)))[0]!.text;
    expect(view).toContain("Tofu");
    expect(view).not.toContain("a lot of oil");
    expect(view).toContain("📝 for lunch");
  });

  it("doesn't ask 'portion or nutrition?' about a Food Entry the same Edit renames, and changes nothing", async () => {
    const ambiguous = { kind: "ambiguous", portion: { quantity: "30 g", scale: 0.5 }, facts: { protein: 30 } } as const;
    const { reply, today } = await editing({ "tofu, 30g": [{ kind: "food", foods: [TOFU] }, ambiguous] });

    const replies = await reply("tofu, 30g");

    expect(replies[0]!.buttons).toBeUndefined();
    expect(replies[0]!.text).toContain("left Paneer curry as it was");
    expect(await today()).toContain("Paneer curry");
  });

  it("refuses a Food with no name, and changes nothing", async () => {
    const { reply, today } = await editing({ blank: { kind: "food", foods: [{ ...TOFU, name: "  " }] } });

    const replies = await reply("blank");

    expect(replies[0]!.text).toContain("nothing changed");
    expect(await today()).toContain("Paneer curry");
  });

  it("uses the Nutrition Correction the User made earlier for the new Food", async () => {
    const edits: Record<string, ScriptedEdit> = {
      "it has 40g protein": { kind: "nutrition", facts: { protein: 40 } },
      "it was tofu": { kind: "food", foods: [TOFU] },
    };
    const { bot } = await createRecordingTestBot(LUNCH, { model: scriptedModel(LUNCH, edits) });
    // The User corrects the Tofu they logged first.
    const [tofuMeal] = await bot.handle(privateText(111, "tofu"), NOON);
    await bot.handle(buttonTap(111, editData(tofuMeal!, 0)), later(1));
    await bot.handle(privateText(111, "it has 40g protein"), later(2));
    const [meal] = await bot.handle(privateText(111, "paneer"), later(3));
    await bot.handle(buttonTap(111, editData(meal!, 0)), later(4));

    const replies = await bot.handle(privateText(111, "it was tofu"), later(5));

    expect(replies[0]!.text).toContain("🔄 Paneer curry → Tofu (1 plate): 40p");
    expect(replies[0]!.text).toContain("your Nutrition Correction");
  });
});
