import { describe, expect, it } from "vitest";
import { buttonTap, createTestBot, privateText } from "./harness.ts";

// Days are UTC+8 by default: 05:00Z is 13:00 the same Day. 7 Dec 2026 is a Monday.
const mon = new Date("2026-12-07T05:00:00Z");
const tue = new Date("2026-12-08T05:00:00Z");
const wed = new Date("2026-12-09T05:00:00Z");
const sat = new Date("2026-12-12T05:00:00Z");

const chickenRice = {
  "chicken rice": [
    {
      name: "Chicken rice",
      quantity: "1 plate",
      protein: 30,
      carbohydrate: 80,
      fat: 20,
      calories: 620,
    },
  ],
};
const TRAINING = "160p 250c 70f"; // 2270 kcal; chicken rice leaves 130p 170c 50f · 1650 kcal
const REST = "100p 100c 50f"; // 1250 kcal; chicken rice leaves 70p 20c 30f · 630 kcal
const LEFT_TRAINING = "Budget: 130p 170c 50f · 1650 kcal";
const LEFT_REST = "Budget: 70p 20c 30f · 630 kcal";

async function botWithPresets() {
  const bot = await createTestBot(chickenRice);
  await bot.handle(privateText(111, `/preset training ${TRAINING}`), mon);
  await bot.handle(privateText(111, `/preset rest ${REST}`), mon);
  return bot;
}

async function budgetOn(bot: Awaited<ReturnType<typeof createTestBot>>, now: Date, userId = 111) {
  const replies = await bot.handle(privateText(userId, "chicken rice"), now);
  return replies[0]!.text.match(/Budget: .*/)?.[0] ?? null;
}

describe("Target Presets", () => {
  it("creates a Target Preset, working out Calories as 4/4/9", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, `/preset training ${TRAINING}`), mon);

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('Preset "training" created');
    expect(replies[0]!.text).toContain("160p 250c 70f · 2270 kcal");
  });

  it("uses the Calories the User gives", async () => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, "/preset rest 100p 100c 50f 1500 kcal"), mon);

    expect(replies[0]!.text).toContain("100p 100c 50f · 1500 kcal");
  });

  it.each([
    "create preset training 160p 250c 70f",
    "Set training to 160p 250c 70f",
    "make a new preset called Training: 160p 250c 70f",
    "Please create a training preset of 160p 250c 70f",
  ])("creates a preset from plain language: %j", async (message) => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, message), mon);

    expect(replies[0]!.text).toContain('Preset "training" created');
  });

  it("edits a preset in place, and names are not case sensitive", async () => {
    const bot = await createTestBot({});
    await bot.handle(privateText(111, `/preset Training ${TRAINING}`), mon);

    const replies = await bot.handle(privateText(111, "/preset training 170p 250c 70f"), mon);
    const list = await bot.handle(privateText(111, "/preset"), mon);

    expect(replies[0]!.text).toContain('Preset "training" updated');
    expect(list[0]!.text).toContain("training: 170p 250c 70f");
    expect(list[0]!.text).not.toContain("training: 160p");
  });

  it("lists the User's presets, and only theirs", async () => {
    const bot = await botWithPresets();

    const list = await bot.handle(privateText(111, "/presets"), mon);
    const other = await bot.handle(privateText(222, "/preset"), mon);

    expect(list[0]!.text).toContain(`training: ${TRAINING} · 2270 kcal`);
    expect(list[0]!.text).toContain(`rest: ${REST} · 1250 kcal`);
    expect(other[0]!.text).not.toContain("training:");
    expect(other[0]!.text).toContain("/preset training");
  });

  it.each([
    "/preset training 160p 250c",
    "/preset training",
    "/preset 160p 250c 70f",
    "/preset my training 160p 250c 70f",
    "/preset today 160p 250c 70f",
    "/preset a-very-long-preset-name-indeed 160p 250c 70f",
  ])("explains how to make a preset when it can't read %j", async (message) => {
    const bot = await createTestBot({});

    const replies = await bot.handle(privateText(111, message), mon);
    const list = await bot.handle(privateText(111, "/preset"), mon);

    expect(replies[0]!.text).toContain("/preset training 160p 250c 70f");
    expect(list[0]!.text).not.toContain("kcal");
  });
});

