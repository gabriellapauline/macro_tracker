import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import type { EditChange } from "../src/core/model-port.ts";
import { buttonTap, createTestBot, privateDocument, privateText, scriptedModel, type ScriptedEdit } from "./harness.ts";

const NOON = new Date("2026-12-04T04:00:00Z"); // 12:00 on Fri 4 Dec, UTC+8
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
const YESTERDAY = "2026-12-03";

const LUNCH = {
  "chicken rice and a coke zero": [
    { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600 },
    { name: "Coke Zero", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 2 },
  ],
  toast: [{ name: "Toast", quantity: "2 slices", protein: 8, carbohydrate: 30, fat: 2, calories: 170 }],
};

const editData = (reply: Reply, n: number) => reply.buttons![n]![0]!.data;
const HALF = { kind: "portion", quantity: "0.5 plate", scale: 0.5 } as const;
const move = (change: Record<string, unknown>) => ({ kind: "move", day: YESTERDAY, ...change }) as EditChange;
const ALL_LOGGED = /Total\s+30\s+80\s+20\s+602/;

/** Sets a different Target on Thu 3 Dec and Fri 4 Dec, logs lunch on Fri 4 Dec, and taps Edit on its first Food Entry. */
async function editing(edits: Record<string, ScriptedEdit>, beforeTap?: (bot: Awaited<ReturnType<typeof createTestBot>>) => Promise<void>) {
  const bot = await createTestBot(LUNCH, scriptedModel(LUNCH, edits));
  await bot.handle(privateText(111, "/target 100p 200c 60f 2000 kcal"), new Date("2026-12-03T04:00:00Z"));
  await bot.handle(privateText(111, "/target 160p 250c 70f 2200 kcal"), NOON);
  const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);
  await beforeTap?.(bot);
  await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
  const view = async (command: string) => (await bot.handle(privateText(111, command), later(3)))[0]!.text;
  return { bot, view, reply: (text: string) => bot.handle(privateText(111, text), later(2)) };
}

