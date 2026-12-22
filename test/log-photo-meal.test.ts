import { describe, expect, it } from "vitest";
import { createTestBot, privatePhoto, privateText, scriptedModel } from "./harness.ts";

const photo = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;
const now = new Date("2026-12-04T05:00:00Z");

describe("logging a food photo", () => {
  it("logs one Food Entry per food in a captioned photo and states the assumption behind each Estimate", async () => {
    const bot = await createTestBot({
      "with extra chilli": [
        {
          name: "Chicken rice",
          quantity: "1 plate",
          protein: 30,
          carbohydrate: 80,
          fat: 20,
          calories: 620,
          assumption: "assumed 1 standard hawker plate",
        },
        {
          name: "Chilli sauce",
          quantity: "1 tbsp",
          protein: 0,
          carbohydrate: 2,
          fat: 1,
          calories: 15,
          assumption: "assumed 1 tablespoon from the caption",
        },
      ],
    });

    const replies = await bot.handle(privatePhoto(111, photo, "with extra chilli"), now);

    expect(replies).toEqual([
      {
        text: [
          "Logged:",
          "• Chicken rice (1 plate): 30p 80c 20f · 620 kcal (⚠️ Estimate: no source found, assumed 1 standard hawker plate)",
          "• Chilli sauce (1 tbsp): 0p 2c 1f · 15 kcal (⚠️ Estimate: no source found, assumed 1 tablespoon from the caption)",
          "",
          "Day total: 30p 82c 21f · 635 kcal",
        ].join("\n"),
        buttons: [[{ text: "Edit Chicken rice", data: "edit:1" }], [{ text: "Edit Chilli sauce", data: "edit:2" }]],
      },
    ]);
  });

  it("logs a photo sent without a caption", async () => {
    const bot = await createTestBot({
      "": [
        {
          name: "Kaya toast",
          quantity: "2 slices",
          protein: 6,
          carbohydrate: 40,
          fat: 12,
          calories: 290,
          assumption: "assumed 2 slices with butter",
        },
      ],
    });

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("• Kaya toast (2 slices): 6p 40c 12f · 290 kcal (⚠️ Estimate: no source found, assumed 2 slices with butter)");
    expect(replies[0]!.text).toContain("Day total: 6p 40c 12f · 290 kcal");
  });

  it("logs nothing and says so when the photo shows no food", async () => {
    const bot = await createTestBot({ "": [] });

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies).toEqual([
      { text: "I couldn't see any food in that photo. Send a photo of your food, or tell me what you ate, e.g. \"2 eggs and toast\"." },
    ]);
  });

  it("logs an album of photos once, from its first photo, and says so", async () => {
    const model = scriptedModel({
      lunch: [{ name: "Laksa", quantity: "1 bowl", protein: 20, carbohydrate: 60, fat: 30, calories: 590, assumption: "assumed 1 standard bowl" }],
    });
    const bot = await createTestBot({}, model);

    const first = await bot.handle({ ...privatePhoto(111, photo, "lunch"), albumId: "album-1" }, now);
    const secondPhoto = { ...privatePhoto(111, photo), albumId: "album-1" };
    const second = await bot.handle(secondPhoto, now);
    const third = await bot.handle({ ...privatePhoto(111, photo), albumId: "album-1" }, now);

    expect(secondPhoto.loads()).toBe(0); // skipped photos are never downloaded
    expect(first).toEqual([
      {
        text: [
          "Logged:",
          "• Laksa (1 bowl): 20p 60c 30f · 590 kcal (⚠️ Estimate: no source found, assumed 1 standard bowl)",
          "",
          "Day total: 20p 60c 30f · 590 kcal",
        ].join("\n"),
        buttons: [[{ text: "Edit Laksa", data: "edit:1" }]],
      },
      { text: "I only looked at the first photo of that album. To log more food, send it in its own message." },
    ]);
    expect(second).toEqual([]);
    expect(third).toEqual([]);
    expect(model.calls).toHaveLength(1);
  });

  it("logs nothing from an album whose first photo shows no food, and says only the first was looked at", async () => {
    const model = scriptedModel({ "the menu": [] });
    const bot = await createTestBot({}, model);

    const first = await bot.handle({ ...privatePhoto(111, photo, "the menu"), albumId: "album-1" }, now);
    const second = await bot.handle({ ...privatePhoto(111, photo), albumId: "album-1" }, now);

    expect(first).toEqual([
      { text: "I couldn't see any food in that photo. Send a photo of your food, or tell me what you ate, e.g. \"2 eggs and toast\"." },
      { text: "I only looked at the first photo of that album. To log more food, send it in its own message." },
    ]);
    expect(second).toEqual([]);
    expect(model.calls).toHaveLength(1);
  });

  it("skips an album's other photos when the first fails (the User is told to try again)", async () => {
    const model = scriptedModel({}); // throws on every Meal
    const bot = await createTestBot({}, model);

    await expect(bot.handle({ ...privatePhoto(111, photo, "lunch"), albumId: "album-1" }, now)).rejects.toThrow();
    const second = await bot.handle({ ...privatePhoto(111, photo), albumId: "album-1" }, now);

    expect(second).toEqual([]);
    expect(model.calls).toHaveLength(1);
  });

  it("skips an album's other photos when downloading the first fails", async () => {
    const bot = await createTestBot({ "": [] });
    const failing = {
      ...privatePhoto(111, photo, "half portion"),
      albumId: "album-1",
      loadImage: () => Promise.reject(new Error("download failed")),
    };

    await expect(bot.handle(failing, now)).rejects.toThrow("download failed");
    const second = { ...privatePhoto(111, photo), albumId: "album-1" };

    expect(await bot.handle(second, now)).toEqual([]);
    expect(second.loads()).toBe(0);
  });

  it("doesn't log a photo captioned with a command", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything
    const command = privatePhoto(111, photo, "/start");

    const replies = await bot.handle(command, now);

    expect(replies).toEqual([{ text: 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.' }]);
    expect(command.loads()).toBe(0);
  });

  it("doesn't log any photo of an album captioned with a command", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const first = await bot.handle({ ...privatePhoto(111, photo, "/start"), albumId: "album-1" }, now);
    const second = await bot.handle({ ...privatePhoto(111, photo), albumId: "album-1" }, now);

    expect(first).toEqual([{ text: 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.' }]);
    expect(second).toEqual([]);
  });

  it("treats a caption of only spaces as no caption", async () => {
    const model = scriptedModel({ "": [] });
    const bot = await createTestBot({}, model);

    await bot.handle(privatePhoto(111, photo, "   "), now);

    expect(model.calls).toEqual([{ text: "", image: photo }]);
  });

  it("logs each album separately", async () => {
    const bot = await createTestBot({
      "": [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70, assumption: "assumed 1 large egg" }],
    });

    await bot.handle({ ...privatePhoto(111, photo), albumId: "album-1" }, now);
    const next = await bot.handle({ ...privatePhoto(111, photo), albumId: "album-2" }, now);

    expect(next[0]!.text).toContain("Day total: 12p 0c 10f · 140 kcal");
  });

  it("gives the model both the photo and its caption", async () => {
    const model = scriptedModel({ "half portion": [] });
    const bot = await createTestBot({}, model);

    await bot.handle(privatePhoto(111, photo, "half portion"), now);

    expect(model.calls).toEqual([{ text: "half portion", image: photo }]);
  });

  it("shows no assumption on a text Meal, even if the model gives one", async () => {
    const bot = await createTestBot({
      egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70, assumption: "assumed 1 large egg" }],
    });

    const replies = await bot.handle(privateText(111, "egg"), now);

    expect(replies[0]!.text).toContain("• Egg (1 large): 6p 0c 5f · 70 kcal (⚠️ Estimate: no source found)\n");
  });

  it("ignores photos in group chats", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const replies = await bot.handle({ ...privatePhoto(111, photo), chat: { type: "group" } }, now);

    expect(replies).toEqual([]);
  });
});
