import { describe, expect, it } from "vitest";
import { createTestBot, privateText } from "./harness.ts";

describe("logging a text Meal", () => {
  it("logs one Food Entry per food in the message and replies with each Food Entry and the Day total", async () => {
    const bot = await createTestBot({
      "chicken rice and a coke zero": [
        { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 620 },
        { name: "Coke Zero", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 1 },
      ],
    });

    const replies = await bot.handle(
      privateText(111, "chicken rice and a coke zero"),
      new Date("2026-12-04T05:00:00Z"),
    );

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toBe(
      [
        "Logged:",
        "• Chicken rice (1 plate): 30p 80c 20f · 620 kcal (estimate)",
        "• Coke Zero (330 ml): 0p 0c 0f · 1 kcal (estimate)",
        "",
        "Day total: 30p 80c 20f · 621 kcal",
      ].join("\n"),
    );
  });

  it("adds Meals on the same Day together and starts a new Day at midnight UTC+8", async () => {
    const bot = await createTestBot({
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
    });

    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T01:00:00Z")); // 09:00 on 4 Dec
    const lastOfDay = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T15:59:00Z")); // 23:59
    const firstOfNext = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T16:00:00Z")); // 00:00 on 5 Dec

    expect(lastOfDay[0]!.text).toContain("Day total: 12p 0c 10f · 140 kcal");
    expect(firstOfNext[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("works out Calories as 4/4/9 when the model doesn't give them", async () => {
    const bot = await createTestBot({
      "protein bar": [{ name: "Protein bar", quantity: "1 bar", protein: 20, carbohydrate: 25, fat: 8, calories: null }],
    });

    const replies = await bot.handle(privateText(111, "protein bar"), new Date("2026-12-04T05:00:00Z"));

    // 20×4 + 25×4 + 8×9 = 252
    expect(replies[0]!.text).toContain("• Protein bar (1 bar): 20p 25c 8f · 252 kcal (estimate)");
    expect(replies[0]!.text).toContain("Day total: 20p 25c 8f · 252 kcal");
  });

  it("ignores messages in group chats", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(
      { kind: "text", chat: { type: "group" }, from: { id: 111 }, messageId: 1, text: "chicken rice" },
      new Date("2026-12-04T05:00:00Z"),
    );

    expect(replies).toEqual([]);
  });

  it("logs nothing when the message contains no food", async () => {
    const bot = await createTestBot({
      hi: [],
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");

    const replies = await bot.handle(privateText(111, "hi"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([{ text: "I couldn't find any food in that. Tell me what you ate, e.g. \"2 eggs and toast\"." }]);
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("refuses a Meal whose reply would be too long for Telegram, and logs nothing", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      name: `Very long hawker stall dish name number ${i}`,
      quantity: "1 plate",
      protein: 1,
      carbohydrate: 1,
      fat: 1,
      calories: 17,
    }));
    const bot = await createTestBot({
      "everything I ate": many,
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");

    const replies = await bot.handle(privateText(111, "everything I ate"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([
      { text: "That's too many foods for one message, so I didn't log it. Please send it as a few smaller messages." },
    ]);
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("refuses a Meal with more Food Entries than one reply can carry Edit buttons for, and logs nothing", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      name: `F${i}`,
      quantity: "1",
      protein: 1,
      carbohydrate: 1,
      fat: 1,
      calories: 17,
    }));
    const bot = await createTestBot({
      "a long list": many,
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");

    const replies = await bot.handle(privateText(111, "a long list"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([
      { text: "That's too many foods for one message, so I didn't log it. Please send it as a few smaller messages." },
    ]);
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("doesn't treat commands like /start as a Meal", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const replies = await bot.handle(privateText(111, "/start"), new Date("2026-12-04T05:00:00Z"));

    expect(replies).toEqual([{ text: 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.' }]);
  });

  it("doesn't treat a command with leading whitespace as a Meal", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const replies = await bot.handle(privateText(111, " /start"), new Date("2026-12-04T05:00:00Z"));

    expect(replies).toEqual([{ text: 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.' }]);
  });

  it("logs nothing when the model returns negative Macros or Calories", async () => {
    const bot = await createTestBot({
      "weird food": [{ name: "Weird food", quantity: "1", protein: 6, carbohydrate: 0, fat: -5, calories: -200 }],
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");

    const replies = await bot.handle(privateText(111, "weird food"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([
      { text: "I couldn't work out the nutrition for that, so I didn't log it. Please try describing it differently." },
    ]);
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("logs nothing when Calories worked out from the Macros aren't a real number", async () => {
    const bot = await createTestBot({
      "absurd food": [{ name: "Absurd food", quantity: "1", protein: 1e308, carbohydrate: 1e308, fat: 0, calories: null }],
    });

    const replies = await bot.handle(privateText(111, "absurd food"), new Date("2026-12-04T05:00:00Z"));

    expect(replies).toEqual([
      { text: "I couldn't work out the nutrition for that, so I didn't log it. Please try describing it differently." },
    ]);
  });

  it("keeps each User's Day separate", async () => {
    const bot = await createTestBot({
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");

    await bot.handle(privateText(111, "egg"), now);
    const other = await bot.handle(privateText(222, "egg"), now);

    expect(other[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });
});