describe("Weekly Schedule", () => {
  it("applies each weekday's preset to that weekday's Target", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon training"), mon);
    await bot.handle(privateText(111, "/schedule tue rest"), mon);

    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
    expect(await budgetOn(bot, tue)).toBe(LEFT_REST);
    expect(await budgetOn(bot, new Date("2026-12-14T05:00:00Z"))).toBe(LEFT_TRAINING); // next Monday
    expect(await budgetOn(bot, wed)).toBeNull(); // nothing scheduled
  });

  it.each([
    ["/schedule mon-fri training", ["Mon", "Tue", "Wed", "Thu", "Fri"]],
    ["/schedule weekdays training", ["Mon", "Tue", "Wed", "Thu", "Fri"]],
    ["/schedule sat, sun training", ["Sat", "Sun"]],
    ["/schedule weekends training", ["Sat", "Sun"]],
    ["/schedule every day training", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]],
    ["mondays and wednesdays are training days", ["Mon", "Wed"]],
    ["Weekends are training", ["Sat", "Sun"]],
    ["set tuesday to training", ["Tue"]],
    ["schedule friday as a training day", ["Fri"]],
  ])("assigns a preset to weekdays: %j", async (message, days) => {
    const bot = await botWithPresets();

    const replies = await bot.handle(privateText(111, message), mon);

    expect(replies[0]!.text).toContain("Weekly Schedule");
    for (const day of days) expect(replies[0]!.text).toContain(`${day}: training`);
    expect(replies[0]!.text.match(/: training/g) ?? []).toHaveLength(days.length);
  });

  it("shows the schedule with inline buttons, and a weekday button offers the presets", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon training"), mon);

    const view = await bot.handle(privateText(111, "/schedule"), mon);
    const buttons = view[0]!.buttons!.flat();
    const monday = buttons.find((b) => b.text.includes("Mon"))!;
    const picker = await bot.handle(buttonTap(111, monday.data), mon);

    expect(view[0]!.text).toContain("Mon: training");
    expect(view[0]!.text).toContain("Tue: —");
    expect(buttons).toHaveLength(7);
    expect(picker[0]!.text).toContain("Monday");
    expect(picker[0]!.buttons!.flat().map((b) => b.text.toLowerCase())).toEqual([
      expect.stringContaining("rest"),
      expect.stringContaining("training"),
    ]);
  });

  it("assigns the preset a button picks", async () => {
    const bot = await botWithPresets();
    const view = await bot.handle(privateText(111, "/schedule"), mon);
    const tuesday = view[0]!.buttons!.flat().find((b) => b.text.includes("Tue"))!;
    const picker = await bot.handle(buttonTap(111, tuesday.data), mon);
    const rest = picker[0]!.buttons!.flat().find((b) => b.text.includes("rest"))!;

    const replies = await bot.handle(buttonTap(111, rest.data), mon);

    expect(replies[0]!.text).toContain("Tue: rest");
    expect(await budgetOn(bot, tue)).toBe(LEFT_REST);
  });

  it("does not guess when the preset doesn't exist: a Meal message is still a Meal", async () => {
    const bot = await createTestBot({ "tuesdays are pizza days": [] });

    const replies = await bot.handle(privateText(111, "tuesdays are pizza days"), mon);

    expect(replies[0]!.text).toMatch(/^👋 I track your macros/); // the Meal path, which found no food
  });

  it("explains when a /schedule command names a preset that doesn't exist", async () => {
    const bot = await botWithPresets();

    const replies = await bot.handle(privateText(111, "/schedule mon pizza"), mon);

    expect(replies[0]!.text).toContain('No preset called "pizza"');
    expect(replies[0]!.text).toContain("training");
    expect(await budgetOn(bot, mon)).toBeNull();
  });

  it("explains how to set the schedule when it can't read the weekdays", async () => {
    const bot = await botWithPresets();

    const replies = await bot.handle(privateText(111, "/schedule someday training"), mon);

    expect(replies[0]!.text).toContain("/schedule mon-fri training");
  });

  it("applies a changed schedule to today and later Days; past Days keep their Target", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule weekdays training"), mon);
    await bot.handle(privateText(111, "/schedule wed rest"), wed);

    // Tue was a training day when it passed; a late Meal for it still shows that.
    const tuesday = await bot.handle(privateText(111, "yesterday chicken rice"), wed);

    expect(tuesday[0]!.text).toContain(LEFT_TRAINING);
    expect(await budgetOn(bot, wed)).toBe(LEFT_REST);
  });

  it("keeps a past weekday's Target after its schedule changes", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule weekdays training"), mon);
    await bot.handle(privateText(111, "/schedule weekdays rest"), wed);

    const monday = await bot.handle(privateText(111, "the day before yesterday chicken rice"), wed);

    expect(monday[0]!.text).toContain(LEFT_TRAINING);
  });

  it("keeps each User's schedule separate", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon training"), mon);

    expect(await budgetOn(bot, mon, 222)).toBeNull();
  });
});

