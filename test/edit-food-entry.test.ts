import { describe, expect, it } from "vitest";
import type { Reply } from "../src/core/bot.ts";
import { EDIT_ALREADY_MADE, EDIT_EXPIRED } from "../src/core/replies.ts";
import { buttonTap, createTestBot, privateText, scriptedModel } from "./harness.ts";

const NOON = new Date("2026-12-04T04:00:00Z"); // 12:00 on 4 Dec, UTC+8
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

const LUNCH = {
  "chicken rice and a coke zero": [
    { name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600 },
    { name: "Coke Zero", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 2 },
  ],
  egg: [{ name: "Egg", quantity: "1 large", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }],
};

/** The callback data of the Edit button on the nth Food Entry of a reply. */
function editData(reply: Reply, n: number): string {
  return reply.buttons![n]![0]!.data;
}

async function logLunch(portions = {}) {
  const bot = await createTestBot(LUNCH, scriptedModel(LUNCH, portions));
  const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);
  return { bot, meal: meal! };
}

describe("the Edit button", () => {
  it("is on every Food Entry of a Meal reply, as that Food Entry's only button", async () => {
    const { meal } = await logLunch();

    expect(meal.buttons).toHaveLength(2);
    expect(meal.buttons!.map((row) => row.map((b) => b.text))).toEqual([["Edit Chicken rice"], ["Edit Coke Zero"]]);
    for (const row of meal.buttons!) {
      expect(row[0]!.data).toMatch(/^edit:\d+$/);
      expect(Buffer.byteLength(row[0]!.data)).toBeLessThanOrEqual(64); // Telegram's callback data limit
    }
    expect(editData(meal, 0)).not.toBe(editData(meal, 1));
  });

  it("asks what to change in the tapped Food Entry", async () => {
    const { bot, meal } = await logLunch();

    const replies = await bot.handle(buttonTap(111, editData(meal, 0)), later(1));

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("Chicken rice (1 plate)");
    expect(replies[0]!.text).toContain("300g");
    expect(replies[0]!.text).toContain("delete");
  });
});

