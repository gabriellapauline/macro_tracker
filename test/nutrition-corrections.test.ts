import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import type { LabelReading } from "../src/core/model-port.ts";
import { referenceOf } from "../src/core/nutrition-corrections.ts";
import { buttonTap, createTestBot, privatePhoto, privateText, scriptedModel, type Script, type ScriptedEdit } from "./harness.ts";

const photo = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;
const DAY4 = new Date("2026-12-04T04:00:00Z");
const DAY5 = new Date("2026-12-05T04:00:00Z");
const DAY6 = new Date("2026-12-06T04:00:00Z");
const DAY7 = new Date("2026-12-07T04:00:00Z");
const minutes = (from: Date, n: number) => new Date(from.getTime() + n * 60_000);

const bar = (name: string, servings = 1) => ({
  name,
  quantity: `${servings} bar${servings === 1 ? "" : "s"}`,
  protein: 10 * servings,
  carbohydrate: 22 * servings,
  fat: 8 * servings,
  calories: 200 * servings,
  kind: "branded" as const,
  servings,
});

const SCRIPT: Script = {
  "a quest bar": [bar("Quest bar")],
  "two quest bars": [bar("Quest bar", 2)],
  // The label check estimates the Food by its name.
  "Quest bar": [bar("Quest bar")],
  portion: [],
};

const theLabel: LabelReading = {
  brand: null,
  product: "Quest bar",
  serving: "1 bar (60 g)",
  basis: "serving",
  servingSize: 60,
  servingUnit: "g",
  protein: 21,
  carbohydrate: 22,
  fat: 8,
  calories: 200,
};

const FIX_PROTEIN: ScriptedEdit = { kind: "nutrition", facts: { protein: 30 } };

async function setup(portions: Record<string, ScriptedEdit> = {}, labels: Record<string, LabelReading> = {}) {
  const model = scriptedModel(SCRIPT, portions, undefined, labels);
  const bot = await createTestBot(SCRIPT, model);
  return { bot, model };
}

const editTap = (meal: Reply) => meal.buttons![0]![0]!.data;

/** Logs "a quest bar" for the User and taps Edit on it. */
async function startEditing(bot: Awaited<ReturnType<typeof setup>>["bot"], userId = 111, at = DAY4) {
  const [meal] = await bot.handle(privateText(userId, "a quest bar"), at);
  await bot.handle(buttonTap(userId, editTap(meal!)), minutes(at, 1));
  return meal!;
}

describe("a typed Nutrition Correction", () => {
  it("fixes the Food Entry, working Calories out from the corrected Macros, and says it is private", async () => {
    const { bot } = await setup({ "this bar has 30g protein": FIX_PROTEIN });
    await startEditing(bot);

    const replies = await bot.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("Nutrition Correction");
    expect(replies[0]!.text).toContain("30p 22c 8f · 280 kcal");
    expect(replies[0]!.text).toContain("Only you");
    expect(replies[0]!.text).toContain("Day total: 30p 22c 8f · 280 kcal");
    expect(replies[0]!.buttons![0]![0]!.data).toMatch(/^edit:\d+$/);
  });

  it("keeps the stated Calories when the User gives them", async () => {
    const { bot } = await setup({ "it is 250 kcal": { kind: "nutrition", facts: { calories: 250 } } });
    await startEditing(bot);

    const replies = await bot.handle(privateText(111, "it is 250 kcal"), minutes(DAY4, 2));

    expect(replies[0]!.text).toContain("10p 22c 8f · 250 kcal");
  });

  it("is reused for that User's later Food Entries for the Food, scaled to the amount, and for nobody else", async () => {
    const { bot } = await setup({ "this bar has 30g protein": FIX_PROTEIN });
    await startEditing(bot);
    await bot.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));

    const again = await bot.handle(privateText(111, "a quest bar"), DAY5);
    const two = await bot.handle(privateText(111, "two quest bars"), minutes(DAY5, 1));
    const other = await bot.handle(privateText(222, "a quest bar"), DAY5);

    expect(again[0]!.text).toContain("• Quest bar (1 bar): 30p 22c 8f · 280 kcal (your Nutrition Correction, Fri 4 Dec)");
    expect(two[0]!.text).toContain("• Quest bar (2 bars): 60p 44c 16f · 560 kcal (your Nutrition Correction");
    expect(other[0]!.text).toContain("• Quest bar (1 bar): 10p 22c 8f · 200 kcal (estimate");
  });

  it("is replaced by the User's newer Nutrition Correction for the same Food", async () => {
    const { bot } = await setup({
      "this bar has 30g protein": FIX_PROTEIN,
      "no, 25g protein": { kind: "nutrition", facts: { protein: 25 } },
    });
    await startEditing(bot);
    await bot.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));
    const [meal] = await bot.handle(privateText(111, "a quest bar"), DAY5);
    await bot.handle(buttonTap(111, editTap(meal!)), minutes(DAY5, 1));
    await bot.handle(privateText(111, "no, 25g protein"), minutes(DAY5, 2));

    const replies = await bot.handle(privateText(111, "a quest bar"), DAY6);

    expect(replies[0]!.text).toContain("25p 22c 8f");
  });

  it.each([
    ["negative", { protein: -5 }],
    ["not a number", { protein: Number.NaN }],
    ["empty", {}],
  ])("changes nothing for facts that are %s", async (_, facts) => {
    const { bot } = await setup({ weird: { kind: "nutrition", facts } });
    await startEditing(bot);

    const replies = await bot.handle(privateText(111, "weird"), minutes(DAY4, 2));
    const next = await bot.handle(privateText(111, "a quest bar"), DAY5);

    expect(replies[0]!.text).toContain("left Quest bar as it was");
    expect(next[0]!.text).toContain("(estimate");
  });
});

