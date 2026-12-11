import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatGenericCsv, parseImport } from "../src/core/import-parsers.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/imports/${name}`, import.meta.url), "utf8");

describe("import parsers", () => {
  it("reads the generic CSV: per-food rows, quoted commas and a daily-total row", () => {
    const parsed = parseImport(fixture("generic.csv"))!;
    expect(parsed.format).toBe("generic");
    expect(parsed.foodEntries).toEqual([
      { day: "2026-12-01", name: "Chicken rice", quantity: "1 plate", protein: 30, carbohydrate: 60, fat: 15, calories: 525 },
      { day: "2026-12-01", name: "Coke Zero, can", quantity: "330 ml", protein: 0, carbohydrate: 0, fat: 0, calories: 0 },
      { day: "2026-12-02", name: "Imported daily total", quantity: "1 day", protein: 150, carbohydrate: 250, fat: 60, calories: 2140 },
    ]);
    expect(parsed.dayTargets).toEqual([]);
  });

  it("round-trips the generic CSV, Targets included", () => {
    const parsed = parseImport(fixture("generic.csv"))!;
    const targets = new Map([["2026-12-01", { protein: 160, carbohydrate: 250, fat: 70, calories: 2270 }]]);
    const again = parseImport(formatGenericCsv(parsed.foodEntries, targets))!;
    expect(again.foodEntries).toEqual(parsed.foodEntries);
    expect(again.dayTargets).toEqual([{ day: "2026-12-01", target: targets.get("2026-12-01") }]);
    expect(parseImport(formatGenericCsv(parsed.foodEntries))!.foodEntries).toEqual(parsed.foodEntries);
  });

  it("fills Calories as 4/4/9 when the generic CSV leaves them blank", () => {
    const parsed = parseImport("date,food,quantity,protein,carbs,fat,calories\n2026-12-01,Egg,1,6,1,5,\n")!;
    expect(parsed.foodEntries[0]!.calories).toBe(73);
  });

  it("reads MyFitnessPal's Nutrition Summary: meal rows add up to one daily total per Day", () => {
    const parsed = parseImport(fixture("myfitnesspal.csv"))!;
    expect(parsed.format).toBe("myfitnesspal");
    expect(parsed.foodEntries).toEqual([
      { day: "2026-12-01", name: "Imported daily total", quantity: "1 day", protein: 65, carbohydrate: 130, fat: 30, calories: 1100 },
      { day: "2026-12-02", name: "Imported daily total", quantity: "1 day", protein: 35, carbohydrate: 60, fat: 18, calories: 600 },
    ]);
  });

  it("reads MyFitnessPal rows that name a food as Food Entries", () => {
    const parsed = parseImport("Date,Meal,Name,Calories,Fat (g),Carbohydrates (g),Protein (g)\n2026-12-01,Lunch,Rice,200,1,44,4\n")!;
    expect(parsed.foodEntries).toEqual([
      { day: "2026-12-01", name: "Rice", quantity: "1 serving", protein: 4, carbohydrate: 44, fat: 1, calories: 200 },
    ]);
  });

  it("reads Cronometer's servings.csv as per-food rows with amount and unit", () => {
    const parsed = parseImport(fixture("cronometer-servings.csv"))!;
    expect(parsed.format).toBe("cronometer");
    expect(parsed.foodEntries).toEqual([
      { day: "2026-12-01", name: "Oats, rolled", quantity: "50 g", protein: 6.5, carbohydrate: 33, fat: 3.5, calories: 190 },
      { day: "2026-12-01", name: "Egg", quantity: "2 Large", protein: 12, carbohydrate: 1, fat: 10, calories: 140 },
    ]);
  });

  it("reads Cronometer's dailysummary.csv as daily totals, ignoring Days with nothing logged", () => {
    const parsed = parseImport(fixture("cronometer-dailysummary.csv"))!;
    expect(parsed.format).toBe("cronometer");
    expect(parsed.foodEntries).toEqual([
      { day: "2026-12-01", name: "Imported daily total", quantity: "1 day", protein: 150, carbohydrate: 220, fat: 70, calories: 2000 },
    ]);
  });

  it("reads MacroFactor's daily rows with their Targets, including Days with a Target but no food", () => {
    const parsed = parseImport(fixture("macrofactor.csv"))!;
    expect(parsed.format).toBe("macrofactor");
    expect(parsed.foodEntries.map((e) => [e.day, e.calories])).toEqual([
      ["2026-12-01", 2100],
      ["2026-12-03", 1900],
    ]);
    expect(parsed.dayTargets).toEqual([
      { day: "2026-12-01", target: { protein: 170, carbohydrate: 240, fat: 65, calories: 2200 } },
      { day: "2026-12-02", target: { protein: 160, carbohydrate: 200, fat: 60, calories: 2000 } },
      { day: "2026-12-03", target: { protein: 160, carbohydrate: 200, fat: 60, calories: 2000 } },
    ]);
  });

  it("copes with a BOM and CRLF, and counts unreadable rows", () => {
    const text =
      "﻿date,food,quantity,protein,carbs,fat,calories\r\n2026-12-01,Egg,1,6,1,5,73\r\nnot a day,Egg,1,6,1,5,73\r\n2026-12-02,Egg,1,x,1,5,73\r\n2026-12-02,Egg,1,-6,1,5,73\r\n";
    const parsed = parseImport(text)!;
    expect(parsed.foodEntries).toHaveLength(1);
    expect(parsed.skippedRows).toBe(3);
  });

  it("keeps unnamed rows as separate foods, and refuses decimal commas rather than misreading them", () => {
    const parsed = parseImport(
      'date,food,quantity,protein,carbs,fat,calories\n2026-12-01,,1,6,1,5,73\n2026-12-01,,1,2,1,1,25\n2026-12-01,Egg,1,"12,5",1,5,73\n2026-12-01,Oil,1,0,0,1,"1,234"\n',
    )!;
    expect(parsed.foodEntries.map((e) => e.name)).toEqual(["Unnamed food", "Unnamed food", "Oil"]);
    expect(parsed.foodEntries[2]!.calories).toBe(1234);
    expect(parsed.skippedRows).toBe(1);
  });

  it("skips hex, exponent and absurdly large numbers", () => {
    const parsed = parseImport(
      "date,food,quantity,protein,carbs,fat,calories\n2026-12-01,A,1,0x1F,0,0,10\n2026-12-01,B,1,1e5,0,0,10\n2026-12-01,C,1,1,0,0,1000000\n",
    )!;
    expect(parsed.foodEntries).toEqual([]);
    expect(parsed.skippedRows).toBe(3);
  });

  it("counts a Target it cannot read as a skipped row", () => {
    const header = "Date,Expenditure,Calories (kcal),Protein (g),Fat (g),Carbs (g),Target Protein (g),Target Fat (g),Target Carbs (g)\n";
    const parsed = parseImport(`${header}2026-12-01,1,100,1,1,1,"1,5",50,100\n2026-12-02,1,100,1,1,1,150,,100\n`)!;
    expect(parsed.dayTargets).toEqual([]);
    expect(parsed.skippedRows).toBe(2);
  });

  it("counts a row once even when its Target and food are both unreadable, and reads '.5' and '5.'", () => {
    const header = "Date,Expenditure,Calories (kcal),Protein (g),Fat (g),Carbs (g),Target Protein (g),Target Fat (g),Target Carbs (g)\n";
    const parsed = parseImport(`${header}2026-12-01,1,abc,1,1,1,abc,50,100\n2026-12-02,1,100,.5,5.,1,150,50,100\n`)!;
    expect(parsed.skippedRows).toBe(1);
    expect(parsed.foodEntries).toEqual([
      { day: "2026-12-02", name: "Imported daily total", quantity: "1 day", protein: 0.5, carbohydrate: 1, fat: 5, calories: 100 },
    ]);
  });

  it("recognises nothing else", () => {
    expect(parseImport("a,b,c\n1,2,3\n")).toBeNull();
    expect(parseImport("")).toBeNull();
  });
});