describe("a Portion Correction", () => {
  it("rescales only the tapped Food Entry using the model's reading, and shows the new Day total", async () => {
    const { bot, meal } = await logLunch({ "300g": { kind: "portion", quantity: "300 g", scale: 1.5 } });

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "300g"), later(2));

    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toBe(
      [
        "Updated the portion of Chicken rice to 300 g: 45p 120c 30f · 900 kcal",
        "",
        "Day total: 45p 120c 30f · 902 kcal",
      ].join("\n"),
    );
    expect(replies[0]!.buttons).toEqual([[{ text: "Edit Chicken rice", data: editData(meal, 0) }]]);
  });

  it('handles "half" without asking the model', async () => {
    const { bot, meal } = await logLunch(); // the scripted model throws if asked to read a portion

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "half"), later(2));

    expect(replies[0]!.text).toBe(
      [
        "Updated the portion of Chicken rice to 0.5 plate: 15p 40c 10f · 300 kcal",
        "",
        "Day total: 15p 40c 10f · 302 kcal",
      ].join("\n"),
    );
  });

  it.each([
    ["double", "660 ml"],
    ["2x", "660 ml"],
    ["x2", "660 ml"],
    ["660ml", "660 ml"],
  ])('handles "%s" without asking the model', async (reply, quantity) => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 1)), later(1));
    const replies = await bot.handle(privateText(111, reply), later(2));

    expect(replies[0]!.text).toContain(`Updated the portion of Coke Zero to ${quantity}: 0p 0c 0f · 4 kcal`);
  });

  it("doesn't mangle a fractional quantity when scaling it", async () => {
    const bot = await createTestBot({
      "half a plate of chicken rice": [
        { name: "Chicken rice", quantity: "1/2 plate", protein: 15, carbohydrate: 40, fat: 10, calories: 300 },
      ],
    });
    const [meal] = await bot.handle(privateText(111, "half a plate of chicken rice"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "double"), later(2));

    expect(replies[0]!.text).toContain("Updated the portion of Chicken rice to 2 × 1/2 plate: 30p 80c 20f · 600 kcal");
  });

  it("scales a quantity with a thousands separator as a whole", async () => {
    const bot = await createTestBot({
      "a litre of milk": [{ name: "Milk", quantity: "1,000 ml", protein: 34, carbohydrate: 50, fat: 36, calories: 640 }],
    });
    const [meal] = await bot.handle(privateText(111, "a litre of milk"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "half"), later(2));

    expect(replies[0]!.text).toContain("Updated the portion of Milk to 0.5 × 1,000 ml:");
  });

  it("treats an ordinary word as needing the model, not as a ratio", async () => {
    const laksa = { laksa: [{ name: "Laksa", quantity: "a bowl", protein: 20, carbohydrate: 60, fat: 30, calories: 590 }] };
    const bot = await createTestBot(laksa, scriptedModel(laksa, { constructor: { kind: "unclear" as const } }));
    const [meal] = await bot.handle(privateText(111, "laksa"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "constructor"), later(2));

    expect(replies[0]!.text).toContain("left Laksa as it was");
  });

  it("works out the ratio of the same unit, e.g. 2 plates after 1 plate", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "2 plates"), later(2));

    expect(replies[0]!.text).toContain("Updated the portion of Chicken rice to 2 plates: 60p 160c 40f · 1200 kcal");
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "leaves the Food Entry unchanged when the model gives a scale of %s",
    async (scale) => {
      const { bot, meal } = await logLunch({ "a lot": { kind: "portion", quantity: "a lot", scale } });

      await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
      const replies = await bot.handle(privateText(111, "a lot"), later(2));
      const next = await bot.handle(privateText(111, "egg"), later(3));

      expect(replies[0]!.text).toContain("left Chicken rice as it was");
      expect(next[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
    },
  );

  it.each([300, 0.001])("leaves the Food Entry unchanged when the model gives an implausible scale of %s", async (scale) => {
    const { bot, meal } = await logLunch({ "300g": { kind: "portion", quantity: "300 g", scale } });

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "300g"), later(2));

    expect(replies[0]!.text).toContain("left Chicken rice as it was");
  });

  it("says politely that Nutrition Corrections aren't supported yet, and changes nothing", async () => {
    const { bot, meal } = await logLunch({ "it has 40g protein": { kind: "nutrition" } });

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "it has 40g protein"), later(2));
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(replies[0]!.text).toContain("nutrition");
    expect(replies[0]!.text).toContain("left Chicken rice as it was");
    expect(next[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });
});