describe("Day Override", () => {
  async function scheduled() {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon-sun training"), mon);
    return bot;
  }

  it.each([
    "today is a rest day",
    "Today is rest.",
    "switch today to rest",
    "make today a rest day",
    "/override rest",
    "/override today rest",
    "use rest for today",
  ])("switches today to another preset: %j", async (message) => {
    const bot = await scheduled();

    const replies = await bot.handle(privateText(111, message), mon);

    expect(replies[0]!.text).toContain("Day Override");
    expect(replies[0]!.text).toContain("rest");
    expect(await budgetOn(bot, mon)).toBe(LEFT_REST);
  });

  it("changes only that Day: the next Day follows the Weekly Schedule", async () => {
    const bot = await scheduled();
    await bot.handle(privateText(111, "today is a rest day"), mon);

    expect(await budgetOn(bot, tue)).toBe(LEFT_TRAINING);
    const schedule = await bot.handle(privateText(111, "/schedule"), mon);
    expect(schedule[0]!.text).toContain("Mon: training");
  });

  it("can override tomorrow", async () => {
    const bot = await scheduled();

    await bot.handle(privateText(111, "tomorrow is a rest day"), mon);

    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
    expect(await budgetOn(bot, tue)).toBe(LEFT_REST);
    expect(await budgetOn(bot, wed)).toBe(LEFT_TRAINING);
  });

  it("works on a Day with no schedule at all", async () => {
    const bot = await botWithPresets();

    await bot.handle(privateText(111, "/override rest"), sat);

    expect(await budgetOn(bot, sat)).toBe(LEFT_REST);
  });

  it("can be cleared", async () => {
    const bot = await scheduled();
    await bot.handle(privateText(111, "today is a rest day"), mon);

    const replies = await bot.handle(privateText(111, "/override clear"), mon);

    expect(replies[0]!.text).toContain("Day Override cleared");
    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
  });

  it("replaces an earlier override on the same Day", async () => {
    const bot = await scheduled();
    await bot.handle(privateText(111, "/override rest"), mon);
    await bot.handle(privateText(111, "/override training"), mon);

    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
  });

  it("overrides yesterday", async () => {
    const bot = await scheduled();
    await bot.handle(privateText(111, "/override yesterday rest"), tue);

    const replies = await bot.handle(privateText(111, "yesterday chicken rice"), tue);

    expect(replies[0]!.text).toContain(LEFT_REST);
  });

  it("offers the presets as buttons when none is named", async () => {
    const bot = await scheduled();

    const picker = await bot.handle(privateText(111, "/override"), mon);
    const rest = picker[0]!.buttons!.flat().find((b) => b.text.includes("rest"))!;
    const replies = await bot.handle(buttonTap(111, rest.data), mon);

    expect(picker[0]!.buttons!.flat().map((b) => b.text.toLowerCase())).toEqual([
      expect.stringContaining("rest"),
      expect.stringContaining("training"),
      expect.stringContaining("clear"),
    ]);
    expect(replies[0]!.text).toContain("Day Override");
    expect(await budgetOn(bot, mon)).toBe(LEFT_REST);
  });

  it("explains when the preset doesn't exist", async () => {
    const bot = await scheduled();

    const replies = await bot.handle(privateText(111, "/override pizza"), mon);

    expect(replies[0]!.text).toContain('No preset called "pizza"');
    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
  });

  it("leaves 'today is ...' alone when it names no preset: it is a Meal", async () => {
    const bot = await createTestBot({ "today is a good day": [] });

    const replies = await bot.handle(privateText(111, "today is a good day"), mon);

    expect(replies[0]!.text).toMatch(/^👋 I track your macros/); // the Meal path, which found no food
  });
});

