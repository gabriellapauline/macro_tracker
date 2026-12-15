import { describe, expect, it } from "vitest";
import { mergeSnapshot, withPlausibleCalories } from "../src/known-sources/refresh.ts";
import type { Snapshot, SnapshotRow } from "../src/known-sources/snapshot.ts";
import type { KnownRow } from "../src/known-sources/types.ts";

const parsed = (name: string, calories: number): KnownRow => ({
  brand: "The Daily Cut",
  foodName: `The Daily Cut ${name}`,
  product: name,
  serving: "1 portion",
  basis: "serving",
  servingSize: null,
  calories,
  protein: 1,
  carbohydrate: 2,
  fat: 3,
  url: "https://www.thedailycut.sg/macro-calculator/",
});
const stored = (row: KnownRow, retrievedAt: string): SnapshotRow => ({ ...row, retrievedAt });

const earlier = "2026-12-01T00:00:00.000Z";
const now = new Date("2026-12-16T00:00:00.000Z");

describe("refreshing the Known Sources snapshot", () => {
  const previous: Snapshot = { version: 1, rows: [stored(parsed("Brown Rice", 190), earlier), stored(parsed("Quinoa", 197), earlier)] };

  it("keeps the date of facts that did not change, so seeding adds nothing for them", () => {
    const next = mergeSnapshot(previous, [parsed("Brown Rice", 190), parsed("Quinoa", 197)], now);
    expect(next.rows.map((r) => r.retrievedAt)).toEqual([earlier, earlier]);
  });

  it("dates changed and new facts now, as new rows to insert", () => {
    const next = mergeSnapshot(previous, [parsed("Brown Rice", 200), parsed("Quinoa", 197), parsed("Pesto", 142)], now);
    expect(next.rows.map((r) => [r.product, r.calories, r.retrievedAt])).toEqual([
      ["Brown Rice", 200, now.toISOString()],
      ["Quinoa", 197, earlier],
      ["Pesto", 142, now.toISOString()],
    ]);
  });

  it("refuses a page that lost most of its items, which means the parser or the page broke", () => {
    const many: Snapshot = { version: 1, rows: Array.from({ length: 10 }, (_, i) => stored(parsed(`Item ${i}`, 100 + i), earlier)) };
    expect(() => mergeSnapshot(many, [parsed("Item 0", 100)], now)).toThrow(/down from 10/);
  });

  it("lets a brand leave the registry", () => {
    const other: KnownRow = { ...parsed("Pesto", 142), brand: "Ya Kun", foodName: "Ya Kun Pesto" };
    expect(mergeSnapshot(previous, [other], now).rows.map((r) => r.brand)).toEqual(["Ya Kun"]);
  });

  it("refuses when a registered brand has no rows left at all", () => {
    const other: KnownRow = { ...parsed("Pesto", 142), brand: "Ya Kun", foodName: "Ya Kun Pesto" };
    expect(() => mergeSnapshot(previous, [other], now, ["The Daily Cut", "Ya Kun"])).toThrow(/The Daily Cut.*0 rows/);
  });

  it("refuses names with control or bidi characters, which the bot never stores or shows", () => {
    expect(() => mergeSnapshot({ version: 1, rows: [] }, [parsed("Pesto\u202e", 142)], now)).toThrow();
    expect(() => mergeSnapshot({ version: 1, rows: [] }, [parsed("Pesto\n", 142)], now)).toThrow();
  });

  it("refuses two rows with one name", () => {
    expect(() => mergeSnapshot({ version: 1, rows: [] }, [parsed("Pesto", 142), parsed("Pesto", 150)], now)).toThrow();
  });

  it("accepts a first snapshot", () => {
    expect(mergeSnapshot({ version: 1, rows: [] }, [parsed("Pesto", 142)], now).rows).toHaveLength(1);
  });

  it("leaves out rows whose Calories don't add up with their Macros, as a label photo would be refused", () => {
    // 1 g protein, 2 g carbohydrate and 3 g fat are 39 kcal by 4/4/9.
    const { kept, rejected } = withPlausibleCalories([parsed("Fine", 41), parsed("Off", 120), { ...parsed("Zero", 0), protein: 0, carbohydrate: 0, fat: 0 }]);
    expect(kept.map((r) => r.product)).toEqual(["Fine", "Zero"]);
    expect(rejected.map((r) => r.product)).toEqual(["Off"]);
  });
});
