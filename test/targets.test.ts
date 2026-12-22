import { describe, expect, it } from "vitest";
import { TARGET_HOW_TO } from "../src/core/replies.ts";
import { createTestBot, privatePhoto, privateText } from "./harness.ts";

// The scripted model throws when asked anything it has no script for, so these
// tests also show that setting a Target makes no model call.

describe("setting a Target", () => {
  it("sets a Target with /target and works out Calories as 4/4/9", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/target 160p 250c 70f"), new Date("2026-12-04T05:00:00Z"));

    // 160×4 + 250×4 + 70×9 = 2270
    expect(replies).toEqual([
      { text: "Target set from today (2026-12-04): 160p 250c 70f · 2270 kcal. Earlier Days are unchanged." },
    ]);
  });

  it("uses the Calories the User gives instead of working them out", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(
      privateText(111, "/target 160p 250c 70f 2200 kcal"),
      new Date("2026-12-04T05:00:00Z"),
    );

    expect(replies[0]!.text).toContain("160p 250c 70f · 2200 kcal");
  });

  it.each([
    ["/target 160p 250c 70f 2,200 kcal", "160p 250c 70f · 2200 kcal"],
    ["/target 160g protein, 250g carbs, 70g fat", "160p 250c 70f · 2270 kcal"],
    ["/target protein 160 carbs 250 fat 70 calories 2200", "160p 250c 70f · 2200 kcal"],
    ["/target 70F 160P 250C", "160p 250c 70f · 2270 kcal"],
    ["/target@macro_tracker_bot 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["my new target: protein 160g, carbohydrate 250g and fat 70g", "160p 250c 70f · 2270 kcal"],
    ["Change my daily target to 160p/250c/70f", "160p 250c 70f · 2270 kcal"],
    ["My target is 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["new target: 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["160p 250c 70f is my new target", "160p 250c 70f · 2270 kcal"],
    ["160p 250c 70f 2200 kcals is my target.", "160p 250c 70f · 2200 kcal"],
    ["/target 160p 250c 70f 2200 kcals", "160p 250c 70f · 2200 kcal"],
    [" /target 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["My target is: 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["Can you set my target to 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["Set my target to be 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["I want my target to be 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["/target 160 grams protein 250 grams carbs 70 grams fat", "160p 250c 70f · 2270 kcal"],
    ["/target 160g of protein, 250g of carbs, 70g of fat", "160p 250c 70f · 2270 kcal"],
    ["/target 160p250c70f", "160p 250c 70f · 2270 kcal"],
    ["/target 160p 250c 0.5f", "160p 250c 1f · 1645 kcal"],
    ["Set a target of 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["set my targets to 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["my macro target is 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["set my target for today to 160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["Set my target to 160p 250c 70f.", "160p 250c 70f · 2270 kcal"],
    ["My target is 160p, 250c, 70f!", "160p 250c 70f · 2270 kcal"],
  ])("reads %j", async (message, expected) => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, message), new Date("2026-12-04T05:00:00Z"));

    expect(replies[0]!.text).toContain(`Target set from today (2026-12-04): ${expected}.`);
  });

  it.each([
    "/target",
    "/target 160p 250c",
    "/target 160p 250c 70f 80f",
    "/target 160p 250c 70f please",
    "/target 1600p 250c 70f",
    "set my target to 160p 250c",
    "set my target to 160p 250c -10f",
    "/target protein 160kcal carbs 250 fat 70",
    "/target 160p 250c 70f calories 2200g",
    "/target 160p 250c 70f 0 kcal",
    "/target 0p 0c 0f",
    "/target 160p 250c 70f 2.200 kcal",
    "/target 160p 250c 70f 0.01 kcal",
    "/target 160p 250c .5f",
  ])("explains how to set a Target when it can't read %j, and keeps the Target it had", async (message) => {
    const bot = await createTestBot(chickenRice);
    const now = new Date("2026-12-04T05:00:00Z");
    await bot.handle(privateText(111, "/target 100p 100c 50f"), now);

    const replies = await bot.handle(privateText(111, message), now);
    const meal = await bot.handle(privateText(111, "chicken rice"), now);

    expect(replies).toEqual([
      {
        text: "To set your Target, give protein, carbohydrate and fat in grams, and Calories if you like, e.g. /target 160p 250c 70f or /target 160p 250c 70f 2200 kcal.",
      },
    ]);
    expect(meal[0]!.text).toContain("Budget: 70p 20c 30f · 630 kcal");
  });

  it.each([
    ["160p 250c 70f", "160p 250c 70f · 2270 kcal"],
    ["160p 250c 70f 2200 kcal", "160p 250c 70f · 2200 kcal"],
    ["  160g protein, 250g carbs, 70g fat.", "160p 250c 70f · 2270 kcal"],
    ["160p250c70f", "160p 250c 70f · 2270 kcal"],
  ])("sets the Target from a message of bare Macros, %j, rather than logging a Meal", async (message, expected) => {
    // The scripted model has no answers, so logging this as a Meal would throw.
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, message), new Date("2026-12-04T05:00:00Z"));

    expect(replies).toEqual([{ text: `Target set from today (2026-12-04): ${expected}. Earlier Days are unchanged.` }]);
  });

  it.each(["160p 250c", "160p 2500c 70f", "160p 250c 70f 2p", "160p, 250c, 70f, 0 kcal"])(
    "explains how to set a Target for %j, bare Macros that aren't a valid Target, rather than logging a Meal",
    async (message) => {
      const bot = await createTestBot({});

      const replies = await bot.handle(privateText(111, message), new Date("2026-12-04T05:00:00Z"));

      expect(replies).toEqual([{ text: TARGET_HOW_TO }]);
    },
  );

  it.each(["160p 250c 70f and a coffee", "30p 5c 2f -", "1 c yogurt"])(
    "logs %j as a Meal: Macros with other words aren't a Target",
    async (message) => {
      const bot = await createTestBot({
        [message]: [{ name: "Lunch", quantity: "1 plate", protein: 40, carbohydrate: 60, fat: 15, calories: 535 }],
      });

      const replies = await bot.handle(privateText(111, message), new Date("2026-12-04T05:00:00Z"));

      expect(replies[0]!.text).toContain("Logged:");
    },
  );

  it("still logs a Meal that mentions protein but isn't a Target", async () => {
    const bot = await createTestBot({
      "shake with 30g protein": [
        { name: "Protein shake", quantity: "1 shake", protein: 30, carbohydrate: 5, fat: 2, calories: 160 },
      ],
    });

    const replies = await bot.handle(privateText(111, "shake with 30g protein"), new Date("2026-12-04T05:00:00Z"));

    expect(replies[0]!.text).toContain("Logged:");
  });

  it.each([
    // Meals that mention the Target in passing.
    "Chicken breast, 40g protein, getting close to my target",
    "Lunch was 40g protein, 60g carbs, 15g fat, still under target",
    "Target granola bar, 40g protein",
    "my target was too high so just a salad",
    "Target 2 granola bars, 40g protein",
    "my target is to eat cleaner, had oatmeal",
    "to hit my target I had 40g protein, 60g carbs, 15g fat",
    "Ate a protein bar from Target, which is 20g protein, 25c, 8f",
    "Target's protein bar of 20g protein",
    "Hit my target! Snack of 1 c yogurt",
    "under my target, lunch is 40g protein and rice",
    // A snack from the Target store, named by its Macros.
    "Target 30p 5c 2f",
    "Target: protein 20g",
    "Target 40g protein bar",
    "my Target 20g protein bar",
    "the Target 30p 5c 2f snack",
    "New target 40g protein bar",
  ])("logs %j as a Meal and leaves the Target alone", async (message) => {
    const bot = await createTestBot({
      [message]: [{ name: "Lunch", quantity: "1 plate", protein: 40, carbohydrate: 60, fat: 15, calories: 535 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");
    await bot.handle(privateText(111, "/target 160p 250c 70f"), now);

    const replies = await bot.handle(privateText(111, message), now);

    expect(replies[0]!.text).toContain("Logged:");
    expect(replies[0]!.text).toContain("Budget: 120p 190c 55f · 1735 kcal");
  });

  it.each(["/targetz", "/start my target is 160p 250c 70f", "/help target 2000 kcal", " /start"])(
    "keeps the hint for other commands, such as %j",
    async (message) => {
      const bot = await createTestBot({});

      const replies = await bot.handle(privateText(111, message), new Date("2026-12-04T05:00:00Z"));

      expect(replies).toEqual([{ text: 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.' }]);
    },
  );

  it("sets a Target from plain language", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(
      privateText(111, "Set my target to 160p 250c 70f"),
      new Date("2026-12-04T05:00:00Z"),
    );

    expect(replies).toEqual([
      { text: "Target set from today (2026-12-04): 160p 250c 70f · 2270 kcal. Earlier Days are unchanged." },
    ]);
  });
});

const chickenRice = {
  "chicken rice": [{ name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 620 }],
};

describe("the Budget in Meal replies", () => {
  it("shows the Day's Budget per Macro and for Calories after the Day total", async () => {
    const bot = await createTestBot(chickenRice);
    const now = new Date("2026-12-04T05:00:00Z");
    await bot.handle(privateText(111, "/target 160p 250c 70f"), now);

    const replies = await bot.handle(privateText(111, "chicken rice"), now);

    expect(replies[0]!.text).toBe(
      [
        "Logged:",
        "• Chicken rice (1 plate): 30p 80c 20f · 620 kcal (⚠️ Estimate: no source found)",
        "",
        "Day total: 30p 80c 20f · 620 kcal",
        "Budget: 130p 170c 50f · 1650 kcal",
      ].join("\n"),
    );
  });

  it("works out the Budget from the Day total as shown, so the two add up to the Target", async () => {
    const bot = await createTestBot({
      yoghurt: [{ name: "Yoghurt", quantity: "1 cup", protein: 30.5, carbohydrate: 10.5, fat: 2.5, calories: 186.5 }],
    });
    const now = new Date("2026-12-04T05:00:00Z");
    await bot.handle(privateText(111, "/target 160p 250c 70f"), now); // 2270 kcal

    const replies = await bot.handle(privateText(111, "yoghurt"), now);

    expect(replies[0]!.text).toContain("Day total: 31p 11c 3f · 187 kcal\nBudget: 129p 239c 67f · 2083 kcal");
  });

  it("shows a negative Budget once the Day's total is over the Target", async () => {
    const bot = await createTestBot(chickenRice);
    const now = new Date("2026-12-04T05:00:00Z");
    await bot.handle(privateText(111, "/target 20p 50c 10f"), now); // 20×4 + 50×4 + 10×9 = 370 kcal

    const replies = await bot.handle(privateText(111, "chicken rice"), now);

    expect(replies[0]!.text).toContain("Budget: -10p -30c -10f · -250 kcal");
  });

  it("shows the Day total and no Budget on a Day with no Target", async () => {
    const bot = await createTestBot(chickenRice);

    const replies = await bot.handle(privateText(111, "chicken rice"), new Date("2026-12-04T05:00:00Z"));

    expect(replies[0]!.text).toContain("Day total: 30p 80c 20f · 620 kcal");
    expect(replies[0]!.text).not.toContain("Budget");
  });
});

describe("Target history", () => {
  // Days are UTC+8 by default: 05:00Z is 13:00 the same Day.
  const on4Dec = new Date("2026-12-04T05:00:00Z");
  const on5Dec = new Date("2026-12-05T05:00:00Z");
  const on6Dec = new Date("2026-12-06T05:00:00Z");

  it("applies a changed Target to today and later Days, and past Days keep the Target they had", async () => {
    const bot = await createTestBot(chickenRice);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), on4Dec);
    await bot.handle(privateText(111, "/target 100p 100c 50f"), on5Dec); // 100×4 + 100×4 + 50×9 = 1250 kcal

    // A Meal sent on 4 Dec that reaches the bot late, after the change (the core uses the time it was sent).
    const past = await bot.handle(privateText(111, "chicken rice"), on4Dec);
    const today = await bot.handle(privateText(111, "chicken rice"), on5Dec);
    const later = await bot.handle(privateText(111, "chicken rice"), on6Dec);

    expect(past[0]!.text).toContain("Budget: 130p 170c 50f · 1650 kcal");
    expect(today[0]!.text).toContain("Budget: 70p 20c 30f · 630 kcal");
    expect(later[0]!.text).toContain("Budget: 70p 20c 30f · 630 kcal");
  });

  it("shows a 'yesterday' Meal's Budget against yesterday's Target", async () => {
    const bot = await createTestBot(chickenRice);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), on4Dec);
    await bot.handle(privateText(111, "/target 100p 100c 50f"), on5Dec);

    const replies = await bot.handle(privateText(111, "yesterday chicken rice"), on5Dec);

    expect(replies[0]!.text).toMatch(/^Logged to yesterday, Fri 4 Dec:/);
    expect(replies[0]!.text).toContain("Day total (Fri 4 Dec): 30p 80c 20f · 620 kcal\nBudget: 130p 170c 50f · 1650 kcal");
  });

  it("shows the Budget under a photo Meal too", async () => {
    const bot = await createTestBot({ "": chickenRice["chicken rice"]! });
    const image = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;
    await bot.handle(privateText(111, "/target 160p 250c 70f"), on4Dec);

    const replies = await bot.handle(privatePhoto(111, image), on4Dec);

    expect(replies[0]!.text).toContain("Budget: 130p 170c 50f · 1650 kcal");
  });

  it("leaves Days before the first Target without a Budget", async () => {
    const bot = await createTestBot(chickenRice);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), on5Dec);

    const before = await bot.handle(privateText(111, "chicken rice"), on4Dec);

    expect(before[0]!.text).not.toContain("Budget");
  });

  it("replaces today's Target when it is set again on the same Day", async () => {
    const bot = await createTestBot(chickenRice);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), on4Dec);
    await bot.handle(privateText(111, "/target 100p 100c 50f"), on4Dec);

    const replies = await bot.handle(privateText(111, "chicken rice"), on4Dec);

    expect(replies[0]!.text).toContain("Budget: 70p 20c 30f · 630 kcal");
  });

  it("starts a Target at the User's midnight", async () => {
    const bot = await createTestBot(chickenRice);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), new Date("2026-12-04T16:00:00Z")); // 00:00 on 5 Dec

    const lastMinuteOf4Dec = await bot.handle(privateText(111, "chicken rice"), new Date("2026-12-04T15:59:00Z"));
    const firstMinuteOf5Dec = await bot.handle(privateText(111, "chicken rice"), new Date("2026-12-04T16:00:00Z"));

    expect(lastMinuteOf4Dec[0]!.text).not.toContain("Budget");
    expect(firstMinuteOf5Dec[0]!.text).toContain("Budget: 130p 170c 50f · 1650 kcal");
  });

  it("keeps each User's Target separate", async () => {
    const bot = await createTestBot(chickenRice);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), on4Dec);

    const other = await bot.handle(privateText(222, "chicken rice"), on4Dec);

    expect(other[0]!.text).not.toContain("Budget");
  });
});