describe("a reply that could be either kind of correction", () => {
  const ambiguous: ScriptedEdit = {
    kind: "ambiguous",
    portion: { quantity: "30 g", scale: 0.5 },
    facts: { protein: 30 },
  };

  async function ask() {
    const { bot } = await setup({ "30g": ambiguous });
    await startEditing(bot);
    const replies = await bot.handle(privateText(111, "30g"), minutes(DAY4, 2));
    return { bot, replies };
  }

  it("asks which was meant, with buttons, and changes nothing yet", async () => {
    const { bot, replies } = await ask();

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("Quest bar");
    expect(replies[0]!.text).toMatch(/portion/i);
    expect(replies[0]!.text).toMatch(/nutrition/i);
    const data = replies[0]!.buttons!.flat().map((b) => b.data);
    expect(data).toEqual(["nc:portion", "nc:nutrition"]);
    const next = await bot.handle(privateText(111, "a quest bar"), minutes(DAY4, 3));
    expect(next[0]!.text).toContain("Day total: 20p 44c 16f · 400 kcal");
  });

  it("applies the Nutrition Correction when that is the answer", async () => {
    const { bot } = await ask();

    const replies = await bot.handle(buttonTap(111, "nc:nutrition"), minutes(DAY4, 3));
    const later = await bot.handle(privateText(111, "a quest bar"), DAY5);

    expect(replies[0]!.text).toContain("Nutrition Correction");
    expect(replies[0]!.text).toContain("30p 22c 8f");
    expect(later[0]!.text).toContain("30p 22c 8f");
  });

  it("applies the Portion Correction when that is the answer, and stores no Nutrition Correction", async () => {
    const { bot } = await ask();

    const replies = await bot.handle(buttonTap(111, "nc:portion"), minutes(DAY4, 3));
    const later = await bot.handle(privateText(111, "a quest bar"), DAY5);

    expect(replies[0]!.text).toContain("30 g");
    expect(replies[0]!.text).toContain("Day total: 5p 11c 4f · 100 kcal");
    expect(later[0]!.text).toContain("(estimate");
  });

  it("accepts the answer typed, too", async () => {
    const { bot } = await ask();

    const replies = await bot.handle(privateText(111, "nutrition"), minutes(DAY4, 3));

    expect(replies[0]!.text).toContain("Nutrition Correction");
  });

  it("applies the answer only once, even if the button is tapped twice", async () => {
    const { bot } = await ask();
    await bot.handle(buttonTap(111, "nc:portion"), minutes(DAY4, 3));

    const again = await bot.handle(buttonTap(111, "nc:portion"), minutes(DAY4, 4));

    expect(again[0]!.text).toMatch(/nothing/i);
  });

  it("is dropped when the User moves on, so a later message is a new Meal", async () => {
    const { bot } = await ask();

    const meal = await bot.handle(privateText(111, "two quest bars"), minutes(DAY4, 3));
    const tap = await bot.handle(buttonTap(111, "nc:nutrition"), minutes(DAY4, 4));

    expect(meal[0]!.text).toContain("Logged:");
    expect(tap[0]!.text).toMatch(/nothing/i);
  });

  it("expires", async () => {
    const { bot } = await ask();

    const tap = await bot.handle(buttonTap(111, "nc:nutrition"), minutes(DAY4, 60));

    expect(tap[0]!.text).toMatch(/nothing|expired/i);
  });
});

