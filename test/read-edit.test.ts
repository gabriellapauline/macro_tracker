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

const HALF = { kind: "portion", quantity: "0.5 plate", scale: 0.5 } as const;
const NO_COKE = { kind: "delete", target: "named", name: "coke" } as const;

describe("several changes in one Edit", () => {
  it("applies every change and replies with a bullet for each, then the Day total", async () => {
    const { reply, bot } = await editing({ "half, and remove the coke": [HALF, NO_COKE] });

    const replies = await reply("half, and remove the coke");

    expect(replies).toHaveLength(1);
    const lines = replies[0]!.text.split("\n");
    expect(lines[0]).toBe("⚖️ Updated the portion of Chicken rice to 0.5 plate: 15p 40c 10f · 300 kcal");
    expect(lines[1]).toBe("🗑️ Deleted Coke Zero (330 ml).");
    expect(replies[0]!.text).toContain("Day total: 15p 40c 10f · 300 kcal");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain("Total    15   40   10    300");
  });

  it("applies them in the fixed order, not the order they were read in", async () => {
    const { reply } = await editing({ "remove the coke, and half": [NO_COKE, HALF] });

    const lines = (await reply("remove the coke, and half"))[0]!.text.split("\n");

    expect(lines[0]).toContain("⚖️");
    expect(lines[1]).toContain("🗑️");
  });

  it("plans each change on top of the ones before it, so a portion and a Nutrition Correction agree", async () => {
    const { reply } = await editing({ "half, 20g protein": [{ kind: "nutrition", facts: { protein: 20 } }, HALF] });

    const text = (await reply("half, 20g protein"))[0]!.text;

    expect(text).toContain("⚖️ Updated the portion of Chicken rice to 0.5 plate: 15p 40c 10f · 300 kcal");
    expect(text).toContain("🧪 Nutrition Correction saved for Chicken rice (0.5 plate)");
    expect(text).toContain("Day total: 20p 40c 10f");
  });

  it("keeps an Edit button only for the Food Entries still there", async () => {
    const kept = await editing({ both: [HALF, NO_COKE] });
    expect((await kept.reply("both"))[0]!.buttons).toEqual([[expect.objectContaining({ text: expect.stringContaining("Chicken rice") })]]);

    const gone = await editing({ both: [HALF, { kind: "delete", target: "meal" }] });
    expect((await gone.reply("both"))[0]!.buttons ?? []).toEqual([]);
  });

  it("changes nothing, and names the part, when a named Food isn't in the Meal", async () => {
    const { reply, bot } = await editing({ "half, and no laksa": [HALF, { kind: "delete", target: "named", name: "laksa" }] });

    const replies = await reply("half, and no laksa");

    expect(replies[0]!.text).toContain("🗑️");
    expect(replies[0]!.text).toContain("laksa");
    expect(replies[0]!.text).toContain("nothing changed");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("rolls back what was already written when a later part fails", async () => {
    // The second delete finds the Coke already deleted by the first.
    const { reply, bot } = await editing({ "twice": [HALF, NO_COKE, { kind: "delete", target: "named", name: "coke zero" }] });

    const replies = await reply("twice");

    expect(replies[0]!.text).toContain("nothing changed");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("refuses a second delete of the same Food Entry, naming it, and changes nothing", async () => {
    const { reply, bot } = await editing({ twice: [NO_COKE, { kind: "delete", target: "named", name: "coke zero" }] });

    const text = (await reply("twice"))[0]!.text;

    expect(text).toContain("coke zero");
    expect(text).toContain("nothing changed");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("doesn't ask the question when another part also changes the portion or nutrition", async () => {
    const ambiguous = { kind: "ambiguous", portion: { quantity: "0.5 plate", scale: 0.5 }, facts: { protein: 30 } } as const;
    const { reply } = await editing({ both: [ambiguous, HALF] });

    expect((await reply("both"))[0]!.text).not.toContain("Did you mean");
  });

  it("deletes the tapped Food Entry and a named one in the same Edit", async () => {
    const { reply, bot } = await editing({ "this and the coke": [{ kind: "delete", target: "foodEntry" }, NO_COKE] });

    const text = (await reply("this and the coke"))[0]!.text;

    expect(text).toContain("🗑️ Deleted Chicken rice");
    expect(text).toContain("🗑️ Deleted Coke Zero");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).not.toContain("Chicken");
  });

  it("doesn't ask the question about a Food Entry the same reply deletes", async () => {
    const ambiguous = { kind: "ambiguous", portion: { quantity: "2 plates", scale: 2 }, facts: { protein: 30 } } as const;
    const { reply } = await editing({ both: [ambiguous, { kind: "delete", target: "foodEntry" }] });

    expect((await reply("both"))[0]!.text).not.toContain("Did you mean");
  });

  it("refuses a Nutrition Correction on a Food Entry the same Edit deletes, naming the conflict", async () => {
    for (const target of [{ target: "foodEntry" }, { target: "meal" }, { target: "named", name: "chicken rice" }] as const) {
      const { reply, bot } = await editing({ "500 kcal, no wait, remove it": [{ kind: "nutrition", facts: { calories: 500 } }, { kind: "delete", ...target }] });

      const text = (await reply("500 kcal, no wait, remove it"))[0]!.text;

      expect(text).toContain("nothing changed");
      expect(text).toContain("Nutrition Correction");
      expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
    }
  });

  it("lets a whole-Meal delete cover deleting the tapped or a named Food Entry, in either order", async () => {
    const whole = { kind: "delete", target: "meal" } as const;
    for (const other of [{ kind: "delete", target: "foodEntry" }, NO_COKE] as const) {
      for (const changes of [[whole, other], [other, whole]]) {
        const { reply, bot } = await editing({ "everything": [...changes] });

        const text = (await reply("everything"))[0]!.text;

        expect(text).toContain("🗑️ Deleted");
        expect(text).not.toContain("failed");
        expect(text).not.toMatch(/\n\n\n/);
        expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).not.toContain("Chicken");
      }
    }
  });

  it("refuses two portions in one Edit rather than scaling twice", async () => {
    const { reply, bot } = await editing({ "double it, 2 plates": [{ kind: "portion", quantity: "2 plates", scale: 2 }, { kind: "portion", quantity: "2 plates", scale: 2 }] });

    expect((await reply("double it, 2 plates"))[0]!.text).toContain("left Chicken rice as it was");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("uses up the Edit even when it fails, so the next message is a new Meal", async () => {
    const { reply, bot } = await editing({ "no laksa": [HALF, { kind: "delete", target: "named", name: "laksa" }] });
    await reply("no laksa");

    expect((await bot.handle(privateText(111, "delete"), later(3)))[0]!.text).toContain("tap Edit");
  });

  it("applies an Edit delivered twice only once", async () => {
    const { bot } = await editing({ "half, and remove the coke": [HALF, NO_COKE] });

    const [first, second] = await Promise.all([
      bot.handle(privateText(111, "half, and remove the coke", 900), later(2)),
      bot.handle(privateText(111, "half, and remove the coke", 900), later(2)),
    ]);

    expect([first![0]!.text, second![0]?.text ?? ""].filter((t) => t.includes("Updated the portion"))).toHaveLength(1);
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain("Total    15   40   10    300");
  });

  it("says coming soon when one of them isn't built yet, and applies none", async () => {
    const { reply, bot } = await editing({ both: [HALF, { kind: "note", text: "for lunch" }] });

    expect((await reply("both"))[0]!.text).toContain("Coming soon");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain(UNCHANGED);
  });

  it("asks the question for an ambiguous part, applies nothing until it's answered, then applies all", async () => {
    const ambiguous = { kind: "ambiguous", portion: { quantity: "0.5 plate", scale: 0.5 }, facts: { protein: 30 } } as const;
    const { reply, bot } = await editing({ "30g, and remove the coke": [ambiguous, NO_COKE] });

    const asked = await reply("30g, and remove the coke");

    expect(asked[0]!.text).toContain("Did you mean a different portion, or different nutrition");
    expect(asked[0]!.text).toContain("Nothing changes until you answer");
    expect(asked[0]!.text).toContain("🗑️ remove coke");

    const answered = await bot.handle(buttonTap(111, "nc:portion"), later(4));

    expect(answered[0]!.text).toContain("⚖️ Updated the portion of Chicken rice to 0.5 plate");
    expect(answered[0]!.text).toContain("🗑️ Deleted Coke Zero");
    expect((await bot.handle(privateText(111, "/today"), later(5)))[0]!.text).toContain("Total    15   40   10    300");
  });

  it("doesn't ask the question when another part already fails", async () => {
    const ambiguous = { kind: "ambiguous", portion: { quantity: "0.5 plate", scale: 0.5 }, facts: { protein: 30 } } as const;
    const { reply } = await editing({ "30g, no laksa": [ambiguous, { kind: "delete", target: "named", name: "laksa" }] });

    const replies = await reply("30g, no laksa");

    expect(replies[0]!.text).not.toContain("Did you mean");
    expect(replies[0]!.text).toContain("laksa");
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
