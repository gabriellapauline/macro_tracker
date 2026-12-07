import { describe, expect, it, vi } from "vitest";
import type { GovernmentFacts } from "../src/core/government-database-port.ts";
import { governmentDatabases, governmentDatabasesFromEnv } from "../src/government/government-databases.ts";

const usda: GovernmentFacts = {
  database: "usda",
  description: "Apples, raw",
  protein: 1,
  carbohydrate: 14,
  fat: 0.5,
  calories: 52,
  url: "https://fdc.nal.usda.gov/food-details/1/nutrients",
};
const hpb: GovernmentFacts = { ...usda, database: "hpb", url: "https://example.sg/apple" };

describe("government databases from the environment", () => {
  it("skips USDA without its key, leaving no database at all", () => {
    expect(governmentDatabasesFromEnv({})).toBeUndefined();
    expect(governmentDatabasesFromEnv({ USDA_API_KEY: "" })).toBeUndefined();
    expect(governmentDatabasesFromEnv({ USDA_API_KEY: "   " })).toBeUndefined();
  });

  it("uses USDA when its key is set", () => {
    expect(governmentDatabasesFromEnv({ USDA_API_KEY: "key" })).toBeDefined();
  });
});

describe("the government database port", () => {
  it("answers with what each database has, leaving out those without the Food", async () => {
    const port = governmentDatabases([{ find: async () => hpb }, { find: async () => null }, { find: async () => usda }]);

    expect(await port.lookUp({ name: "apple" })).toEqual([hpb, usda]);
  });

  it("leaves out a database that fails, and keeps the other's answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const port = governmentDatabases([
      { find: async () => Promise.reject(new Error("down")) },
      { find: async () => usda },
    ]);

    expect(await port.lookUp({ name: "apple" })).toEqual([usda]);
    log.mockRestore();
  });

  it("remembers for an hour that no database has a Food, so hawker dishes don't use up the key's rate limit", async () => {
    vi.useFakeTimers();
    try {
      const find = vi.fn(async () => null);
      const port = governmentDatabases([{ find }]);

      await port.lookUp({ name: "Laksa" });
      await port.lookUp({ name: "laksa" });
      expect(find).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(61 * 60 * 1000);
      await port.lookUp({ name: "Laksa" });
      expect(find).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("remembers a name in singular and plural as one Food", async () => {
    const find = vi.fn(async () => null);
    const port = governmentDatabases([{ find }]);

    await port.lookUp({ name: "Apples" });
    await port.lookUp({ name: "apple" });

    expect(find).toHaveBeenCalledTimes(1);
  });

  it("does not stop asking after a lookup the caller gave up on, which only means it was slow", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const find = vi.fn(async () => Promise.reject(new Error("timed out")));
      const port = governmentDatabases([{ find }]);
      const aborted = AbortSignal.abort();

      await port.lookUp({ name: "apple", signal: aborted });
      await port.lookUp({ name: "pear" });

      expect(find).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });

  it("stops asking for a minute once every database has failed, but not for one that fails alone", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const find = vi.fn(async () => Promise.reject(new Error("429")));
      const port = governmentDatabases([{ find }]);

      await port.lookUp({ name: "apple" });
      await port.lookUp({ name: "pear" });
      expect(find).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(61 * 1000);
      await port.lookUp({ name: "pear" });
      expect(find).toHaveBeenCalledTimes(2);

      const other = vi.fn(async () => Promise.reject(new Error("down")));
      const partial = governmentDatabases([{ find: other }, { find: async () => usda }]);
      await partial.lookUp({ name: "apple" });
      await partial.lookUp({ name: "pear" });
      expect(other).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });
});
