import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseYaKun } from "../src/known-sources/ya-kun.ts";
import type { TextItem } from "../src/known-sources/types.ts";

/** Pages 1 to 3 of the Ya Kun nutrition PDF, as extracted text. */
const items: TextItem[] = (JSON.parse(readFileSync(new URL("./fixtures/known-sources/yakun-pages.json", import.meta.url), "utf8")) as [number, number, number, string][]).map(
  ([page, x, y, str]) => ({ page, x, y, str }),
);

describe("Ya Kun nutrition PDF parser", () => {
  const rows = parseYaKun(items);
  const named = (foodName: string) => rows.find((r) => r.foodName === foodName);

  it("turns a cup's per 100 ml facts into the facts of the whole cup, with the cup's volume", () => {
    // PDF: Coffee, 8oz, Hot: 61.04 kcal, protein 1.28 g, fat 1.92 g, carbohydrate 9.65 g per 100 ml. 8 oz = 237 ml.
    expect(named("Ya Kun Kopi 8 oz")).toMatchObject({
      brand: "Ya Kun",
      product: "Kopi 8 oz",
      basis: "serving",
      serving: "1 cup (8 oz, 237 ml)",
      servingSize: { amount: 237, unit: "ml" },
      calories: 144.7,
      protein: 3,
      fat: 4.6,
      carbohydrate: 22.9,
      url: "https://app.yakun.com/nutritional-information",
    });
  });

  it("answers a plain 'Ya Kun kopi' with the usual hot 8 oz cup", () => {
    const plain = named("Ya Kun Kopi")!;
    expect(plain).toBeDefined();
    expect({ ...plain, foodName: "", product: "" }).toEqual({ ...named("Ya Kun Kopi 8 oz")!, foodName: "", product: "" });
  });

  it("keeps iced drinks per 100 ml, since a cup's volume includes ice", () => {
    // PDF: Coffee, 12oz, Iced: 89.25 kcal, protein 1.55 g, fat 2.78 g, carbohydrate 14.49 g per 100 ml.
    expect(named("Ya Kun Iced Kopi 12 oz")).toMatchObject({ basis: "per_100", servingSize: null, calories: 89.25, protein: 1.55, fat: 2.78, carbohydrate: 14.49 });
    expect(named("Ya Kun Iced Kopi")).toMatchObject({ basis: "per_100", calories: 89.25 });
  });

  it("calls coffee and tea by the names Ya Kun's customers use", () => {
    expect(named("Ya Kun Kopi O 8 oz")).toBeDefined();
    expect(named("Ya Kun Kopi C 8 oz")).toBeDefined();
    expect(named("Ya Kun Teh 8 oz")).toBeDefined();
  });

  it("keeps a canister per 100 ml, as the PDF gives it", () => {
    expect(named("Ya Kun Kopi Canister")).toMatchObject({ basis: "per_100", servingSize: null, calories: 58.37, protein: 1.11, fat: 1.79, carbohydrate: 9.44 });
  });

  it("states one set of facts per name", () => {
    expect(new Set(rows.map((r) => r.foodName)).size).toBe(rows.length);
  });

  it("refuses text with no drink tables", () => {
    expect(() => parseYaKun([{ page: 1, x: 10, y: 10, str: "Hello" }])).toThrow(/no drinks/i);
  });
});

describe("Ya Kun trace values", () => {
  it("reads a trace such as '<0.1' as 0 instead of aborting the refresh", () => {
    const label = items.find((i) => i.str === "Fat (g)")!;
    const value = items.find((i) => i.page === label.page && Math.abs(i.y - label.y) <= 2 && i.x > label.x && i.str !== "Fat (g)")!;
    const traced = items.map((i) => (i === value ? { ...i, str: "<0.1" } : i));
    const rows = parseYaKun(traced);
    expect(rows.some((r) => r.fat === 0)).toBe(true);
  });

  it("does not read a '<1' Calories figure as 0", () => {
    const label = items.find((i) => i.str === "Energy (kcal)")!;
    const value = items.find((i) => i.page === label.page && Math.abs(i.y - label.y) <= 2 && i.x > label.x && i.str !== "Energy (kcal)")!;
    expect(() => parseYaKun(items.map((i) => (i === value ? { ...i, str: "<1" } : i)))).toThrow(/unreadable drink card/);
  });
});
