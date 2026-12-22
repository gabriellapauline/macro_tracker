import { describe, expect, it } from "vitest";
import { buttonTap, createRecordingTestBot, createTestBot, fakeOfficialFacts, privatePhoto, privateText } from "./harness.ts";

const now = new Date("2026-12-04T05:00:00Z");

const tofu = { name: "Tofu", quantity: "100 g", protein: 8, carbohydrate: 2, fat: 5, calories: 76 };
const egg = { name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 };
const bigMac = {
  name: "McDonald's Big Mac",
  quantity: "1 burger",
  protein: 25,
  carbohydrate: 45,
  fat: 30,
  calories: 590,
  kind: "restaurant" as const,
  servings: 1,
};

describe("nutrition questions", () => {
  it("answers in point form with the Foods' Macros and logs nothing", async () => {
    const bot = await createTestBot({
      "how much protein is in tofu?": { question: [tofu] },
      egg: [egg],
    });

    const replies = await bot.handle(privateText(111, "how much protein is in tofu?"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toBe(
      [
        "🔎 Tofu (100 g)",
        "🥩 Protein: 8 g",
        "🍞 Carbs: 2 g",
        "🧈 Fat: 5 g",
        "🔥 Calories: 76 kcal",
        "📎 Source: ⚠️ Estimate: no source found",
        "",
        "📝 Nothing logged. Ate it? Tap below.",
      ].join("\n"),
    );
    expect(replies[0]!.buttons).toEqual([[{ text: "➕ Log this", data: expect.stringMatching(/^log:\d+$/) }]]);
    // Nothing was logged: the Day total holds only the egg.
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });

  it("answers with a single model call", async () => {
    const { bot, modelCalls } = await createRecordingTestBot({ "protein in tofu?": { question: [tofu] } });

    await bot.handle(privateText(111, "protein in tofu?"), now);

    expect(modelCalls.map((call) => call.method).filter((m) => m !== "findOfficialFacts")).toEqual(["splitMeal"]);
  });

  it("cites the Official Source when there is one", async () => {
    const officialFacts = fakeOfficialFacts({
      "McDonald's Big Mac": {
        brand: "McDonald's",
        product: "Big Mac",
        serving: "1 burger (219 g)",
        protein: 26,
        carbohydrate: 46,
        fat: 28,
        calories: 563,
        url: "https://mcdonalds.example/big-mac",
      },
    });
    const bot = await createTestBot({ "calories in a big mac?": { question: [bigMac] } }, { officialFacts });

    const replies = await bot.handle(privateText(111, "calories in a big mac?"), now);

    expect(replies[0]!.text).toContain("🔎 McDonald's Big Mac (1 burger)");
    expect(replies[0]!.text).toContain("🥩 Protein: 26 g");
    expect(replies[0]!.text).toContain("🔥 Calories: 563 kcal");
    expect(replies[0]!.text).toContain("📎 Source: https://mcdonalds.example/big-mac");
  });

  it("logs the Food as a Meal when the User taps Log this, once", async () => {
    const bot = await createTestBot({ "protein in tofu?": { question: [tofu] } });
    const [answer] = await bot.handle(privateText(111, "protein in tofu?"), now);
    const logThis = answer!.buttons![0]![0]!.data;

    const logged = await bot.handle(buttonTap(111, logThis), now);
    const again = await bot.handle(buttonTap(111, logThis), now);

    expect(logged[0]!.text).toBe(
      ["Logged:", "• Tofu (100 g): 8p 2c 5f · 76 kcal (⚠️ Estimate: no source found)", "", "Day total: 8p 2c 5f · 76 kcal"].join("\n"),
    );
    expect(logged[0]!.buttons).toHaveLength(1); // an Edit button
    expect(again).toEqual([{ text: "✅ Already logged, so nothing changed." }]);
  });

  it("won't log another User's answer", async () => {
    const bot = await createTestBot({ "protein in tofu?": { question: [tofu] } });
    const [answer] = await bot.handle(privateText(111, "protein in tofu?"), now);

    const replies = await bot.handle(buttonTap(222, answer!.buttons![0]![0]!.data), now);

    expect(replies).toEqual([{ text: "🤷 I couldn't find that answer, so I logged nothing. Ask again or tell me what you ate." }]);
  });
});

describe("questions with a Day or a photo", () => {
  it("logs Log this to the Day the question named", async () => {
    const bot = await createTestBot({ "protein in tofu": { question: [tofu] } });
    const [answer] = await bot.handle(privateText(111, "protein in tofu yesterday"), now);

    const logged = await bot.handle(buttonTap(111, answer!.buttons![0]![0]!.data), now);

    expect(answer!.text).toContain("It will log to yesterday, Thu 3 Dec.");
    expect(logged[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
  });

  it("logs to the Day the answer promised even if the tap comes after midnight", async () => {
    const bot = await createTestBot({ "protein in tofu": { question: [tofu] } });
    const [answer] = await bot.handle(
      privateText(111, "protein in tofu yesterday"),
      new Date("2026-12-04T15:50:00Z"), // 23:50 on 4 Dec
    );

    const logged = await bot.handle(
      buttonTap(111, answer!.buttons![0]![0]!.data),
      new Date("2026-12-04T16:10:00Z"), // 00:10 on 5 Dec
    );

    expect(answer!.text).toContain("It will log to yesterday, Thu 3 Dec.");
    expect(logged[0]!.text).toMatch(/^Logged to yesterday, Thu 3 Dec:/);
  });

  it("answers a photo captioned with a question, logging nothing", async () => {
    const bot = await createTestBot({ "how many calories is this?": { question: [tofu] }, egg: [egg] });
    const image = { data: new Uint8Array([1]), mimeType: "image/jpeg" as const };

    const replies = await bot.handle(privatePhoto(111, image, "how many calories is this?"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies[0]!.text).toContain("📝 Nothing logged");
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });
});

describe("other messages", () => {
  it("gets a short hint and logs nothing", async () => {
    const bot = await createTestBot({ "good morning": [], egg: [egg] });

    const replies = await bot.handle(privateText(111, "good morning"), now);
    const next = await bot.handle(privateText(111, "egg"), now);

    expect(replies).toEqual([
      {
        text: [
          "👋 I track your macros. You can:",
          '• 🍳 Tell me what you ate, e.g. "2 eggs and toast"',
          "• 📷 Send a photo of your food",
          '• ❓ Ask about a food, e.g. "how much protein is in tofu?"',
        ].join("\n"),
      },
    ]);
    expect(next[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
  });
});