describe("deleting", () => {
  it('deletes the tapped Food Entry on "delete"', async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "delete"), later(2));

    expect(replies).toEqual([{ text: "Deleted Chicken rice (1 plate).\n\nDay total: 0p 0c 0f · 2 kcal" }]);
  });

  it('deletes another Food Entry of the same Meal by name, e.g. "remove the coke"', async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove the coke"), later(2));

    expect(replies).toEqual([{ text: "Deleted Coke Zero (330 ml).\n\nDay total: 30p 80c 20f · 600 kcal" }]);
  });

  it("changes nothing when the named food isn't in the Meal", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove the fries"), later(2));
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(replies[0]!.text).toContain('couldn\'t find "fries"');
    expect(next[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });

  it('deletes the whole Meal on "delete the whole meal"', async () => {
    const { bot, meal } = await logLunch();
    await bot.handle(privateText(111, "egg"), later(1));

    await bot.handle(buttonTap(111, editData(meal, 1)), later(2));
    const replies = await bot.handle(privateText(111, "delete the whole meal"), later(3));

    expect(replies).toEqual([
      { text: "Deleted the whole meal: Chicken rice, Coke Zero.\n\nDay total: 6p 0c 5f · 70 kcal" },
    ]);
  });

  it('deletes only the named Food Entry on "remove the coke from my meal"', async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove the coke from my meal"), later(2));

    expect(replies).toEqual([{ text: "Deleted Coke Zero (330 ml).\n\nDay total: 30p 80c 20f · 600 kcal" }]);
  });

  it("prefers the Food Entry whose name matches exactly over the tapped one", async () => {
    const bot = await createTestBot({
      "chicken rice and extra rice": [
        { name: "Chicken Rice", quantity: "1 plate", protein: 30, carbohydrate: 80, fat: 20, calories: 600 },
        { name: "Rice", quantity: "1 bowl", protein: 4, carbohydrate: 45, fat: 0, calories: 200 },
      ],
    });
    const [meal] = await bot.handle(privateText(111, "chicken rice and extra rice"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove the rice"), later(2));

    expect(replies[0]!.text).toContain("Deleted Rice (1 bowl).");
  });

  it('matches a singular name to a plural Food Entry, e.g. "remove the egg" for Fried Eggs', async () => {
    const bot = await createTestBot({
      "fried eggs and toast": [
        { name: "Fried Eggs", quantity: "2", protein: 12, carbohydrate: 0, fat: 14, calories: 180 },
        { name: "Toast", quantity: "1 slice", protein: 3, carbohydrate: 15, fat: 1, calories: 80 },
      ],
    });
    const [meal] = await bot.handle(privateText(111, "fried eggs and toast"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 1)), later(1));
    const replies = await bot.handle(privateText(111, "remove the egg"), later(2));

    expect(replies[0]!.text).toContain("Deleted Fried Eggs (2).");
  });

  it("asks which food when a name matches several, even if the tapped one is among them", async () => {
    const bot = await createTestBot({
      "two cokes": [
        { name: "Coke Zero", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 2 },
        { name: "Coke Light", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 1 },
      ],
    });
    const [meal] = await bot.handle(privateText(111, "two cokes"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove the coke"), later(2));

    expect(replies[0]!.text).toContain("More than one food");
  });

  it("deletes nothing when a reply names several foods at once", async () => {
    const bot = await createTestBot({
      "egg rice and coke": [
        { name: "Egg", quantity: "1", protein: 6, carbohydrate: 0, fat: 5, calories: 70 },
        { name: "Rice", quantity: "1 bowl", protein: 4, carbohydrate: 45, fat: 0, calories: 200 },
        { name: "Coke", quantity: "330 ml", protein: 0, carbohydrate: 35, fat: 0, calories: 140 },
      ],
    });
    const [meal] = await bot.handle(privateText(111, "egg rice and coke"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove the egg and rice"), later(2));

    expect(replies[0]!.text).toContain("nothing changed");
  });

  it('doesn\'t delete a Food Entry for a reply that only mentions it, e.g. "remove one of the eggs"', async () => {
    const bot = await createTestBot(
      { eggs: [{ name: "Egg", quantity: "2", protein: 12, carbohydrate: 0, fat: 10, calories: 140 }] },
    );
    const [meal] = await bot.handle(privateText(111, "eggs"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "remove one of the eggs"), later(2));

    expect(replies[0]!.text).toContain("couldn't find");
  });

  it("matches names with accents", async () => {
    const bot = await createTestBot({
      "pao de queijo and pizza": [
        { name: "Pão de queijo", quantity: "3", protein: 6, carbohydrate: 30, fat: 12, calories: 250 },
        { name: "Pizza", quantity: "1 slice", protein: 12, carbohydrate: 35, fat: 10, calories: 285 },
      ],
    });
    const [meal] = await bot.handle(privateText(111, "pao de queijo and pizza"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 1)), later(1));
    const replies = await bot.handle(privateText(111, "remove the pao"), later(2));

    expect(replies[0]!.text).toContain("Deleted Pão de queijo (3).");
  });

  it.each(["delete all", "remove the whole thing", "delete them", "delete it :)"])(
    'reads "%s" as a deletion, not a food name',
    async (reply) => {
      const { bot, meal } = await logLunch();

      await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
      const replies = await bot.handle(privateText(111, reply), later(2));

      expect(replies[0]!.text).toMatch(/^Deleted /);
    },
  );

  it('understands "delete it, please"', async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "Please delete it, please!"), later(2));

    expect(replies[0]!.text).toContain("Deleted Chicken rice (1 plate).");
  });

  it("keeps a reply about a long unknown name within Telegram's limit", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, `remove ${"x".repeat(4090)}`), later(2));

    expect(replies[0]!.text.length).toBeLessThan(200);
  });

  it("matches names by whole words, so a stray letter deletes nothing", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "delete c"), later(2));

    expect(replies[0]!.text).toContain('couldn\'t find "c"');
  });

  it("can't edit a deleted Food Entry again", async () => {
    const { bot, meal } = await logLunch();
    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "delete"), later(2));

    const replies = await bot.handle(buttonTap(111, editData(meal, 0)), later(3));

    expect(replies[0]!.text).toContain("couldn't find that food");
  });
});

