import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { EditChangeOutput, EditOutput, READ_EDIT_SYSTEM, editPrompt, toEditReading } from "../src/model/read-edit.ts";

const none: Omit<z.infer<typeof EditChangeOutput>, "kind"> = {
  quantity: null,
  scale: null,
  protein: null,
  carbohydrate: null,
  fat: null,
  calories: null,
  foods: null,
  wording: null,
  target: null,
  name: null,
  day: null,
  foodEntries: null,
};

const change = (fields: Partial<typeof none> & { kind: string }) => ({ ...none, ...fields }) as z.infer<typeof EditChangeOutput>;
const reading = (...changes: ReturnType<typeof change>[]) => ({ kind: "changes" as const, changes });

const TOFU = { name: "Tofu", quantity: "1 plate", protein: 12, carbohydrate: 3, fat: 7, calories: 120, kind: "generic" as const, servings: 1, grams: null, typicalServingGrams: null, assumption: null };

const COKE = {
  name: "Coke Zero",
  quantity: "330 ml",
  protein: 0,
  carbohydrate: 0,
  fat: 0,
  calories: 2,
  kind: "branded" as const,
  servings: 1,
  grams: null,
  typicalServingGrams: null,
  assumption: null,
};

describe("the Edit prompt", () => {
  it("states the rules of the one call", () => {
    expect(READ_EDIT_SYSTEM).toContain("in one answer");
    expect(READ_EDIT_SYSTEM).toContain("Preparation Correction");
    expect(READ_EDIT_SYSTEM).toContain("what the correction adds or removes");
    expect(READ_EDIT_SYSTEM).toContain("not the dish's total");
    expect(READ_EDIT_SYSTEM).toContain("never a future Day");
    expect(READ_EDIT_SYSTEM).toContain("YYYY-MM-DD");
    expect(READ_EDIT_SYSTEM).toContain("keeps the quantity of the tapped Food Entry");
    expect(READ_EDIT_SYSTEM).toContain("its servings and grams are for that quantity too");
  });

  it("names every kind of change", () => {
    for (const kind of ["portion", "nutrition", "food", "preparation", "note", "delete", "add", "move", "ambiguous"]) {
      expect(READ_EDIT_SYSTEM).toContain(`- ${kind}:`);
    }
  });

  it("puts every added Food in one add change", () => {
    expect(READ_EDIT_SYSTEM).toContain("Put every Food the reply adds in one add change");
  });

  it("turns a Day phrase into a move, however many other changes the reply makes", () => {
    expect(READ_EDIT_SYSTEM).toContain("Any Day the reply names");
    expect(READ_EDIT_SYSTEM).toContain("never drop it");
    // "this was yesterday" moves the whole Meal.
    expect(READ_EDIT_SYSTEM).toContain('"this was yesterday" is a move of the whole Meal (target meal)');
    // "also had X yesterday" is an add, then a move of the added Food, by name.
    expect(READ_EDIT_SYSTEM).toContain('"also had a coke yesterday" is two changes: an add of the coke, then a move with target named "coke"');
    expect(READ_EDIT_SYSTEM).toContain("The add is applied before the move");
    // The case Gemini got wrong: a preparation, an add and a move in one reply.
    expect(READ_EDIT_SYSTEM).toContain("fried in a lot of oil, and also had a coke yesterday");
  });

  it("gives the model the tapped Food Entry, its Meal, both Days and the reply", () => {
    const prompt = editPrompt({
      foodEntry: { name: "Paneer", quantity: "1 plate", protein: 20, carbohydrate: 10, fat: 30, calories: 400, source: "official" },
      otherFoodEntries: ["Roti", "Coke Zero"],
      mealDay: "2026-12-10",
      today: "2026-12-11",
      text: "it was tofu",
    });
    expect(prompt).toContain("Today: 2026-12-11");
    expect(prompt).toContain("The Meal's Day: 2026-12-10");
    expect(prompt).toContain("Paneer");
    expect(prompt).toContain("1 plate");
    expect(prompt).toContain("20 g protein");
    expect(prompt).toContain("400 kcal");
    expect(prompt).toContain("an Official Source");
    expect(prompt).toContain("Roti, Coke Zero");
    expect(prompt).toContain("Reply: it was tofu");
  });
});

