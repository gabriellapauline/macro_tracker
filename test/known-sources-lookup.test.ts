import { describe, expect, it } from "vitest";
import type { FoodEntryEstimate } from "../src/core/model-port.ts";
import { loadSnapshot } from "../src/known-sources/snapshot.ts";
import { seedKnownSources } from "../src/known-sources/seed.ts";
import { createRecordingTestBot, fakeOfficialFacts, privateText, scriptedModel } from "./harness.ts";

const now = new Date("2026-12-16T05:00:00Z");

/** The model's rough Estimate of a restaurant item, deliberately different from the brand's own numbers. */
function restaurant(name: string, quantity: string, calories: number): FoodEntryEstimate {
  return { name, quantity, protein: 20, carbohydrate: 40, fat: 20, calories, kind: "restaurant", servings: 1 };
}

describe("Known Sources in a Meal", () => {
  async function botWithKnownSources(script: Parameters<typeof scriptedModel>[0]) {
    const search = fakeOfficialFacts({});
    const made = await createRecordingTestBot(script, { model: scriptedModel(script, {}, search) });
    await seedKnownSources(made.db);
    return { ...made, search };
  }

  it("logs a Daily Cut ingredient, a GYG burrito and a Ya Kun kopi from their own pages, with no web search", async () => {
    const { bot, search } = await botWithKnownSources({
      "roast chicken from the daily cut": [restaurant("The Daily Cut Roast Chicken Breast", "1 portion", 300)],
      "gyg chicken burrito": [restaurant("Guzman y Gomez Burrito Mild Grilled Chicken", "1 burrito", 600)],
      "a ya kun kopi": [restaurant("Ya Kun Kopi", "1 cup", 100)],
    });

    const daily = await bot.handle(privateText(111, "roast chicken from the daily cut"), now);
    expect(daily[0]!.text).toContain("• The Daily Cut Roast Chicken Breast (1 portion): 39p 3c 7f · 235 kcal (source: https://www.thedailycut.sg/macro-calculator/)");

    const gyg = await bot.handle(privateText(111, "gyg chicken burrito"), now);
    expect(gyg[0]!.text).toContain("• Guzman y Gomez Burrito Mild Grilled Chicken (1 burrito): 47p 88c 26f · 777 kcal (source: https://www.guzmanygomez.com.au/");

    const kopi = await bot.handle(privateText(111, "a ya kun kopi"), now);
    expect(kopi[0]!.text).toContain("• Ya Kun Kopi (1 cup): 3p 23c 5f · 145 kcal (source: https://app.yakun.com/nutritional-information)");

    expect(search.searches).toEqual([]);
  });

  it("reaches another User too, since the sources are shared", async () => {
    const { bot, search } = await botWithKnownSources({ "kopi please": [restaurant("Ya Kun Kopi", "1 cup", 100)] });
    const replies = await bot.handle(privateText(222, "kopi please"), now);
    expect(replies[0]!.text).toContain("145 kcal (source: https://app.yakun.com/nutritional-information)");
    expect(search.searches).toEqual([]);
  });
});

describe("the checked-in Known Sources snapshot", () => {
  const { rows } = loadSnapshot();

  it("holds the three brands, each name once, all with the brand's prefix", () => {
    expect(new Set(rows.map((r) => r.brand))).toEqual(new Set(["The Daily Cut", "Guzman y Gomez", "Ya Kun"]));
    expect(new Set(rows.map((r) => r.foodName)).size).toBe(rows.length);
    for (const row of rows) expect(row.foodName.startsWith(`${row.brand} `)).toBe(true);
  });

  it("has Calories that agree with the Macros (4/4/9, within 20%) for every row, which catches a column read wrongly", () => {
    for (const row of rows) {
      const atwater = 4 * row.protein + 4 * row.carbohydrate + 9 * row.fat;
      // Fibre, alcohol and rounding account for the difference; a shifted column is far off.
      expect(Math.abs(row.calories - atwater), row.foodName).toBeLessThanOrEqual(0.2 * Math.max(row.calories, atwater) + 15);
    }
  });
});