describe("the pending edit", () => {
  it("lasts for one message: the next one is logged as a new Meal", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "half"), later(2));
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(next[0]!.text).toContain("Logged:");
    expect(next[0]!.text).toContain("Day total: 21p 40c 15f · 372 kcal");
  });

  it("is cancelled by any command", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "/today"), later(2));
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(next[0]!.text).toContain("Logged:");
  });

  it('is cancelled by "cancel"', async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "cancel"), later(2));
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(replies[0]!.text).toContain("nothing changed");
    expect(next[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });

  it("expires after 15 minutes", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const next = await bot.handle(privateText(111, "egg"), later(17));

    expect(next[0]!.text).toContain("Logged:");
  });

  it("says the edit expired, rather than logging a Meal, when a late reply is clearly an edit", async () => {
    const { bot, meal } = await logLunch(); // the scripted model throws if asked to split "half"

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "half"), later(17));
    const next = await bot.handle(privateText(111, "egg"), later(18));

    expect(replies[0]!.text).toContain("Tap Edit again");
    expect(next[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });

  it("asks for an Edit tap, rather than logging a Meal, when a reply is clearly an edit but none is pending", async () => {
    const { bot } = await logLunch(); // the scripted model throws if asked to split these

    const remove = await bot.handle(privateText(111, "remove the coke"), later(1));
    const half = await bot.handle(privateText(111, "half"), later(2));
    const constructor = await bot.handle(privateText(111, "constructor"), later(3)).catch(() => null);

    expect(remove[0]!.text).toContain("tap Edit");
    expect(half[0]!.text).toContain("tap Edit");
    expect(constructor).toBeNull(); // an ordinary word goes on to be logged, and the fake model has no answer
  });

  it('logs a Meal that only starts like a delete, e.g. "Remove-the-crust pizza"', async () => {
    const bot = await createTestBot({
      "Remove-the-crust pizza": [{ name: "Pizza", quantity: "1 slice", protein: 12, carbohydrate: 30, fat: 10, calories: 260 }],
    });

    const replies = await bot.handle(privateText(111, "Remove-the-crust pizza"), NOON);

    expect(replies[0]!.text).toContain("Logged:");
  });

  it("says the edit expired when a late reply is a new amount in the Food Entry's unit", async () => {
    const { bot, meal } = await logLunch(); // the scripted model throws if asked to split "2 plates"

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "2 plates"), later(17));

    expect(replies[0]!.text).toContain("Tap Edit again");
  });

  it('acknowledges a late "cancel" without asking for a tap', async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await bot.handle(privateText(111, "cancel"), later(17));

    expect(replies[0]!.text).toBe("OK, nothing changed.");
  });

  // Taps are stamped with the server's clock and messages with Telegram's send time,
  // so after downtime a backlog message can look older than the tap it follows.
  it("doesn't take over a Meal sent long before the tap was handled, e.g. from a backlog after downtime", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(60)); // handled late
    const backlog = await bot.handle(privateText(111, "egg"), later(30)); // sent before it

    expect(backlog[0]!.text).toContain("Logged:");
  });

  it("doesn't log a backlog reply to the edit as a Meal", async () => {
    const { bot, meal } = await logLunch(); // the scripted model throws if asked to split "half"

    await bot.handle(buttonTap(111, editData(meal, 0)), later(60)); // tapped at 1, handled at 60
    const replies = await bot.handle(privateText(111, "half"), later(2));

    expect(replies[0]!.text).toContain("Tap Edit again");
  });

  it("applies a reply that looks a few seconds older than the tap, from clock drift", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), new Date(later(1).getTime() + 10_000));
    const replies = await bot.handle(privateText(111, "half"), new Date(later(1).getTime() + 3_000));

    expect(replies[0]!.text).toContain("Updated the portion of Chicken rice to 0.5 plate");
  });

  it("applies an edit at most once when the same reply arrives twice at once", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await Promise.all([bot.handle(privateText(111, "half"), later(2)), bot.handle(privateText(111, "half"), later(2))]);
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(next[0]!.text).toContain("Day total: 21p 40c 15f · 372 kcal");
  });

  it("logs a Meal sent long after a forgotten Edit tap, even in the Food Entry's unit", async () => {
    const bot = await createTestBot({
      ...LUNCH,
      "2 plates": [{ name: "Fried rice", quantity: "2 plates", protein: 20, carbohydrate: 120, fat: 30, calories: 830 }],
    });
    const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "2 plates"), later(180));

    expect(replies[0]!.text).toContain("Logged:");
  });

  it("keeps the edit pending when reading the reply fails, so the User can retry", async () => {
    const { bot, meal } = await logLunch(); // the scripted model throws on "300 g"

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await expect(bot.handle(privateText(111, "300 g"), later(2))).rejects.toThrow();
    const retry = await bot.handle(privateText(111, "half"), later(3));

    expect(retry[0]!.text).toContain("Updated the portion of Chicken rice to 0.5 plate");
  });

  it("is replaced by tapping another Edit button", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(buttonTap(111, editData(meal, 1)), later(2));
    const replies = await bot.handle(privateText(111, "delete"), later(3));

    expect(replies[0]!.text).toContain("Deleted Coke Zero");
  });
});