describe("moving a Meal or Food Entry to another Day", () => {
  it('moves the whole tapped Meal on "this was yesterday", and shows both Days', async () => {
    const { reply, view } = await editing({ "this was yesterday": move({ target: "meal" }) });

    const text = (await reply("this was yesterday"))[0]!.text;

    expect(text).toContain("📅 moved to Thu 3 Dec");
    // Both Days' totals and Budgets, each against its own frozen Target.
    expect(text).toContain("Day total (Thu 3 Dec): 30p 80c 20f · 602 kcal");
    expect(text).toContain("Budget (Thu 3 Dec): 70p 120c 40f · 1398 kcal");
    expect(text).toContain("Day total (Fri 4 Dec): 0p 0c 0f · 0 kcal");
    expect(text).toContain("Budget (Fri 4 Dec): 160p 250c 70f · 2200 kcal");
    expect(await view("/today")).not.toContain("Chicken rice");
    const day = await view(`/day ${YESTERDAY}`);
    expect(day).toContain("Logged later");
    expect(day).toContain("Chicken rice (1 plate)");
    expect(day).toContain("Coke Zero (330 ml)");
    expect(day).toMatch(ALL_LOGGED);
  });

  it('moves only the named Food Entry, as a new Meal of its own, on "the coke was yesterday"', async () => {
    const { reply, view } = await editing({ "the coke was yesterday": move({ target: "named", name: "coke" }) });

    const text = (await reply("the coke was yesterday"))[0]!.text;

    expect(text).toContain("📅 moved to Thu 3 Dec");
    expect(text).toContain("Day total (Thu 3 Dec): 0p 0c 0f · 2 kcal");
    expect(text).toContain("Day total (Fri 4 Dec): 30p 80c 20f · 600 kcal");
    const today = await view("/today");
    expect(today).toMatch(/Total\s+30\s+80\s+20\s+600/);
    expect(today).toContain("Chicken rice (1 plate)");
    expect(today).not.toContain("Coke Zero");
    const day = await view(`/day ${YESTERDAY}`);
    expect(day).toContain("Logged later");
    expect(day).toContain("Coke Zero (330 ml)");
    expect(day).not.toContain("Chicken rice");
  });

  it("moves the tapped Food Entry alone when the move targets it", async () => {
    const { reply, view } = await editing({ "that was yesterday": move({ target: "foodEntry" }) });

    await reply("that was yesterday");

    const day = await view(`/day ${YESTERDAY}`);
    expect(day).toContain("Chicken rice (1 plate)");
    expect(day).not.toContain("Coke Zero");
    expect(await view("/today")).toContain("Coke Zero (330 ml)");
  });

  it("moves a Meal's only Food Entry as the whole Meal, leaving no empty Meal behind", async () => {
    const bot = await createTestBot(LUNCH, scriptedModel(LUNCH, { yesterday: move({ target: "foodEntry" }) }));
    const [meal] = await bot.handle(privateText(111, "toast"), NOON);
    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));

    await bot.handle(privateText(111, "yesterday"), later(2));

    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain("Nothing logged.");
    const day = (await bot.handle(privateText(111, `/day ${YESTERDAY}`), later(3)))[0]!.text;
    expect(day.match(/Logged later/g)).toHaveLength(1);
  });

  it("moves a Meal from a past Day to today", async () => {
    const bot = await createTestBot(LUNCH, scriptedModel(LUNCH, { "it was today": move({ target: "meal", day: "2026-12-04" }) }));
    const [meal] = await bot.handle(privateText(111, "yesterday toast"), NOON);
    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));

    const text = (await bot.handle(privateText(111, "it was today"), later(2)))[0]!.text;

    expect(text).toContain("📅 moved to Fri 4 Dec");
    expect((await bot.handle(privateText(111, "/today"), later(3)))[0]!.text).toContain("Toast (2 slices)");
    expect((await bot.handle(privateText(111, `/day ${YESTERDAY}`), later(3)))[0]!.text).not.toContain("Toast");
  });

  it("changes nothing when the Meal is already on that Day", async () => {
    const { reply, view } = await editing({ "it was today": move({ target: "meal", day: "2026-12-04" }) });

    const text = (await reply("it was today"))[0]!.text;

    expect(text).toContain("📅 already on Fri 4 Dec");
    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it("refuses a future Day, naming the part and the reason, and changes nothing", async () => {
    const { reply, view } = await editing({ "for tomorrow": [HALF, move({ target: "meal", day: "2026-12-05" })] });

    const text = (await reply("for tomorrow"))[0]!.text;

    expect(text).toContain("📅 move to Sat 5 Dec failed, so nothing changed");
    expect(text).toMatch(/future/i);
    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it.each(["2026-02-30", "2026-13-01"])("refuses %s, which isn't a real date", async (day) => {
    const { reply, view } = await editing({ "that day": move({ target: "meal", day }) });

    const text = (await reply("that day"))[0]!.text;

    expect(text).toContain("nothing changed");
    expect(text).toMatch(/real date/);
    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it.each(["0000-03-01", "1900-01-01"])("refuses %s, which is too long ago to be meant", async (day) => {
    const { reply, view } = await editing({ "that day": move({ target: "meal", day }) });

    expect((await reply("that day"))[0]!.text).toContain("too long ago");
    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it("refuses a named Food that isn't in the Meal, and changes nothing", async () => {
    const { reply, view } = await editing({ "the laksa was yesterday": move({ target: "named", name: "laksa" }) });

    const text = (await reply("the laksa was yesterday"))[0]!.text;

    expect(text).toContain("laksa");
    expect(text).toContain("nothing changed");
    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it("runs after the other changes, which are made on the Day the Meal was logged", async () => {
    const { reply, view } = await editing({ "half and yesterday": [move({ target: "meal" }), HALF] });

    const lines = (await reply("half and yesterday"))[0]!.text.split("\n");

    expect(lines[0]).toContain("⚖️");
    expect(lines[1]).toContain("📅 moved to Thu 3 Dec");
    expect(await view(`/day ${YESTERDAY}`)).toMatch(/Total\s+15\s+40\s+10\s+302/);
  });

  it("rolls the whole Edit back when the move can't be made", async () => {
    const { reply, view } = await editing({ "half, laksa yesterday": [HALF, move({ target: "named", name: "laksa" })] });

    await reply("half, laksa yesterday");

    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it("deletes a Food Entry and moves the rest in one Edit", async () => {
    const { reply, view } = await editing({
      "no coke, rest yesterday": [{ kind: "delete", target: "named", name: "coke" }, move({ target: "meal" })],
    });

    const text = (await reply("no coke, rest yesterday"))[0]!.text;

    expect(text).toContain("Day total (Thu 3 Dec): 30p 80c 20f · 600 kcal");
    expect(await view("/today")).not.toContain("Chicken rice");
  });

  it("refuses to move a Meal the same Edit deletes", async () => {
    const { reply, view } = await editing({ "bin it, yesterday": [{ kind: "delete", target: "meal" }, move({ target: "meal" })] });

    const text = (await reply("bin it, yesterday"))[0]!.text;

    expect(text).toContain("nothing changed");
    expect(await view("/today")).toMatch(ALL_LOGGED);
  });

  it("lands on an Imported Day beside its Imported Food Entries", async () => {
    const csv = "date,food,quantity,protein,carbs,fat,calories\n2026-12-03,Imported toast,2 slices,8,30,2,170\n";
    const { bot, reply } = await editing({ "this was yesterday": move({ target: "meal" }) }, async (bot) => {
      await bot.handle(privateDocument(111, csv), later(0));
    });

    const text = (await reply("this was yesterday"))[0]!.text;

    expect(text).toContain("Day total (Thu 3 Dec): 38p 110c 22f · 772 kcal");
    const day = (await bot.handle(privateText(111, `/day ${YESTERDAY}`), later(3)))[0]!.text;
    expect(day).toContain("Imported toast");
    expect(day).toContain("Chicken rice (1 plate)");
  });

  it("puts an Edit button on each Food Entry of the moved food", async () => {
    const whole = await editing({ "this was yesterday": move({ target: "meal" }) });
    const named = await editing({ "the coke was yesterday": move({ target: "named", name: "coke" }) });

    expect((await whole.reply("this was yesterday"))[0]!.buttons).toHaveLength(2);
    expect((await named.reply("the coke was yesterday"))[0]!.buttons).toEqual([[expect.objectContaining({ text: expect.stringContaining("Coke Zero") })]]);
  });

  it("moves two Food Entries to different Days in one Edit", async () => {
    const { reply, view } = await editing({
      "coke on tuesday, rest yesterday": [move({ target: "named", name: "coke", day: "2026-12-01" }), move({ target: "meal" })],
    });

    const text = (await reply("coke on tuesday, rest yesterday"))[0]!.text;

    expect(text).toContain("📅 moved to Tue 1 Dec");
    expect(text).toContain("📅 moved to Thu 3 Dec");
    expect(await view("/day 2026-12-01")).toContain("Coke Zero");
    expect(await view(`/day ${YESTERDAY}`)).toContain("Chicken rice");
  });

  it("is applied once when Telegram delivers the reply twice", async () => {
    const { bot, view } = await editing({ "the coke was yesterday": move({ target: "named", name: "coke" }) });

    await Promise.all([
      bot.handle(privateText(111, "the coke was yesterday", 900), later(2)),
      bot.handle(privateText(111, "the coke was yesterday", 900), later(2)),
    ]);

    expect((await view(`/day ${YESTERDAY}`)).match(/Coke Zero/g)).toHaveLength(1);
  });
});
