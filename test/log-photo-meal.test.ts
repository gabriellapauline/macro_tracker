import { describe, expect, it } from "vitest";
import { createTestBot, privatePhoto, scriptedModel } from "./harness.ts";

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
          "• Chicken rice (1 plate): 30p 80c 20f · 620 kcal (estimate, assumed 1 standard hawker plate)",
          "• Chilli sauce (1 tbsp): 0p 2c 1f · 15 kcal (estimate, assumed 1 tablespoon from the caption)",
          "",
          "Day total: 30p 82c 21f · 635 kcal",
        ].join("\n"),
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

    expect(replies[0]!.text).toContain("• Kaya toast (2 slices): 6p 40c 12f · 290 kcal (estimate, assumed 2 slices with butter)");
    expect(replies[0]!.text).toContain("Day total: 6p 40c 12f · 290 kcal");
  });

  it("logs nothing and says so when the photo shows no food", async () => {
    const bot = await createTestBot({ "": [] });

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies).toEqual([{ text: "I couldn't find any food in that. Tell me what you ate, e.g. \"2 eggs and toast\"." }]);
  });

  it("gives the model both the photo and its caption", async () => {
    const model = scriptedModel({ "half portion": [] });
    const bot = await createTestBot({}, model);

    await bot.handle(privatePhoto(111, photo, "half portion"), now);

    expect(model.calls).toEqual([{ text: "half portion", image: photo }]);
  });

  it("ignores photos in group chats", async () => {
    const bot = await createTestBot({}); // the scripted model throws if it is asked anything

    const replies = await bot.handle({ ...privatePhoto(111, photo), chat: { type: "group" } }, now);

    expect(replies).toEqual([]);
  });
});