describe("scaling a Nutrition Correction by weight", () => {
  const script: Script = {
    "1 kg chicken": [{ name: "Chicken", quantity: "1 kg", protein: 100, carbohydrate: 0, fat: 50, calories: 850, grams: 1000 }],
    "500 g chicken": [{ name: "Chicken", quantity: "500 g", protein: 50, carbohydrate: 0, fat: 25, calories: 425, grams: 500 }],
    "2 kg chicken": [{ name: "Chicken", quantity: "2 kg", protein: 200, carbohydrate: 0, fat: 100, calories: 1700 }],
  };

  it("converts kilograms, so a later weight scales the correction and a count-less weight does too", async () => {
    const model = scriptedModel(script, { "it is 600 kcal": { kind: "nutrition", facts: { calories: 600 } } });
    const bot = await createTestBot(script, model);
    const [meal] = await bot.handle(privateText(111, "1 kg chicken"), DAY4);
    await bot.handle(buttonTap(111, editTap(meal!)), minutes(DAY4, 1));
    await bot.handle(privateText(111, "it is 600 kcal"), minutes(DAY4, 2));

    const half = await bot.handle(privateText(111, "500 g chicken"), DAY5);
    const two = await bot.handle(privateText(111, "2 kg chicken"), DAY5);

    expect(half[0]!.text).toContain("· 300 kcal (your Nutrition Correction");
    expect(two[0]!.text).toContain("· 1200 kcal (your Nutrition Correction");
  });
});

describe("a typed answer to the question, delivered twice", () => {
  it("changes the Food Entry once and confirms the second time", async () => {
    const { bot } = await setup({ "30g": { kind: "ambiguous", portion: { quantity: "30 g", scale: 0.5 }, facts: { protein: 30 } } });
    await startEditing(bot);
    await bot.handle(privateText(111, "30g"), minutes(DAY4, 2));

    await bot.handle(privateText(111, "portion", 900), minutes(DAY4, 3));
    const again = await bot.handle(privateText(111, "portion", 900), minutes(DAY4, 3));

    expect(again[0]!.text).toMatch(/already made/);
  });
});