describe("the Edit schema", () => {
  it("accepts every kind of change", () => {
    const output = {
      kind: "changes",
      changes: [
        change({ kind: "portion", quantity: "300 g", scale: 1.5 }),
        change({ kind: "nutrition", protein: 30 }),
        change({ kind: "food", foods: [TOFU, { ...TOFU, name: "Egg" }] }),
        change({ kind: "preparation", protein: 0, carbohydrate: 0, fat: 15, calories: 135, wording: "fried in a lot of oil" }),
        change({ kind: "note", wording: "it was for lunch" }),
        change({ kind: "delete", target: "named", name: "coke" }),
        change({ kind: "add", foodEntries: [COKE] }),
        change({ kind: "move", target: "meal", day: "2026-12-10" }),
        change({ kind: "ambiguous", quantity: "30 g", scale: 0.5, protein: 30 }),
      ],
    };
    expect(EditOutput.parse(output).changes).toHaveLength(9);
  });

  it("accepts several changes at once, and no changes at all", () => {
    expect(EditOutput.parse(reading(change({ kind: "portion", quantity: "half", scale: 0.5 }), change({ kind: "delete", target: "named", name: "coke" }))).changes).toHaveLength(2);
    expect(EditOutput.parse({ kind: "unclear", changes: [] }).kind).toBe("unclear");
  });

  it("reads a preparation, an add and a move of the added Food from one reply", () => {
    const output = EditOutput.parse(
      reading(
        change({ kind: "preparation", protein: 0, carbohydrate: 0, fat: 15, calories: 135, wording: "fried in a lot of oil" }),
        change({ kind: "add", foodEntries: [COKE] }),
        change({ kind: "move", target: "named", name: "coke", day: "2026-12-10" }),
      ),
    );
    expect(toEditReading(output)).toMatchObject({
      kind: "changes",
      changes: [{ kind: "preparation" }, { kind: "add" }, { kind: "move", target: "named", name: "coke", day: "2026-12-10" }],
    });
  });

  it("says in the schema that a named move may be of a Food the same reply adds", () => {
    expect(EditChangeOutput.shape.name.description).toContain("adds");
  });

  it("rejects a kind it doesn't know", () => {
    expect(EditOutput.safeParse(reading(change({ kind: "teleport" }))).success).toBe(false);
  });
});

describe("reading the model's answer to a reply to Edit", () => {
  const read = (...changes: ReturnType<typeof change>[]) => toEditReading(EditOutput.parse(reading(...changes)));

  it("keeps only the nutrition the reply stated", () => {
    expect(read(change({ kind: "nutrition", protein: 30 }))).toEqual({
      kind: "changes",
      changes: [{ kind: "nutrition", facts: { protein: 30 } }],
    });
  });

  it("keeps both readings of an ambiguous reply", () => {
    expect(read(change({ kind: "ambiguous", quantity: "30 g", scale: 0.5, protein: 30 }))).toEqual({
      kind: "changes",
      changes: [{ kind: "ambiguous", portion: { quantity: "30 g", scale: 0.5 }, facts: { protein: 30 } }],
    });
  });

  it("reads every kind of change, in the order given", () => {
    expect(
      read(
        change({ kind: "food", foods: [TOFU] }),
        change({ kind: "preparation", protein: 1, carbohydrate: 2, fat: 3, calories: 4, wording: "no rice" }),
        change({ kind: "note", wording: "for lunch" }),
        change({ kind: "delete", target: "meal" }),
        change({ kind: "add", foodEntries: [COKE] }),
        change({ kind: "move", target: "named", name: "coke", day: "2026-12-10" }),
      ),
    ).toEqual({
      kind: "changes",
      changes: [
        { kind: "food", foods: [TOFU] },
        { kind: "preparation", protein: 1, carbohydrate: 2, fat: 3, calories: 4, wording: "no rice" },
        { kind: "note", text: "for lunch" },
        { kind: "delete", target: "meal" },
        { kind: "add", foodEntries: [COKE] },
        { kind: "move", target: "named", name: "coke", day: "2026-12-10" },
      ],
    });
  });

  it("reads a preparation as a signed change, negative values included", () => {
    expect(read(change({ kind: "preparation", protein: -2, carbohydrate: -30, fat: 0, calories: -85, wording: " no rice " }))).toEqual({
      kind: "changes",
      changes: [{ kind: "preparation", protein: -2, carbohydrate: -30, fat: 0, calories: -85, wording: "no rice" }],
    });
  });

  it("is unclear when the model says so, or gives no changes", () => {
    expect(toEditReading(EditOutput.parse({ kind: "unclear", changes: [] }))).toEqual({ kind: "unclear" });
    expect(toEditReading(EditOutput.parse({ kind: "changes", changes: [] }))).toEqual({ kind: "unclear" });
  });

  it.each([
    ["nutrition without any value", change({ kind: "nutrition" })],
    ["ambiguous without a portion", change({ kind: "ambiguous", protein: 30 })],
    ["ambiguous without nutrition", change({ kind: "ambiguous", quantity: "30 g", scale: 0.5 })],
    ["portion without a scale", change({ kind: "portion", quantity: "30 g" })],
    ["a food change without Foods", change({ kind: "food", foods: [] })],
    ["a preparation without every number", change({ kind: "preparation", protein: 1, wording: "no rice" })],
    ["a note without text", change({ kind: "note" })],
    ["a delete without a target", change({ kind: "delete" })],
    ["a named delete without a name", change({ kind: "delete", target: "named" })],
    ["an add without Foods", change({ kind: "add", foodEntries: [] })],
    ["a move without a Day", change({ kind: "move", target: "meal" })],
    ["a move to a Day that isn't a date", change({ kind: "move", target: "meal", day: "yesterday" })],
  ])("is unclear for %s, even beside a good change", (_, bad) => {
    expect(read(bad)).toEqual({ kind: "unclear" });
    expect(read(change({ kind: "portion", quantity: "half", scale: 0.5 }), bad)).toEqual({ kind: "unclear" });
  });
});
