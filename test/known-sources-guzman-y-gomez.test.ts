import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGuzmanYGomez } from "../src/known-sources/guzman-y-gomez.ts";
import type { TextItem } from "../src/known-sources/types.ts";

/** Pages 17 (bowls, burritos), 22 (extras, tenders), 24 (sides, desserts) and 31 (mini salad, extras) of the guide's extracted text. */
const items: TextItem[] = (JSON.parse(readFileSync(new URL("./fixtures/known-sources/gyg-pages.json", import.meta.url), "utf8")) as [number, number, number, string][]).map(
  ([page, x, y, str]) => ({ page, x, y, str }),
);

describe("Guzman y Gomez nutritional guide parser", () => {
  const rows = parseGuzmanYGomez(items);
  const named = (foodName: string) => rows.find((r) => r.foodName === foodName);

  it("reads a burrito per serve, with its weight in grams", () => {
    expect(named("Guzman y Gomez Burrito Mild Grilled Chicken")).toMatchObject({
      brand: "Guzman y Gomez",
      product: "Burrito Mild Grilled Chicken",
      basis: "serving",
      serving: "1 serve (480 g)",
      servingSize: { amount: 480, unit: "g" },
      calories: 777,
      protein: 47.2,
      fat: 26.0,
      carbohydrate: 87.9,
      url: "https://www.guzmanygomez.com.au/wp-content/uploads/2024/01/420x297mm_NutritionalAllergenGuide_Jan2024.pdf",
    });
    expect(named("Guzman y Gomez Bowl Mild Grilled Chicken")).toMatchObject({ servingSize: { amount: 455, unit: "g" }, calories: 663, protein: 42.7, fat: 23.0, carbohydrate: 71.0 });
  });

  it("joins an item name that wraps onto two lines, and drops the section name it repeats", () => {
    expect(named("Guzman y Gomez Two Crispy Chicken Tenders with Sweet Chipotle BBQ sauce")).toMatchObject({
      servingSize: { amount: 106, unit: "g" },
      calories: 241,
      protein: 13.3,
      fat: 9.9,
      carbohydrate: 24.6,
    });
  });

  it("names extras and sides, reading the page's section of each", () => {
    expect(named("Guzman y Gomez Mini Extra Spicy Sauce")).toMatchObject({ calories: 12, protein: 0.2, fat: 0.4, carbohydrate: 1.4 });
    expect(named("Guzman y Gomez Black Beans")).toMatchObject({ servingSize: { amount: 253, unit: "g" }, calories: 154, protein: 7.6, fat: 1.8, carbohydrate: 30.4 });
    expect(named("Guzman y Gomez Mini Salad Mild Grilled Chicken")).toBeDefined();
  });

  it("reads 'less than 0.1' g as a trace of 0", () => {
    expect(named("Guzman y Gomez Extra Smokey Chipotle Salsa")).toMatchObject({ servingSize: { amount: 10, unit: "g" }, calories: 9, protein: 0.1, fat: 0, carbohydrate: 2.0 });
  });

  it("leaves out the 'for spicy add' rows, which only add to another item", () => {
    expect(rows.filter((r) => /spicy add/i.test(r.foodName))).toEqual([]);
  });

  it("gives every item one name", () => {
    expect(new Set(rows.map((r) => r.foodName)).size).toBe(rows.length);
  });

  it("refuses text that has no nutrition tables", () => {
    expect(() => parseGuzmanYGomez([{ page: 1, x: 10, y: 10, str: "Hello" }])).toThrow(/no nutrition/i);
  });
});
