import { describe, expect, it } from "vitest";
import { fakeTelegramBot, textUpdate } from "./fake-telegram.ts";
import { buttonTap, createTestBot, privateText } from "./harness.ts";

const egg = [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];
const tricky = [{ name: "Mac & <b>cheese", quantity: "1 bowl", protein: 20, carbohydrate: 50, fat: 15, calories: 400 }];
const script = { egg, tricky };
const FRI = new Date("2026-12-04T05:00:00Z"); // Fri 4 Dec, 13:00 in UTC+8
const THU = new Date("2026-12-03T05:00:00Z");

describe("Today view", () => {
  it("lists each Meal and Food Entry with totals, Target and Budget, as HTML", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "/target 160p 250c 70f 2200 kcal"), FRI);
    await bot.handle(privateText(1, "egg"), FRI);
    await bot.handle(privateText(1, "tricky"), FRI);

    const [view] = await bot.handle(privateText(1, "/today"), FRI);

    expect(view!.html).toBe(true);
    expect(view!.text).toContain("Fri 4 Dec");
    expect(view!.text).toContain("Egg (1 large)");
    expect(view!.text).toContain("Mac &amp; &lt;b&gt;cheese (1 bowl)");
    expect(view!.text).not.toContain("<b>cheese");
    expect(view!.text).toMatch(/Total\s+26\s+50\s+20\s+470/);
    expect(view!.text).toMatch(/Target\s+160\s+250\s+70\s+2200/);
    expect(view!.text).toMatch(/Budget\s+134\s+200\s+50\s+1730/);
    expect(view!.buttons).toBeUndefined();
  });

  it("matches the 📅 Today button", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "egg"), FRI);
    const command = await bot.handle(privateText(1, "/today"), FRI);
    const button = await bot.handle(privateText(1, "📅 Today"), FRI);
    expect(button).toEqual(command);
  });

  it("shows totals without a Budget when there is no Target, and says when nothing is logged", async () => {
    const bot = await createTestBot(script);
    const [empty] = await bot.handle(privateText(1, "/today"), FRI);
    expect(empty!.text).toContain("Nothing logged");
    await bot.handle(privateText(1, "egg"), FRI);
    const [view] = await bot.handle(privateText(1, "/today"), FRI);
    expect(view!.text).toMatch(/Total\s+6\s+0\s+5\s+70/);
    expect(view!.text).not.toContain("Budget");
  });

  it("stays within Telegram's message limit for a huge Day", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      name: `Food number ${i}`,
      quantity: "1",
      protein: 1,
      carbohydrate: 1,
      fat: 1,
      calories: 17,
    }));
    const bot = await createTestBot({ many });
    for (let i = 0; i < 12; i++) await bot.handle(privateText(1, "many"), FRI);
    const [view] = await bot.handle(privateText(1, "/today"), FRI);
    expect(view!.text.length).toBeLessThanOrEqual(4096);
    expect(view!.text).toMatch(/Total\s+480/);
  });
});

describe("Day view", () => {
  it("shows a past Day with ◀ ▶ buttons that move between Days", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "egg"), THU);
    await bot.handle(privateText(1, "egg"), FRI);

    const [view] = await bot.handle(privateText(1, "/day 2026-12-03"), FRI);

    expect(view!.html).toBe(true);
    expect(view!.text).toContain("Thu 3 Dec");
    expect(view!.buttons).toEqual([
      [
        { text: "◀ Wed 2 Dec", data: "day:2026-12-02" },
        { text: "Fri 4 Dec ▶", data: "day:2026-12-04" },
      ],
    ]);
    const [next] = await bot.handle(buttonTap(1, "day:2026-12-04"), FRI);
    expect(next!.text).toContain("Fri 4 Dec");
    expect(next!.replace).toBe(true);
    // No ▶ past today.
    expect(next!.buttons).toEqual([[{ text: "◀ Thu 3 Dec", data: "day:2026-12-03" }]]);
  });

  it("accepts 'yesterday' and rejects bad or future dates with a how-to", async () => {
    const bot = await createTestBot(script);
    const [yesterday] = await bot.handle(privateText(1, "/day yesterday"), FRI);
    expect(yesterday!.text).toContain("Thu 3 Dec");
    for (const text of ["/day", "/day banana", "/day 2026-02-31", "/day 2026-12-05"]) {
      const [reply] = await bot.handle(privateText(1, text), FRI);
      expect(reply!.html).toBeUndefined();
      expect(reply!.text).toContain("/day");
    }
  });
});

