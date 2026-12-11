import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import type { ModelPort } from "../src/core/model-port.ts";
import { buttonTap, createRecordingTestBot, privateText, scriptedModel, type ScriptedEdit } from "./harness.ts";

const NOON = new Date("2026-12-04T04:00:00Z"); // 12:00 on 4 Dec, UTC+8
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

const LUNCH = {
  "chicken rice and a coke zero": [
    { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600 },
    { name: "Coke Zero", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 2 },
  ],
};
const UNCHANGED = "Total    30   80   20    602"; // the Day in /today

const editData = (reply: Reply, n: number) => reply.buttons![n]![0]!.data;

/** Logs lunch, taps Edit on the nth Food Entry and returns a way to send the reply. */
async function editing(edits: Record<string, ScriptedEdit>, options: { model?: ModelPort; modelCallsPerDay?: number } = {}, n = 0) {
  const model = scriptedModel(LUNCH, edits);
  const { bot, modelCalls } = await createRecordingTestBot(LUNCH, { model: options.model ?? model, modelCallsPerDay: options.modelCallsPerDay });
  const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);
  await bot.handle(buttonTap(111, editData(meal!, n)), later(1));
  return { bot, modelCalls, model, reply: (text: string) => bot.handle(privateText(111, text), later(2)) };
}