describe("a label photo sent as a correction", () => {
  it("is stored as a shared Official Source and fixes the tapped Food Entry, not a private Nutrition Correction", async () => {
    const { bot } = await setup({}, { "": theLabel });
    await startEditing(bot);

    const replies = await bot.handle(privatePhoto(111, photo), minutes(DAY4, 2));

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("label photo");
    expect(replies[0]!.text).toContain("21p 22c 8f · 200 kcal");
    // Fixed in place: one Food Entry, not two.
    expect(replies[0]!.text).toContain("Day total: 21p 22c 8f · 200 kcal");
    expect(replies[0]!.buttons![0]![0]!.data).toMatch(/^edit:\d+$/);

    // Shared: another User gets it, citing the photo; it is no Nutrition Correction.
    const other = await bot.handle(privateText(222, "a quest bar"), DAY5);
    expect(other[0]!.text).toContain("21p 22c 8f · 200 kcal (🏷️ label photo");
    expect(other[0]!.text).not.toContain("Nutrition Correction");
  });

  it("keeps a count of items: two bars are two servings of the label", async () => {
    const { bot } = await setup({}, { "": theLabel });
    const [meal] = await bot.handle(privateText(111, "two quest bars"), DAY4);
    await bot.handle(buttonTap(111, editTap(meal!)), minutes(DAY4, 1));

    const replies = await bot.handle(privatePhoto(111, photo), minutes(DAY4, 2));

    expect(replies[0]!.text).toContain("42p 44c 16f · 400 kcal");
  });

  it("asks for the name when the label has none, then fixes the same Food Entry", async () => {
    const { bot } = await setup({}, { "": { ...theLabel, product: null } });
    await startEditing(bot);

    const asked = await bot.handle(privatePhoto(111, photo), minutes(DAY4, 2));
    const replies = await bot.handle(privateText(111, "Quest bar"), minutes(DAY4, 3));

    expect(asked[0]!.text).toContain("name");
    expect(replies[0]!.text).toContain("Day total: 21p 22c 8f · 200 kcal");
    expect(replies[0]!.text).toContain("label photo");
  });

  it("fixes the same Food Entry, unstored, when the User won't name the product", async () => {
    const { bot } = await setup({}, { "": { ...theLabel, product: null } });
    await startEditing(bot);
    await bot.handle(privatePhoto(111, photo), minutes(DAY4, 2));

    const replies = await bot.handle(buttonTap(111, "label:skip"), minutes(DAY4, 3));
    const other = await bot.handle(privateText(222, "a quest bar"), DAY5);

    expect(replies[0]!.text).toContain("Quest bar");
    expect(replies[0]!.text).toContain("Day total: 21p 22c 8f · 200 kcal");
    expect(replies[0]!.text).not.toContain("Official Source");
    expect(other[0]!.text).toContain("(estimate");
  });

  it("is an ordinary label photo when no Edit is waiting", async () => {
    const { bot } = await setup({}, { "": theLabel });

    const replies = await bot.handle(privatePhoto(111, photo), DAY4);

    expect(replies[0]!.text).toContain("Logged:");
  });
});

describe("a newer Official Source", () => {
  async function correctedThenLabelled() {
    const { bot } = await setup({ "this bar has 30g protein": FIX_PROTEIN }, { "": theLabel });
    await startEditing(bot, 111, DAY4);
    await bot.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));
    return bot;
  }

  it("takes over from an older Nutrition Correction, and the User is told once", async () => {
    const bot = await correctedThenLabelled();
    await bot.handle(privatePhoto(222, photo), DAY6);

    const first = await bot.handle(privateText(111, "a quest bar"), DAY7);
    const second = await bot.handle(privateText(111, "a quest bar"), minutes(DAY7, 1));

    expect(first[0]!.text).toContain("21p 22c 8f · 200 kcal (🏷️ label photo");
    expect(first[0]!.text).toContain("newer Official Source");
    expect(first[0]!.text).toContain("replaced your Nutrition Correction");
    expect(second[0]!.text).toContain("21p 22c 8f · 200 kcal (🏷️ label photo");
    expect(second[0]!.text).not.toContain("newer Official Source");
  });

  it("does not take over when it is no newer than the Nutrition Correction (ADR-0001: the correction ranks first)", async () => {
    const bot = await correctedThenLabelled();
    await bot.handle(privatePhoto(222, photo), minutes(DAY4, 30));

    const replies = await bot.handle(privateText(111, "a quest bar"), DAY5);

    expect(replies[0]!.text).toContain("30p 22c 8f");
    expect(replies[0]!.text).toContain("your Nutrition Correction");
    expect(replies[0]!.text).not.toContain("newer Official Source");
  });

  it("is replaced in turn by a User's newer Nutrition Correction, with no notice", async () => {
    const bot = await correctedThenLabelled();
    await bot.handle(privatePhoto(222, photo), DAY5);
    // Fixed again after the label: the correction is the newer fact.
    const [meal] = await bot.handle(privateText(111, "a quest bar"), DAY6);
    await bot.handle(buttonTap(111, editTap(meal!)), minutes(DAY6, 1));
    await bot.handle(privateText(111, "this bar has 30g protein"), minutes(DAY6, 2));

    const replies = await bot.handle(privateText(111, "a quest bar"), DAY7);

    expect(replies[0]!.text).toContain("30p 22c 8f");
    expect(replies[0]!.text).toContain("your Nutrition Correction, Sun 6 Dec");
    expect(replies[0]!.text).not.toContain("newer Official Source");
  });
});