describe("Meals logged for an earlier Day", () => {
  it("does not show the receipt time as the time eaten", async () => {
    const bot = await createTestBot({ "2 eggs": egg });
    await bot.handle(privateText(1, "yesterday 2 eggs"), FRI);
    const [view] = await bot.handle(privateText(1, "/day yesterday"), FRI);
    expect(view!.text).toContain("Logged later");
    expect(view!.text).not.toContain("13:00");
  });
});

describe("Week view", () => {
  it("compares the last 7 Days, each against its own Target", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "/target 100p 100c 50f 1000 kcal"), new Date("2026-11-30T05:00:00Z"));
    await bot.handle(privateText(1, "egg"), THU);
    await bot.handle(privateText(1, "/target 160p 250c 70f 2200 kcal"), FRI);
    await bot.handle(privateText(1, "egg"), FRI);

    const [view] = await bot.handle(privateText(1, "/week"), FRI);

    expect(view!.html).toBe(true);
    const lines = view!.text.split("\n");
    const row = (label: string) => lines.find((l) => l.startsWith(label))!;
    expect(row("Fri 4")).toMatch(/6\/160\s+0\/250\s+5\/70\s+70\/2200/);
    expect(row("Thu 3")).toMatch(/6\/100\s+0\/100\s+5\/50\s+70\/1000/);
    expect(lines.filter((l) => /^(Sat|Sun|Mon|Tue|Wed|Thu|Fri) \d/.test(l))).toHaveLength(7);
    // Before any Target was set there is nothing to compare with.
    expect(row("Sat 28")).not.toContain("/");
  });

  it("keeps wide cells apart", async () => {
    const bot = await createTestBot(script);
    await bot.handle(privateText(1, "/target 1000p 1000c 100f 2200 kcal"), FRI);
    const [view] = await bot.handle(privateText(1, "/week"), FRI);
    expect(view!.text).toMatch(/0\/1000\s+0\/1000\s+0\/100\s+0\/2200/);
  });

  it("matches the 📊 Week button", async () => {
    const bot = await createTestBot(script);
    expect(await bot.handle(privateText(1, "📊 Week"), FRI)).toEqual(await bot.handle(privateText(1, "/week"), FRI));
  });
});

describe("reply keyboard buttons", () => {
  it("routes 🎯 Targets and ⚙️ Settings like /targets and /timezone without the model", async () => {
    const bot = await createTestBot({});
    expect(await bot.handle(privateText(1, "🎯 Targets"), FRI)).toEqual(await bot.handle(privateText(1, "/targets"), FRI));
    expect(await bot.handle(privateText(1, "⚙️ Settings"), FRI)).toEqual(
      await bot.handle(privateText(1, "/timezone"), FRI),
    );
  });
});

describe("Telegram adapter formatting", () => {
  it("sends HTML replies with parse_mode and plain replies without, with the reply keyboard", async () => {
    const bot = await createTestBot(script);
    const { bot: tg, sent } = fakeTelegramBot(bot);
    await tg.init();
    await tg.handleUpdate(textUpdate("/today"));
    await tg.handleUpdate(textUpdate("/start"));
    const [view, plain] = sent();
    expect(view!.parse_mode).toBe("HTML");
    expect(plain!.parse_mode).toBeUndefined();
    const keyboard = (plain!.reply_markup as { keyboard: { text: string }[][] }).keyboard;
    expect(keyboard.flat().map((b) => b.text)).toEqual(["📅 Today", "📊 Week", "🎯 Targets", "⚙️ Settings"]);
    expect(plain!.reply_markup).toMatchObject({ is_persistent: true, resize_keyboard: true });
  });

  it("edits the message in place when a ◀ ▶ button is tapped", async () => {
    const bot = await createTestBot(script);
    const { bot: tg, calls } = fakeTelegramBot(bot);
    await tg.init();
    const chat = { id: 42, type: "private" as const, first_name: "U" };
    await tg.handleUpdate({
      update_id: 900,
      callback_query: {
        id: "1",
        chat_instance: "x",
        from: { id: 42, is_bot: false, first_name: "U" },
        data: "day:2026-12-03",
        message: { message_id: 5, date: 1_700_000_000, chat, text: "old" },
      },
    });
    const edit = calls.find((c) => c.method === "editMessageText");
    expect(edit!.payload).toMatchObject({ parse_mode: "HTML", message_id: 5 });
    expect(calls.some((c) => c.method === "sendMessage")).toBe(false);
  });
});
