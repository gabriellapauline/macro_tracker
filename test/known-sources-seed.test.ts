import { describe, expect, it, onTestFinished } from "vitest";
import { findOfficialSource } from "../src/core/knowledge-store.ts";
import { seedKnownSources } from "../src/known-sources/seed.ts";
import type { Snapshot, SnapshotRow } from "../src/known-sources/snapshot.ts";
import { migrate } from "../src/db/migrate.ts";
import { testDatabase } from "./harness.ts";

const URL_ = "https://www.thedailycut.sg/macro-calculator/";
const chicken: SnapshotRow = {
  brand: "The Daily Cut",
  foodName: "The Daily Cut Roast Chicken Breast",
  product: "Roast Chicken Breast",
  serving: "1 portion",
  basis: "serving",
  servingSize: null,
  calories: 235.4,
  protein: 39.4,
  carbohydrate: 2.8,
  fat: 7.4,
  url: URL_,
  retrievedAt: "2026-12-16T00:00:00.000Z",
};
const snapshot = (...rows: SnapshotRow[]): Snapshot => ({ version: 1, rows });

async function freshDb() {
  const db = testDatabase();
  onTestFinished(() => db.close());
  await migrate(db);
  return db;
}
async function count(db: Awaited<ReturnType<typeof freshDb>>) {
  return Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM official_sources`)).rows[0]!.n);
}

describe("seeding the knowledge store from the Known Sources snapshot", () => {
  it("stores each row as a shared brand Official Source with no contributor, found before any web search", async () => {
    const db = await freshDb();
    await seedKnownSources(db, snapshot(chicken));

    const found = await findOfficialSource(db, "The Daily Cut Roast Chicken Breast");
    expect(found).toMatchObject({
      kind: "brand",
      foodName: "The Daily Cut Roast Chicken Breast",
      product: "The Daily Cut Roast Chicken Breast",
      serving: "1 portion",
      basis: "serving",
      calories: 235.4,
      protein: 39.4,
      carbohydrate: 2.8,
      fat: 7.4,
      url: URL_,
      contributedBy: null,
      shared: true,
      review: "none",
    });
    expect(found!.retrievedAt).toEqual(new Date("2026-12-16T00:00:00.000Z"));
  });

  it("is idempotent: starting again adds nothing", async () => {
    const db = await freshDb();
    await seedKnownSources(db, snapshot(chicken));
    await seedKnownSources(db, snapshot(chicken));
    expect(await count(db)).toBe(1);
  });

  it("adds a new row only where the facts changed, and the newest wins", async () => {
    const db = await freshDb();
    await seedKnownSources(db, snapshot(chicken));
    const changed = { ...chicken, calories: 240, retrievedAt: "2027-01-10T00:00:00.000Z" };
    await seedKnownSources(db, snapshot(changed));
    expect(await count(db)).toBe(2);
    expect(await findOfficialSource(db, chicken.foodName)).toMatchObject({ calories: 240 });
  });

  it("does not bring back a row the owner removed", async () => {
    const db = await freshDb();
    await seedKnownSources(db, snapshot(chicken));
    await db.query(`UPDATE official_sources SET review = 'removed'`);
    await seedKnownSources(db, snapshot(chicken));
    expect(await count(db)).toBe(1);
    expect(await findOfficialSource(db, chicken.foodName)).toBeNull();
  });

  it("stores a per 100 ml row with its basis", async () => {
    const db = await freshDb();
    const canister: SnapshotRow = { ...chicken, brand: "Ya Kun", foodName: "Ya Kun Kopi Canister", product: "Kopi Canister", serving: "100 ml", basis: "per_100", url: "https://app.yakun.com/nutritional-information" };
    await seedKnownSources(db, snapshot(canister));
    expect(await findOfficialSource(db, "Ya Kun Kopi Canister")).toMatchObject({ basis: "per_100", servingSize: null });
  });

  it("uses the facts again when a page changes and then changes back", async () => {
    const db = await freshDb();
    await seedKnownSources(db, snapshot(chicken));
    await seedKnownSources(db, snapshot({ ...chicken, calories: 250, retrievedAt: "2027-01-10T00:00:00.000Z" }));
    await seedKnownSources(db, snapshot({ ...chicken, retrievedAt: "2027-02-01T00:00:00.000Z" }));
    expect(await findOfficialSource(db, chicken.foodName)).toMatchObject({ calories: 235.4 });
    // And a restart after that adds nothing.
    expect(await seedKnownSources(db, snapshot({ ...chicken, retrievedAt: "2027-02-01T00:00:00.000Z" }))).toBe(0);
  });

  it("does not match a bare product name without its brand", async () => {
    const db = await freshDb();
    await seedKnownSources(db, snapshot(chicken));
    expect(await findOfficialSource(db, "Roast Chicken Breast")).toBeNull();
  });
});

describe("seeding reports a row it cannot save", () => {
  it("warns with the row's name instead of skipping it silently", async () => {
    const db = await freshDb();
    const warnings: string[] = [];
    const unsavable = { ...chicken, foodName: "!!!", product: "!!!" };
    const added = await seedKnownSources(db, snapshot(unsavable, chicken), (m) => warnings.push(m));
    expect(added).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("!!!");
  });
});
