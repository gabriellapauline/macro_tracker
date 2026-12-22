import { describe, expect, it } from "vitest";
import { createTestBot, privatePhoto, privateText } from "./harness.ts";

const egg = [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];
const twoEggs = [{ name: "Egg", quantity: "2 large", protein: 12, carbohydrate: 0, fat: 10, calories: 140 }];

describe("logging a Meal for a past Day", () => {
  it("logs 'yesterday I had…' on the previous Day and shows that Day's total", async () => {
    const bot = await createTestBot({ egg, "I had 2 eggs": twoEggs });

    await bot.handle(privateText(111, "egg"), new Date("2026-12-03T05:00:00Z")); // 3 Dec in UTC+8
    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T05:00:00Z")); // 4 Dec
    const replies = await bot.handle(privateText(111, "yesterday I had 2 eggs"), new Date("2026-12-04T06:00:00Z"));
    const today = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T07:00:00Z"));

    expect(replies).toEqual([
      {
        text: [
          "Logged to yesterday, Thu 3 Dec:",
          "• Egg (2 large): 12p 0c 10f · 140 kcal (⚠️ Estimate: no source found)",
          "",
          "Day total (Thu 3 Dec): 18p 0c 15f · 210 kcal",
        ].join("\n"),
        buttons: [[{ text: "Edit Egg", data: "edit:3" }]],
      },
    ]);
    expect(today[0]!.text).toContain("Day total: 12p 0c 10f · 140 kcal");
  });

  it("logs a photo captioned 'yesterday' on the previous Day, sending the model no caption", async () => {
    const bot = await createTestBot({ "": twoEggs, "my lunch": egg });
    const image = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;
    const now = new Date("2026-12-04T06:00:00Z");

    const bare = await bot.handle(privatePhoto(111, image, "yesterday"), now);
    const withMeal = await bot.handle(privatePhoto(111, image, "my lunch yesterday"), now);

    expect(bare[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
    expect(withMeal[0]!.text).toContain("Day total (Thu 3 Dec): 18p 0c 15f · 210 kcal");
  });

  it("understands 'yesterday' anywhere in the message, in any case", async () => {
    const bot = await createTestBot({ "I had 2 eggs": twoEggs, "2 eggs for breakfast": twoEggs });
    const now = new Date("2026-12-04T06:00:00Z");

    const atEnd = await bot.handle(privateText(111, "I had 2 eggs yesterday."), now);
    const withPunctuation = await bot.handle(privateText(111, "Yesterday: 2 eggs for breakfast"), now);

    expect(atEnd[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
    expect(withPunctuation[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
    expect(withPunctuation[0]!.text).toContain("Day total (Thu 3 Dec): 24p 0c 20f · 280 kcal");
  });

  it("logs 'the day before yesterday' two Days back", async () => {
    const bot = await createTestBot({ "I had 2 eggs": twoEggs });

    const replies = await bot.handle(
      privateText(111, "the day before yesterday I had 2 eggs"),
      new Date("2026-12-04T06:00:00Z"),
    );

    expect(replies[0]!.text).toMatch(/^Logged to the day before yesterday, Wed 2 Dec:/);
    expect(replies[0]!.text).toContain("Day total (Wed 2 Dec): 12p 0c 10f · 140 kcal");
  });

  it("works out yesterday in the User's time zone, just after their midnight", async () => {
    const bot = await createTestBot({ egg, "I had 2 eggs": twoEggs });
    await bot.handle(privateText(111, "/timezone London"), new Date("2026-12-04T10:00:00Z"));

    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T20:00:00Z")); // 20:00 on 4 Dec in London
    // 00:30 on 5 Dec in London.
    const replies = await bot.handle(privateText(111, "yesterday I had 2 eggs"), new Date("2026-12-05T00:30:00Z"));

    expect(replies[0]!.text).toMatch(/^Logged to yesterday, Fri 4 Dec:/);
    expect(replies[0]!.text).toContain("Day total (Fri 4 Dec): 18p 0c 15f · 210 kcal");
  });

  it("logs 'yesterday' sent just before the User's midnight on the Day before", async () => {
    const bot = await createTestBot({ "I had 2 eggs": twoEggs });
    await bot.handle(privateText(111, "/timezone London"), new Date("2026-12-04T10:00:00Z"));

    // 23:30 on 4 Dec in London, but already 07:30 on 5 Dec in UTC+8.
    const replies = await bot.handle(privateText(111, "yesterday I had 2 eggs"), new Date("2026-12-04T23:30:00Z"));

    expect(replies[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
  });

  it("logs a Meal about yesterday's leftovers on today", async () => {
    const bot = await createTestBot({ "yesterday's leftover pizza": egg });

    const replies = await bot.handle(privateText(111, "yesterday's leftover pizza"), new Date("2026-12-04T06:00:00Z"));

    expect(replies[0]!.text).toMatch(/^Logged:/);
    expect(replies[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("logs on today when 'yesterday' compares with or refers back to it", async () => {
    const bot = await createTestBot({
      "same breakfast as yesterday, 2 eggs": twoEggs,
      "2 eggs, same as yesterday": twoEggs,
      "2 eggs, more than yesterday": twoEggs,
    });
    const now = new Date("2026-12-04T06:00:00Z");

    for (const text of ["same breakfast as yesterday, 2 eggs", "2 eggs, same as yesterday", "2 eggs, more than yesterday"]) {
      const replies = await bot.handle(privateText(111, text), now);
      expect(replies[0]!.text, text).toMatch(/^Logged:/);
    }
  });

  it("logs nothing and asks for one message per Day when a message names yesterday and today", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything
    const now = new Date("2026-12-04T06:00:00Z");

    for (const text of [
      "Yesterday 2 eggs, today pizza",
      "Yesterday was rest day, today 2 eggs",
      "yesterday I skipped lunch so 2 eggs this morning",
      "yesterday was 2 eggs, now pizza",
    ]) {
      const replies = await bot.handle(privateText(111, text), now);
      expect(replies, text).toEqual([
        { text: "That mentions more than one Day. Please send each Day's Meal as its own message." },
      ]);
    }
  });

  it("logs on today when the message compares with an earlier Day", async () => {
    const messages = [
      "same as the day before yesterday",
      "2 eggs, like on yesterday",
      "leftovers from the day before yesterday",
      "2 eggs, same breakfast as I had yesterday",
    ];
    const bot = await createTestBot(Object.fromEntries(messages.map((text) => [text, twoEggs])));
    const now = new Date("2026-12-04T06:00:00Z");

    for (const text of messages) {
      const replies = await bot.handle(privateText(111, text), now);
      expect(replies[0]!.text, text).toMatch(/^Logged:/);
    }
  });

  it("understands a time of day or a meal name after 'yesterday'", async () => {
    const bot = await createTestBot({ "2 eggs": twoEggs, pizza: egg, "I had 2 eggs": twoEggs });
    const now = new Date("2026-12-04T06:00:00Z");

    for (const text of ["2 eggs yesterday afternoon", "pizza yesterday for dinner", "Yesterday morning, I had 2 eggs"]) {
      const replies = await bot.handle(privateText(111, text), now);
      expect(replies[0]!.text, text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
    }
  });

  it("understands yesterday's meals, brackets and clock times", async () => {
    const messages: Record<string, string> = {
      "2 eggs for yesterday's lunch": "2 eggs",
      "yesterday's dinner: pasta": "pasta",
      "2 eggs (yesterday)": "2 eggs",
      "2 eggs yesterday at 10pm": "2 eggs",
      "Yesterday: leftovers pizza": "leftovers pizza",
    };
    const bot = await createTestBot(Object.fromEntries(Object.values(messages).map((text) => [text, twoEggs])));
    const now = new Date("2026-12-04T06:00:00Z");

    for (const text of Object.keys(messages)) {
      const replies = await bot.handle(privateText(111, text), now);
      expect(replies[0]!.text, text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
    }
  });

  it("logs nothing and asks for one message per Day when a message names two different Days", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const replies = await bot.handle(
      privateText(111, "yesterday, eggs. Toast the day before yesterday"),
      new Date("2026-12-04T06:00:00Z"),
    );

    expect(replies).toEqual([
      { text: "That mentions more than one Day. Please send each Day's Meal as its own message." },
    ]);
  });

  it("doesn't read a word that only starts with 'yesterday' as a past Day", async () => {
    const bot = await createTestBot({ "yesterday-ish eggs": twoEggs });

    const replies = await bot.handle(privateText(111, "yesterday-ish eggs"), new Date("2026-12-04T06:00:00Z"));

    expect(replies[0]!.text).toMatch(/^Logged:/);
  });

  it("takes out every mention of the past Day before asking the model", async () => {
    const bot = await createTestBot({ "2 eggs": twoEggs });
    const now = new Date("2026-12-04T06:00:00Z");

    const dayBefore = await bot.handle(privateText(111, "2 eggs for the day before yesterday"), now);
    const twice = await bot.handle(privateText(111, "yesterday: 2 eggs, yesterday"), now);

    expect(dayBefore[0]!.text).toMatch(/^Logged to the day before yesterday, Wed 2 Dec:/);
    expect(twice[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
  });

  it("asks for the food when the message is only 'yesterday'", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const replies = await bot.handle(privateText(111, "yesterday"), new Date("2026-12-04T06:00:00Z"));

    expect(replies).toEqual([{ text: "I couldn't find any food in that. Tell me what you ate, e.g. \"2 eggs and toast\"." }]);
  });
});
