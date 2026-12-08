import { describe, expect, it, onTestFinished } from "vitest";
import { createBotCore } from "../src/core/bot.ts";
import { migrate } from "../src/db/migrate.ts";
import {
  buttonTap,
  createRecordingTestBot,
  privateLocation,
  privatePhoto,
  privateText,
  scriptedModel,
  testDatabase,
} from "./harness.ts";

const egg = [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];

const limitReached = (limit: number) =>
  `You've used all ${limit} of today's AI requests, so I couldn't handle that message. ` +
  "They reset at midnight (00:00 Asia/Singapore time).";

describe("the daily model-call limit", () => {
  it("at the limit, replies with when it resets and asks the model nothing", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 2 });
    const now = new Date("2026-12-04T05:00:00Z");

    await bot.handle(privateText(111, "egg"), now);
    await bot.handle(privateText(111, "egg"), now);
    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([{ text: limitReached(2) }]);
    expect(modelCalls).toHaveLength(2);
  });

  it("counts a food photo's two model calls: checking it for a label, then splitting the Meal", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg, "": egg }, { modelCallsPerDay: 2 });
    const now = new Date("2026-12-04T05:00:00Z");
    const image = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;

    const first = await bot.handle(privatePhoto(111, image), now);
    const second = await bot.handle(privatePhoto(111, image), now);
    const text = await bot.handle(privateText(111, "egg"), now);

    expect(first[0]!.text).toContain("Logged:");
    expect(second).toEqual([{ text: limitReached(2) }]);
    expect(text).toEqual([{ text: limitReached(2) }]);
    expect(modelCalls.map((call) => call.method)).toEqual(["readLabel", "splitMeal"]);
  });

  it("names a time zone set at sea as a UTC offset in the reset time", async () => {
    const { bot: limited } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 1 });
    const now = new Date("2026-12-04T05:00:00Z");
    await limited.handle(privateLocation(111, 0, -140), now); // Etc/GMT+9, which is UTC-9
    await limited.handle(privateText(111, "egg"), now);
    const replies = await limited.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([
      {
        text:
          "You've used all 1 of today's AI requests, so I couldn't handle that message. " +
          "They reset at midnight (00:00 UTC-9 time).",
      },
    ]);
  });

  it("counts the model call that reads a reply to an Edit tap", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 1 });
    const now = new Date("2026-12-04T05:00:00Z");

    const [meal] = await bot.handle(privateText(111, "egg"), now);
    await bot.handle(buttonTap(111, meal!.buttons![0]![0]!.data), now);
    const replies = await bot.handle(privateText(111, "a bigger one"), now);

    expect(replies).toEqual([{ text: limitReached(1) }]);
    expect(modelCalls.map((call) => call.method)).toEqual(["splitMeal"]);
  });

  it("resets at midnight in the User's time zone", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 1 });

    await bot.handle(privateText(111, "egg"), new Date("2026-12-04T01:00:00Z")); // 09:00 on 4 Dec, UTC+8
    const lastMinute = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T15:59:00Z")); // 23:59
    const nextDay = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T16:00:00Z")); // 00:00 on 5 Dec

    expect(lastMinute).toEqual([{ text: limitReached(1) }]);
    expect(nextDay[0]!.text).toContain("Logged:");
    expect(modelCalls).toHaveLength(2);
  });

  it("counts each User separately", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 1 });
    const now = new Date("2026-12-04T05:00:00Z");

    await bot.handle(privateText(111, "egg"), now);
    const other = await bot.handle(privateText(222, "egg"), now);
    const firstAgain = await bot.handle(privateText(111, "egg"), now);

    expect(other[0]!.text).toContain("Logged:");
    expect(firstAgain).toEqual([{ text: limitReached(1) }]);
    expect(modelCalls).toHaveLength(2);
  });

  it("doesn't count commands or group chats, which never reach the model", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 1 });
    const now = new Date("2026-12-04T05:00:00Z");

    await bot.handle(privateText(111, "/start"), now);
    await bot.handle({ kind: "text", chat: { type: "group" }, from: { id: 111 }, messageId: 1, text: "egg" }, now);
    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies[0]!.text).toContain("Logged:");
    expect(modelCalls).toHaveLength(1);
  });

  it("counts a model call that fails", async () => {
    // The scripted model throws for text it has no answer for.
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 1 });
    const now = new Date("2026-12-04T05:00:00Z");

    await expect(bot.handle(privateText(111, "unscripted"), now)).rejects.toThrow();
    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([{ text: limitReached(1) }]);
    expect(modelCalls).toHaveLength(1);
  });

  it("allows 50 model calls per Day by default", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg });
    const now = new Date("2026-12-04T05:00:00Z");

    for (let i = 0; i < 50; i++) await bot.handle(privateText(111, "egg"), now);
    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([{ text: limitReached(50) }]);
    expect(modelCalls).toHaveLength(50);
  });

  it("asks the model nothing when the limit is 0", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 0 });

    const replies = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T05:00:00Z"));

    expect(replies).toEqual([{ text: "AI requests are turned off, so I couldn't handle that message." }]);
    expect(modelCalls).toHaveLength(0);
  });

  it.each([-1, 2.5])("refuses a limit of %s when the bot is created", async (modelCallsPerDay) => {
    await expect(createRecordingTestBot({ egg }, { modelCallsPerDay })).rejects.toThrow("modelCallsPerDay");
  });

  it("works with a model port whose methods are read-only", async () => {
    const db = testDatabase();
    onTestFinished(() => db.close());
    await migrate(db);
    const bot = createBotCore({ db, model: Object.freeze(scriptedModel({ egg })) });

    const replies = await bot.handle(privateText(111, "egg"), new Date("2026-12-04T05:00:00Z"));

    expect(replies[0]!.text).toContain("Logged:");
  });

  it("lets only the limit's worth of concurrent messages through", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ egg }, { modelCallsPerDay: 2 });
    const now = new Date("2026-12-04T05:00:00Z");

    const replies = await Promise.all(Array.from({ length: 5 }, () => bot.handle(privateText(111, "egg"), now)));

    expect(replies.filter(([reply]) => reply!.text.startsWith("Logged:"))).toHaveLength(2);
    expect(replies.filter(([reply]) => reply!.text === limitReached(2))).toHaveLength(3);
    expect(modelCalls).toHaveLength(2);
  });
});