describe("review fixes", () => {
  const script: Script = {
    "a quest bar": [bar("Quest bar")],
    "Quest bar": [bar("Quest bar")],
    Granola: [{ name: "Granola", quantity: "1 serving", protein: 4, carbohydrate: 28, fat: 8, calories: 200 }],
    "half plate rice": [{ name: "Rice", quantity: "½ plate", protein: 4, carbohydrate: 40, fat: 1, calories: 200 }],
    "a plate rice": [{ name: "Rice", quantity: "1 plate", protein: 8, carbohydrate: 80, fat: 2, calories: 400 }],
    "50 g quest bar": [{ ...bar("Quest bar"), quantity: "50 g", grams: 50, servings: undefined }],
    "150 g granola": [{ name: "Granola", quantity: "150 g", protein: 15, carbohydrate: 90, fat: 30, calories: 700, grams: 150 }],
    "how much is in a quest bar": { question: [bar("Quest bar")] },
  };
  const granolaLabel: LabelReading = { ...theLabel, product: "Granola", serving: "40 g", servingSize: 40, protein: 4, carbohydrate: 28, fat: 8, calories: 200 };

  async function bot(portions: Record<string, ScriptedEdit> = {}, labels: Record<string, LabelReading> = {}) {
    return createTestBot(script, scriptedModel(script, portions, undefined, labels));
  }
  async function editFirst(b: Awaited<ReturnType<typeof bot>>, text: string, at = DAY4) {
    const [meal] = await b.handle(privateText(111, text), at);
    await b.handle(buttonTap(111, editTap(meal!)), minutes(at, 1));
  }

  it("scales from a fractional quantity", async () => {
    const b = await bot({ "it is 100 kcal": { kind: "nutrition", facts: { calories: 100 } } });
    await editFirst(b, "half plate rice");
    await b.handle(privateText(111, "it is 100 kcal"), minutes(DAY4, 2));

    const replies = await b.handle(privateText(111, "a plate rice"), DAY5);

    expect(replies[0]!.text).toContain("· 200 kcal (your Nutrition Correction");
  });

  it("doesn't apply a correction made on a count to a weight the model didn't count", async () => {
    const b = await bot({ "this bar has 30g protein": FIX_PROTEIN });
    await editFirst(b, "a quest bar");
    await b.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));

    const replies = await b.handle(privateText(111, "50 g quest bar"), DAY5);

    expect(replies[0]!.text).not.toContain("your Nutrition Correction");
  });

  it("answers a typed answer that comes too late with the edit expired, and a redelivery says nothing", async () => {
    const b = await bot({ "30g": { kind: "ambiguous", portion: { quantity: "30 g", scale: 0.5 }, facts: { protein: 30 } } });
    await editFirst(b, "a quest bar");
    await b.handle(privateText(111, "30g"), minutes(DAY4, 2));

    const late = await b.handle(privateText(111, "portion", 901), minutes(DAY4, 60));
    const again = await b.handle(privateText(111, "portion", 901), minutes(DAY4, 60));

    expect(late[0]!.text).toContain("expired");
    expect(again).toEqual([]);
  });

  it("refuses an ambiguous reading when one of its readings is unusable, storing nothing", async () => {
    const b = await bot({ "30g": { kind: "ambiguous", portion: { quantity: "30 g", scale: 0 }, facts: { protein: 30 } } });
    await editFirst(b, "a quest bar");

    const replies = await b.handle(privateText(111, "30g"), minutes(DAY4, 2));
    const next = await b.handle(privateText(111, "a quest bar"), DAY5);

    expect(replies[0]!.text).toContain("left Quest bar as it was");
    expect(next[0]!.text).toContain("(estimate");
  });

  it("scales a label by the weight of the Food Entry it fixes", async () => {
    const b = await bot({}, { "": granolaLabel });
    await editFirst(b, "150 g granola");

    const replies = await b.handle(privatePhoto(111, photo), minutes(DAY4, 2));

    expect(replies[0]!.text).toContain("• Granola (150 g): 15p 105c 30f · 750 kcal");
  });

  it("keeps the Edit waiting when the label photo reads as implausible", async () => {
    const b = await bot({}, { "": { ...theLabel, protein: -1 } });
    await editFirst(b, "a quest bar");

    const bad = await b.handle(privatePhoto(111, photo), minutes(DAY4, 2));

    expect(bad[0]!.text).toContain("couldn't work out");
    // Still waiting: a typed reply is still the edit.
    const ok = await b.handle(privateText(111, "half"), minutes(DAY4, 3));
    expect(ok[0]!.text).toContain("Updated the portion");
  });

  it.each([["it is 15000 kcal", { calories: 15000 }], ["it has 5000 g protein", { protein: 5000 }]])(
    "refuses an implausible fix (%s)",
    async (reply, facts) => {
      const b = await bot({ [reply]: { kind: "nutrition", facts } });
      await editFirst(b, "a quest bar");

      const replies = await b.handle(privateText(111, reply), minutes(DAY4, 2));

      expect(replies[0]!.text).toContain("left Quest bar as it was");
    },
  );

  it("cites the User's Nutrition Correction in a question's answer", async () => {
    const b = await bot({ "this bar has 30g protein": FIX_PROTEIN });
    await editFirst(b, "a quest bar");
    await b.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));

    const answer = await b.handle(privateText(111, "how much is in a quest bar"), DAY5);

    expect(answer[0]!.text).toContain("Protein: 30 g");
    expect(answer[0]!.text).toContain("Source: your Nutrition Correction, Fri 4 Dec");
  });

  it("doesn't use up the one-time notice on a nutrition question", async () => {
    const model = scriptedModel(script, { "this bar has 30g protein": FIX_PROTEIN }, undefined, { "": theLabel });
    const b = await createTestBot(script, model);
    await editFirst(b, "a quest bar");
    await b.handle(privateText(111, "this bar has 30g protein"), minutes(DAY4, 2));
    await b.handle(privatePhoto(222, photo), DAY6);

    await b.handle(privateText(111, "how much is in a quest bar"), DAY7);
    const logged = await b.handle(privateText(111, "a quest bar"), minutes(DAY7, 1));

    expect(logged[0]!.text).toContain("newer Official Source");
  });
});