describe("a reply sent again", () => {
  // #28 skips an update Telegram sends again (same update_id). These cover the
  // same message reaching the bot core again, and the User sending it again.
  it("changes nothing when the message that made the edit arrives again", async () => {
    const { bot, meal } = await logLunch({ "300g": { kind: "portion", quantity: "300 g", scale: 1.5 } });

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "300g", 5001), later(2));
    const again = await bot.handle(privateText(111, "300g", 5001), later(2));
    const next = await bot.handle(privateText(111, "egg"), later(3));

    expect(again).toEqual([{ text: EDIT_ALREADY_MADE }]);
    expect(next[0]!.text).toContain("Day total: 51p 120c 35f · 972 kcal");
  });

  it("says the change was made, not that the edit expired, when the same message arrives twice at once", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const replies = await Promise.all([
      bot.handle(privateText(111, "half", 5004), later(2)),
      bot.handle(privateText(111, "half", 5004), later(2)),
    ]);

    const texts = replies.flat().map((r) => r.text);
    expect(texts.filter((t) => t.startsWith("Updated the portion"))).toHaveLength(1);
    expect(texts).not.toContain(EDIT_EXPIRED);
  });

  it("doesn't let a message that made an edit use up a newer Edit tap when it arrives again", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "half", 5002), later(2));
    await bot.handle(buttonTap(111, editData(meal, 1)), later(3));
    const again = await bot.handle(privateText(111, "half", 5002), later(2));
    const replies = await bot.handle(privateText(111, "delete"), later(4));

    expect(again).toEqual([{ text: EDIT_ALREADY_MADE }]);
    expect(replies[0]!.text).toContain("Deleted Coke Zero");
    expect(replies[0]!.text).toContain("Day total: 15p 40c 10f · 300 kcal");
  });

  it("changes nothing when the message that cancelled an edit arrives again", async () => {
    const { bot, meal } = await logLunch();

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "cancel", 5003), later(2));
    const again = await bot.handle(privateText(111, "cancel", 5003), later(2));

    expect(again).toEqual([]);
  });

  it("says the change was already made, and logs no Meal, when the User sends the same reply again", async () => {
    const { bot, meal } = await logLunch({ "300g": { kind: "portion", quantity: "300 g", scale: 1.5 } });

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    await bot.handle(privateText(111, "300g"), later(2));
    const again = await bot.handle(privateText(111, " 300G "), later(5));
    const next = await bot.handle(privateText(111, "egg"), later(6));

    expect(again).toEqual([{ text: EDIT_ALREADY_MADE }]);
    expect(next[0]!.text).toContain("Day total: 51p 120c 35f · 972 kcal");
  });

  it("handles the same words as usual once the edit is long past", async () => {
    const script = {
      ...LUNCH,
      "300g": [{ name: "Chicken breast", quantity: "300 g", protein: 90, carbohydrate: 0, fat: 10, calories: 450 }],
    };
    const portions = { "300g": { kind: "portion" as const, quantity: "300 g", scale: 1.5 } };
    const bot = await createTestBot(script, scriptedModel(script, portions));
    const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    await bot.handle(privateText(111, "300g"), later(2));
    const replies = await bot.handle(privateText(111, "300g"), later(20));

    expect(replies[0]!.text).toContain("Logged:\n• Chicken breast (300 g)");
  });
});