describe("every Edit is read by the model first", () => {
  it("costs one model call, and nothing is parsed locally first", async () => {
    // "half" is something the local reader would take; the model's reading wins.
    const { reply, modelCalls } = await editing({ half: { kind: "portion", quantity: "0.4 plate", scale: 0.4 } });

    const replies = await reply("half");

    expect(replies[0]!.text).toContain("Updated the portion of Chicken rice to 0.4 plate: 12p 32c 8f · 240 kcal");
    expect(modelCalls.map((c) => c.method)).toEqual(["splitMeal", "readEdit"]);
  });

  it("gives the model the tapped Food Entry, its Meal, and both Days", async () => {
    const { reply, model } = await editing({ half: { kind: "portion", quantity: "0.5 plate", scale: 0.5 } });

    await reply("half");

    expect(model.editReads).toEqual([
      {
        foodEntry: { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600, source: "estimate" },
        otherFoodEntries: ["Coke Zero"],
        mealDay: "2026-12-04",
        today: "2026-12-04",
        text: "half",
      },
    ]);
  });

  it("deletes the tapped Food Entry, a named one, or the whole Meal as the model reads it", async () => {
    const tapped = await editing({ "get rid of it": { kind: "delete", target: "foodEntry" } });
    expect((await tapped.reply("get rid of it"))[0]!.text).toContain("Deleted Chicken rice (1 plate).");

    const named = await editing({ "no coke": { kind: "delete", target: "named", name: "coke" } });
    const replies = await named.reply("no coke");
    expect(replies[0]!.text).toContain("Deleted Coke Zero (330 ml).");
    expect(replies[0]!.text).toContain("Day total: 30p 80c 20f · 600 kcal");

    const whole = await editing({ "bin lunch": { kind: "delete", target: "meal" } });
    expect((await whole.reply("bin lunch"))[0]!.text).toContain("Deleted the whole meal: Chicken rice, Coke Zero.");
  });

  it("tells the User a named Food Entry isn't in the Meal, and changes nothing", async () => {
    const { reply, bot } = await editing({ "no laksa": { kind: "delete", target: "named", name: "laksa" } });

    expect((await reply("no laksa"))[0]!.text).toContain("laksa");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("applies a Nutrition Correction the model reads", async () => {
    const { reply } = await editing({ "it has 40g protein": { kind: "nutrition", facts: { protein: 40 } } });

    expect((await reply("it has 40g protein"))[0]!.text).toContain("Nutrition Correction saved for Chicken rice");
  });

  it("asks the portion-or-nutrition question for an ambiguous reading, and changes nothing yet", async () => {
    const { reply, bot } = await editing({
      "30g": { kind: "ambiguous", portion: { quantity: "30 g", scale: 0.5 }, facts: { protein: 30 } },
    });

    const replies = await reply("30g");

    expect(replies[0]!.text).toContain("Did you mean a different portion, or different nutrition");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("says it couldn't tell when the model can't, and changes nothing", async () => {
    const { reply, bot } = await editing({ hmm: { kind: "unclear" } });

    expect((await reply("hmm"))[0]!.text).toContain("left Chicken rice as it was");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });
});

describe("kinds of change that aren't built yet", () => {
  const food = { name: "Tofu", quantity: null };
  const kinds: [string, ScriptedEdit, string][] = [
    ["Food Correction", { kind: "food", foods: [food] }, "🔄 Food Correction"],
    [
      "Preparation Correction",
      { kind: "preparation", protein: 30, carbohydrate: 80, fat: 40, calories: 780, wording: "fried in oil" },
      "🍳 Preparation Correction",
    ],
    ["Note", { kind: "note", text: "for lunch" }, "📝 Note"],
    ["add", { kind: "add", foodEntries: [{ name: "Coke", quantity: "1 can", protein: 0, carbohydrate: 39, fat: 0, calories: 140 }] }, "➕"],
    ["move", { kind: "move", target: "meal", day: "2026-12-03" }, "📅"],
  ];

  it.each(kinds)("replies coming soon to a %s, and changes nothing", async (_, change, label) => {
    const { reply, bot } = await editing({ "do it": change });

    const replies = await reply("do it");

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("Coming soon");
    expect(replies[0]!.text).toContain(label);
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });
});

describe("several changes in one Edit", () => {
  it("replies one change at a time for now, and applies none of them", async () => {
    const { reply, bot } = await editing({
      "half, and remove the coke": [
        { kind: "portion", quantity: "0.5 plate", scale: 0.5 },
        { kind: "delete", target: "named", name: "coke" },
      ],
    });

    const replies = await reply("half, and remove the coke");

    expect(replies[0]!.text).toContain("One change at a time");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("says coming soon when one of them isn't built yet", async () => {
    const { reply } = await editing({
      both: [
        { kind: "portion", quantity: "0.5 plate", scale: 0.5 },
        { kind: "note", text: "for lunch" },
      ],
    });

    expect((await reply("both"))[0]!.text).toContain("Coming soon");
  });
});

describe("when the model can't be used", () => {
  const failing = (): ModelPort => ({
    ...scriptedModel(LUNCH),
    readEdit: async () => {
      throw new Error("model is down");
    },
  });

  it("still deletes and halves when the daily model limit is reached", async () => {
    // The Meal used the day's only model call.
    const deleting = await editing({}, { modelCallsPerDay: 1 });
    expect((await deleting.reply("delete"))[0]!.text).toContain("Deleted Chicken rice (1 plate).");

    const halving = await editing({}, { modelCallsPerDay: 1 });
    expect((await halving.reply("half"))[0]!.text).toContain("Updated the portion of Chicken rice to 0.5 plate");

    const named = await editing({}, { modelCallsPerDay: 1 });
    expect((await named.reply("remove the coke"))[0]!.text).toContain("Deleted Coke Zero");
  });

  it("tells the User about the limit when the reply needs the model", async () => {
    const { reply } = await editing({}, { modelCallsPerDay: 1 });

    expect((await reply("it was tofu"))[0]!.text).toContain("AI requests");
  });

  it("still deletes and halves when the call fails", async () => {
    const deleting = await editing({}, { model: failing() });
    expect((await deleting.reply("delete the whole meal"))[0]!.text).toContain("Deleted the whole meal");

    const halving = await editing({}, { model: failing() });
    expect((await halving.reply("half"))[0]!.text).toContain("Updated the portion of Chicken rice to 0.5 plate");
  });

  it("lets a failure through when the reply needs the model, so the Edit stays pending", async () => {
    const { bot } = await editing({}, { model: failing() });

    await expect(bot.handle(privateText(111, "it was tofu"), later(2))).rejects.toThrow("model is down");
    // The Edit wasn't used up: a retry is still the Edit.
    expect((await bot.handle(privateText(111, "delete"), later(3)))[0]!.text).toContain("Deleted Chicken rice");
  });
});