describe("round 4", () => {
  it("reads a thousands separator, not a decimal comma", () => {
    expect(referenceOf("1,000 g")).toEqual({ servings: 1, grams: 1000 });
    expect(referenceOf("1,5 kg")).toEqual({ servings: 1, grams: 1500 });
  });

  it("drops a waiting 'portion or nutrition?' question when a label photo arrives", async () => {
    const { bot } = await setup(
      { "30g": { kind: "ambiguous", portion: { quantity: "30 g", scale: 0.5 }, facts: { protein: 30 } } },
      { "": theLabel },
    );
    await startEditing(bot);
    await bot.handle(privateText(111, "30g"), minutes(DAY4, 2));
    await bot.handle(privatePhoto(111, photo), minutes(DAY4, 3));

    const replies = await bot.handle(privateText(111, "portion"), minutes(DAY4, 4));

    expect(replies[0]!.text).not.toContain("Updated the portion");
  });
});

describe("round 5", () => {
  it("reads a mixed fraction", () => {
    expect(referenceOf("1 1/2 bars")).toEqual({ servings: 1.5, grams: null });
  });

  it("won't replace a weight eaten with one serving of a label that has no serving weight", async () => {
    const script: Script = { "150 g granola": [{ name: "Granola", quantity: "150 g", protein: 15, carbohydrate: 90, fat: 30, calories: 700, grams: 150 }] };
    const model = scriptedModel(script, {}, undefined, { "": { ...theLabel, product: "Granola", servingSize: null } });
    const bot = await createTestBot(script, model);
    const [meal] = await bot.handle(privateText(111, "150 g granola"), DAY4);
    await bot.handle(buttonTap(111, editTap(meal!)), minutes(DAY4, 1));

    const replies = await bot.handle(privatePhoto(111, photo), minutes(DAY4, 2));

    expect(replies[0]!.text).toContain("doesn't say how much one serving weighs");
  });
});