describe("the Budget in edit replies", () => {
  it("follows the Day total, as in a Meal reply", async () => {
    const bot = await createTestBot(LUNCH);
    await bot.handle(privateText(111, "/target 160p 250c 70f"), NOON);
    const [meal] = await bot.handle(privateText(111, "chicken rice and a coke zero"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const half = await bot.handle(privateText(111, "half"), later(2));
    await bot.handle(buttonTap(111, editData(meal!, 1)), later(3));
    const deleted = await bot.handle(privateText(111, "delete"), later(4));

    expect(half[0]!.text).toContain("Day total: 15p 40c 10f · 302 kcal\nBudget: 145p 210c 60f · 1968 kcal");
    expect(deleted[0]!.text).toContain("Day total: 15p 40c 10f · 300 kcal\nBudget: 145p 210c 60f · 1970 kcal");
  });
});

describe("an edit alongside other flows", () => {
  it("names the Day in the Day total when the edited Food Entry is on a past Day", async () => {
    const bot = await createTestBot({ egg: LUNCH.egg });
    const [meal] = await bot.handle(privateText(111, "yesterday egg"), NOON);

    await bot.handle(buttonTap(111, editData(meal!, 0)), later(1));
    const replies = await bot.handle(privateText(111, "double"), later(2));

    expect(replies[0]!.text).toContain("Day total (Thu 3 Dec): 12p 0c 10f · 140 kcal");
  });

  it("is cancelled by a Target request, which sets the Target", async () => {
    const { bot, meal } = await logLunch(); // the scripted model throws if asked to read a portion

    await bot.handle(buttonTap(111, editData(meal, 0)), later(1));
    const target = await bot.handle(privateText(111, "set my target to 160p 250c 70f"), later(2));
    const after = await bot.handle(privateText(111, "egg"), later(3));

    expect(target[0]!.text).toMatch(/^Target set from today/);
    expect(after[0]!.text).toContain("Logged:");
  });
});

describe("ownership", () => {
  it("doesn't let a User edit or delete another User's Food Entry", async () => {
    const { bot, meal } = await logLunch();

    const tap = await bot.handle(buttonTap(222, editData(meal, 0)), later(1));
    const reply = await bot.handle(privateText(222, "egg"), later(2));
    const owner = await bot.handle(privateText(111, "egg"), later(3));

    expect(tap[0]!.text).toContain("couldn't find that food");
    expect(tap[0]!.text).not.toContain("Chicken rice");
    expect(reply[0]!.text).toContain("Logged:"); // 222's next message is a Meal, not an edit
    expect(reply[0]!.text).toContain("Day total: 6p 0c 5f · 70 kcal");
    expect(owner[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });

  it('doesn\'t let "delete the whole meal" or a named delete reach another User\'s Meal', async () => {
    const { bot, meal } = await logLunch();
    const [other] = await bot.handle(privateText(222, "egg"), NOON);

    await bot.handle(buttonTap(222, editData(other!, 0)), later(1));
    await bot.handle(buttonTap(222, editData(meal, 0)), later(2)); // must not replace 222's own pending edit
    const replies = await bot.handle(privateText(222, "remove the coke"), later(3));
    const owner = await bot.handle(privateText(111, "egg"), later(4));

    expect(replies[0]!.text).toContain('couldn\'t find "coke"');
    expect(owner[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });

  it("ignores button data it didn't make", async () => {
    const { bot } = await logLunch();

    const replies = await bot.handle(buttonTap(111, "edit:99999999999999999999999"), later(1));
    const other = await bot.handle(buttonTap(111, "something"), later(1));

    expect(replies[0]!.text).toContain("couldn't find that food");
    expect(other[0]!.text).toContain("couldn't find that food");
  });
});

describe("a new Meal without tapping Edit", () => {
  it("still logs normally", async () => {
    const { bot } = await logLunch();

    const replies = await bot.handle(privateText(111, "egg"), later(1));

    expect(replies[0]!.text).toContain("Logged:\n• Egg (1 large)");
    expect(replies[0]!.text).toContain("Day total: 36p 80c 25f · 672 kcal");
  });
});