describe("editing a preset", () => {
  it("changes today and later Days but not past Days", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon-sun training"), mon);
    await bot.handle(privateText(111, "/preset training 100p 100c 50f"), wed);

    const tuesday = await bot.handle(privateText(111, "yesterday chicken rice"), wed);

    expect(tuesday[0]!.text).toContain(LEFT_TRAINING);
    expect(await budgetOn(bot, wed)).toBe(LEFT_REST);
  });

  it("does not change a past Day that had a Day Override", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/override training"), mon);
    await bot.handle(privateText(111, "/preset training 100p 100c 50f"), tue);

    const monday = await bot.handle(privateText(111, "yesterday chicken rice"), tue);

    expect(monday[0]!.text).toContain(LEFT_TRAINING);
  });

  it("changes a future Day Override", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "tomorrow is a training day"), mon);
    await bot.handle(privateText(111, "/preset training 100p 100c 50f"), mon);

    expect(await budgetOn(bot, tue)).toBe(LEFT_REST);
  });
});

describe("/target with presets", () => {
  it("still sets a Target for a User without a schedule", async () => {
    const bot = await botWithPresets();

    const replies = await bot.handle(privateText(111, `/target ${REST}`), mon);

    expect(replies[0]!.text).toContain("Target set from today");
    expect(await budgetOn(bot, mon)).toBe(LEFT_REST);
  });

  it("points to presets instead when today's Target comes from the Weekly Schedule", async () => {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon training"), mon);

    const replies = await bot.handle(privateText(111, `/target ${REST}`), mon);

    expect(replies[0]!.text).toContain("/preset");
    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
  });
});

describe("Day Override edge cases", () => {
  async function scheduled() {
    const bot = await botWithPresets();
    await bot.handle(privateText(111, "/schedule mon-sun training"), mon);
    return bot;
  }

  it("keeps a past Day's Target when its override is cleared, after the preset changed", async () => {
    const bot = await scheduled();
    await bot.handle(privateText(111, "/override yesterday rest"), tue);
    await bot.handle(privateText(111, "/preset rest 1p 1c 1f"), tue);

    const cleared = await bot.handle(privateText(111, "/override yesterday clear"), tue);
    const monday = await bot.handle(privateText(111, "yesterday chicken rice"), tue);

    expect(cleared[0]!.text).toContain("has passed");
    expect(monday[0]!.text).toContain(LEFT_REST);
  });

  it("explains how to use /override when it can't read the arguments", async () => {
    const bot = await scheduled();

    const replies = await bot.handle(privateText(111, "/override rest tomorrow"), mon);

    expect(replies[0]!.text).toContain("/override tomorrow rest");
    expect(await budgetOn(bot, mon)).toBe(LEFT_TRAINING);
  });

  it("leaves a past Day alone in plain language: 'yesterday was rest' is a Meal", async () => {
    const bot = await createTestBot({ "was rest": [] });
    await bot.handle(privateText(111, `/preset rest ${REST}`), mon);

    const replies = await bot.handle(privateText(111, "yesterday was rest"), tue);

    expect(replies[0]!.text).toMatch(/^👋 I track your macros/); // the Meal path, which found no food
  });

  it("applies a button to the Day its picker showed, even after midnight", async () => {
    const bot = await scheduled();
    const picker = await bot.handle(privateText(111, "/override"), mon);
    const rest = picker[0]!.buttons!.flat().find((b) => b.text.includes("rest"))!;

    const replies = await bot.handle(buttonTap(111, rest.data), tue);

    expect(replies[0]!.text).toContain("2026-12-07");
    expect(await budgetOn(bot, tue)).toBe(LEFT_TRAINING);
  });
});

describe("Meals that look like presets", () => {
  it.each(["add shake: 30p 5c 2f", "make oats = 40c 10p 5f", "create shake as 30p 5c 2f"])(
    "%j is still a Meal",
    async (message) => {
      const bot = await createTestBot({ [message]: [] });

      const replies = await bot.handle(privateText(111, message), mon);

      expect(replies[0]!.text).toMatch(/^👋 I track your macros/); // the Meal path, which found no food
    },
  );

  it("offers no Clear button for a Day that has passed", async () => {
    const bot = await botWithPresets();

    const picker = await bot.handle(privateText(111, "/override yesterday"), tue);

    expect(picker[0]!.buttons!.flat().map((b) => b.text)).not.toContainEqual(expect.stringContaining("Clear"));
  });
});
