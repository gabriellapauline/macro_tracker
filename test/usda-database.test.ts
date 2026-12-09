import { describe, expect, it } from "vitest";
import { createUsdaDatabase } from "../src/government/usda-database.ts";

/** A FoodData Central search result, trimmed to the fields the adapter reads. */
function food(fdcId: number, description: string, nutrients: Record<string, number> = {}) {
  const defaults: Record<string, number> = { "203": 1, "204": 2, "205": 3, "208": 50 };
  const values = { ...defaults, ...nutrients };
  return {
    fdcId,
    description,
    foodNutrients: Object.entries(values).map(([nutrientNumber, value]) => ({
      nutrientNumber,
      unitName: nutrientNumber === "208" ? "KCAL" : "G",
      value,
    })),
  };
}

/** A fake fetch answering with `foods`, recording the requests made. */
function fakeFetch(foods: unknown[], init: { status?: number; portions?: unknown[] | Error; later?: unknown[] } = {}) {
  const requests: { url: URL; headers: Headers }[] = [];
  let searches = 0;
  const fetch = async (input: URL | string, options?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, headers: new Headers(options?.headers) });
    if (url.pathname.startsWith("/fdc/v1/food/")) {
      if (init.portions instanceof Error) throw init.portions;
      return new Response(JSON.stringify({ foodPortions: init.portions ?? [] }));
    }
    // A later search (the retry) can answer differently.
    const answer = searches++ > 0 && init.later ? init.later : foods;
    return new Response(JSON.stringify({ foods: answer }), { status: init.status ?? 200 });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

describe("USDA FoodData Central adapter", () => {
  it("searches the generic data types with the key in a header, not in the URL", async () => {
    const { fetch, requests } = fakeFetch([food(1, "Apples, raw, with skin")]);

    await createUsdaDatabase({ apiKey: "secret", fetch }).find({ name: "apple" });

    const { url, headers } = requests[0]!;
    expect(url.origin + url.pathname).toBe("https://api.nal.usda.gov/fdc/v1/foods/search");
    expect(url.searchParams.get("query")).toBe("apple");
    expect(url.searchParams.get("dataType")).toBe("Foundation,SR Legacy");
    expect(headers.get("X-Api-Key")).toBe("secret");
    expect(url.toString()).not.toContain("secret");
  });

  it("reads Macros and Calories per 100 g, and links the food's entry", async () => {
    const { fetch } = fakeFetch([food(171688, "Apples, raw, with skin", { "203": 0.26, "204": 0.17, "205": 13.8, "208": 52 })]);

    const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "apple" });

    expect(facts).toEqual({
      database: "usda",
      description: "Apples, raw, with skin",
      protein: 0.26,
      fat: 0.17,
      carbohydrate: 13.8,
      calories: 52,
      url: "https://fdc.nal.usda.gov/food-details/171688/nutrients",
    });
  });

  it("falls back to the Atwater energy of Foundation foods, and to no Calories", async () => {
    const atwater = { ...food(2, "Apples, raw"), foodNutrients: food(2, "x", {}).foodNutrients.filter((n) => n.nutrientNumber !== "208") };
    atwater.foodNutrients.push({ nutrientNumber: "958", unitName: "KCAL", value: 49 });
    const none = { ...food(3, "Pears, raw"), foodNutrients: atwater.foodNutrients.filter((n) => n.nutrientNumber !== "958") };

    expect((await createUsdaDatabase({ apiKey: "k", fetch: fakeFetch([atwater]).fetch }).find({ name: "apple" }))!.calories).toBe(49);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: fakeFetch([none]).fetch }).find({ name: "pear" }))!.calories).toBeNull();
  });

  it("skips foods that are a different thing than the name, even when the search ranks them first", async () => {
    const { fetch } = fakeFetch([
      food(1, "Croissants, apple"),
      food(2, "Babyfood, juice, apple"),
      food(3, "Apples, dried, sulfured, uncooked"),
      food(4, "Apples, raw, without skin"),
    ]);

    const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "Apple" });

    expect(facts!.description).toBe("Apples, raw, without skin");
  });

  it("matches plural names and multi-word names", async () => {
    const eggs = fakeFetch([food(1, "Bagels, egg"), food(2, "Egg, whole, raw, fresh")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: eggs.fetch }).find({ name: "Eggs" }))!.description).toBe(
      "Egg, whole, raw, fresh",
    );
    const chicken = fakeFetch([
      food(1, "Lunchmeat, chicken breast, sliced"),
      food(2, "Chicken breast tenders, breaded, uncooked"),
      food(3, "Chicken, breast, boneless, skinless, raw"),
    ]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: chicken.fetch }).find({ name: "Chicken breast" }))!.description).toBe(
      "Chicken, breast, boneless, skinless, raw",
    );
  });

  it("prefers the plain Food over a variant or part of it the name didn't ask for", async () => {
    const milk = fakeFetch([
      food(1, "Milk, human, mature, fluid"),
      food(2, "Milk, whole, 3.25% milkfat, with added vitamin D"),
    ]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: milk.fetch }).find({ name: "milk" }))!.description).toBe(
      "Milk, whole, 3.25% milkfat, with added vitamin D",
    );
    const eggs = fakeFetch([food(1, "Egg, white, raw, fresh"), food(2, "Egg, yolk, raw, fresh"), food(3, "Egg, whole, raw, fresh")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: eggs.fetch }).find({ name: "egg" }))!.description).toBe(
      "Egg, whole, raw, fresh",
    );
    const rice = fakeFetch([food(1, "Rice, brown, long-grain, cooked"), food(2, "Rice, white, long-grain, cooked")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: rice.fetch }).find({ name: "rice" }))!.description).toBe(
      "Rice, brown, long-grain, cooked",
    );
    const white = fakeFetch([food(1, "Egg, white, raw, fresh")]);
    expect(await createUsdaDatabase({ apiKey: "k", fetch: white.fetch }).find({ name: "egg white" })).not.toBeNull();
  });

  it("finds Foods USDA files under a category", async () => {
    const salmon = fakeFetch([food(1, "Fish, salmon, Atlantic, wild, raw"), food(2, "Fish, tuna, fresh, raw")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: salmon.fetch }).find({ name: "salmon" }))!.description).toBe(
      "Fish, salmon, Atlantic, wild, raw",
    );
    const nuts = fakeFetch([food(1, "Nuts, almonds"), food(2, "Nuts, walnuts, english")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: nuts.fetch }).find({ name: "almonds" }))!.description).toBe("Nuts, almonds");
    expect(await createUsdaDatabase({ apiKey: "k", fetch: nuts.fetch }).find({ name: "fish" })).toBeNull();
  });

  it("ignores energy that isn't in kcal", async () => {
    const kj = { ...food(1, "Apples, raw"), foodNutrients: food(1, "x", {}).foodNutrients.map((n) => (n.nutrientNumber === "208" ? { ...n, unitName: "kJ" } : n)) };

    expect((await createUsdaDatabase({ apiKey: "k", fetch: fakeFetch([kj]).fetch }).find({ name: "apple" }))!.calories).toBeNull();
  });

  it("takes the first of equally good matches, since the search ranks by relevance", async () => {
    const { fetch } = fakeFetch([food(1, "Bananas, raw"), food(2, "Bananas, ripe")]);

    expect((await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "banana" }))!.description).toBe("Bananas, raw");
  });

  it("has nothing when no food matches or a food lacks Macros", async () => {
    const lacking = { ...food(1, "Apples, raw"), foodNutrients: [{ nutrientNumber: "208", unitName: "KCAL", value: 52 }] };

    expect(await createUsdaDatabase({ apiKey: "k", fetch: fakeFetch([food(1, "Croissants, apple")]).fetch }).find({ name: "apple" })).toBeNull();
    expect(await createUsdaDatabase({ apiKey: "k", fetch: fakeFetch([lacking]).fetch }).find({ name: "apple" })).toBeNull();
    expect(await createUsdaDatabase({ apiKey: "k", fetch: fakeFetch([]).fetch }).find({ name: "apple" })).toBeNull();
  });

  it("fails on an HTTP error so the caller can leave the database out", async () => {
    const { fetch } = fakeFetch([], { status: 429 });

    await expect(createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "apple" })).rejects.toThrow(/429/);
  });

  it("prefers the cooked entry for a plain name when there is one, since that is how rice or chicken is eaten", async () => {
    const rice = fakeFetch([food(1, "Rice, white, long-grain, raw"), food(2, "Rice, white, long-grain, cooked")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: rice.fetch }).find({ name: "rice" }))!.description).toBe(
      "Rice, white, long-grain, cooked",
    );
    const asked = fakeFetch([food(1, "Rice, white, long-grain, raw"), food(2, "Rice, white, long-grain, cooked")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: asked.fetch }).find({ name: "raw rice" }))!.description).toBe(
      "Rice, white, long-grain, raw",
    );
    const apple = fakeFetch([food(1, "Apples, raw, with skin")]);
    expect((await createUsdaDatabase({ apiKey: "k", fetch: apple.fetch }).find({ name: "apple" }))!.description).toBe(
      "Apples, raw, with skin",
    );
  });

  it("keeps the raw entry for Foods eaten raw, even when a cooked one exists", async () => {
    const { fetch } = fakeFetch([food(1, "Tomatoes, red, ripe, cooked"), food(2, "Tomatoes, red, ripe, raw")]);

    expect((await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "tomato" }))!.description).toBe(
      "Tomatoes, red, ripe, raw",
    );
  });

  it("matches names ending in -ie or -ies in either number", async () => {
    const cookies = fakeFetch([food(1, "Cookies, chocolate chip, commercial")]);
    expect(await createUsdaDatabase({ apiKey: "k", fetch: cookies.fetch }).find({ name: "cookie" })).not.toBeNull();
    const pies = fakeFetch([food(1, "Pies, apple")]);
    expect(await createUsdaDatabase({ apiKey: "k", fetch: pies.fetch }).find({ name: "apple pie" })).not.toBeNull();
    const berries = fakeFetch([food(1, "Blueberries, raw")]);
    expect(await createUsdaDatabase({ apiKey: "k", fetch: berries.fetch }).find({ name: "blueberry" })).not.toBeNull();
  });

  it("does not fall back to a worse match when the best one lacks Macros", async () => {
    const lacking = { ...food(1, "Egg, whole, cooked"), foodNutrients: [{ nutrientNumber: "208", unitName: "KCAL", value: 143 }] };
    const { fetch } = fakeFetch([lacking, food(2, "Egg, whole, cooked, fried, with extra things")]);

    expect(await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "egg" })).toBeNull();
  });

  describe("near matches", () => {
    it("matches a name with descriptive words USDA's entry lacks, and says it is a near match", async () => {
      const { fetch } = fakeFetch([food(1, "Chicken, feet, boiled"), food(173424, "Egg, whole, cooked, hard-boiled")]);

      const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "soft boiled egg" });

      expect(facts).toMatchObject({ description: "Egg, whole, cooked, hard-boiled", nearMatch: true });
    });

    it.each(["half-boiled egg", "kampung egg", "sunny side up egg"])("matches %s", async (name) => {
      const { fetch } = fakeFetch([food(1, "Egg, whole, cooked, hard-boiled")]);

      expect(await createUsdaDatabase({ apiKey: "k", fetch }).find({ name })).toMatchObject({ nearMatch: true });
    });

    it("prefers the entry with the words the name had: boiled over fried", async () => {
      const { fetch } = fakeFetch([food(1, "Egg, whole, cooked, fried"), food(2, "Egg, whole, cooked, hard-boiled"), food(3, "Egg, whole, raw, fresh")]);

      const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "soft boiled egg" });

      expect(facts!.description).toBe("Egg, whole, cooked, hard-boiled");
    });

    it("keeps the other preferences: not processed, cooked for Foods eaten cooked", async () => {
      const { fetch } = fakeFetch([food(1, "Egg, whole, dried"), food(2, "Egg, yolk, raw, fresh"), food(3, "Egg, whole, raw, fresh"), food(4, "Egg, whole, cooked, poached")]);

      const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "kampung egg" });

      expect(facts!.description).toBe("Egg, whole, cooked, poached");
    });

    it("is not a near match when the whole name matched", async () => {
      const { fetch } = fakeFetch([food(1, "Egg, whole, cooked, hard-boiled")]);

      const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "hard boiled egg" });

      expect(facts!.nearMatch).toBeUndefined();
    });

    it("searches again for the name without its descriptive words when the first search lacked it", async () => {
      const { fetch, requests } = fakeFetch([food(1, "Croissants, apple")], { later: [food(2, "Egg, whole, cooked, hard-boiled")] });

      const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "kampung egg" });

      expect(facts!.description).toBe("Egg, whole, cooked, hard-boiled");
      const searches = requests.filter((r) => r.url.pathname.endsWith("/search"));
      expect(searches.map((r) => r.url.searchParams.get("query"))).toEqual(["kampung egg", "egg"]);
    });

    it("makes no second search for a name with nothing to drop", async () => {
      const { fetch, requests } = fakeFetch([food(1, "Croissants, apple")]);

      expect(await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "apple" })).toBeNull();
      expect(requests).toHaveLength(1);
    });

    it("has nothing when even the plain name matches no entry", async () => {
      const { fetch } = fakeFetch([food(1, "Croissants, apple")]);

      expect(await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "soft boiled egg" })).toBeNull();
    });
  });

  describe("common portions", () => {
    const large = { gramWeight: 50, amount: 1, modifier: "large", sequenceNumber: 3 };

    it("reads the matched food's portion from its details, not from the search", async () => {
      const { fetch, requests } = fakeFetch([food(173424, "Egg, whole, cooked, hard-boiled")], {
        portions: [{ gramWeight: 8.5, amount: 1, modifier: "tbsp" }, { gramWeight: 136, amount: 1, modifier: "cup, chopped" }, large],
      });

      const facts = await createUsdaDatabase({ apiKey: "secret", fetch }).find({ name: "egg" });

      expect(facts!.portion).toEqual({ grams: 50, label: "large" });
      const details = requests.find((r) => r.url.pathname === "/fdc/v1/food/173424")!;
      expect(details.headers.get("X-Api-Key")).toBe("secret");
      expect(details.url.toString()).not.toContain("secret");
    });

    it("gives the weight of one when the portion is of several", async () => {
      const { fetch } = fakeFetch([food(1, "Bread, white")], { portions: [{ gramWeight: 60, amount: 2, modifier: "slices" }] });

      expect((await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "bread" }))!.portion).toEqual({ grams: 30, label: "slices" });
    });

    it("prefers a medium one, then a large, over the other portions", async () => {
      const { fetch } = fakeFetch([food(1, "Apples, raw, with skin")], {
        portions: [
          { gramWeight: 109, amount: 1, modifier: "cup slices", sequenceNumber: 1 },
          { gramWeight: 223, amount: 1, modifier: "large (3-1/4\" dia)", sequenceNumber: 3 },
          { gramWeight: 182, amount: 1, modifier: "medium (3\" dia)", sequenceNumber: 4 },
        ],
      });

      expect((await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "apple" }))!.portion).toEqual({ grams: 182, label: 'medium (3" dia)' });
    });

    it("has no portion when the food lists only cups, spoons or weights", async () => {
      const { fetch } = fakeFetch([food(1, "Rice, white")], {
        portions: [{ gramWeight: 158, amount: 1, modifier: "cup" }, { gramWeight: 28, amount: 1, modifier: "oz" }, { gramWeight: 0, amount: 1, modifier: "large" }],
      });

      expect((await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "rice" }))!.portion).toBeUndefined();
    });

    it("still gives the facts when reading the portions fails", async () => {
      const { fetch } = fakeFetch([food(1, "Apples, raw")], { portions: new Error("network") });

      const facts = await createUsdaDatabase({ apiKey: "k", fetch }).find({ name: "apple" });

      expect(facts).toMatchObject({ description: "Apples, raw" });
      expect(facts!.portion).toBeUndefined();
    });

    it("asks for the portions of the food it matched only, and of none when nothing matched", async () => {
      const matched = fakeFetch([food(1, "Croissants, apple"), food(2, "Apples, raw")]);
      await createUsdaDatabase({ apiKey: "k", fetch: matched.fetch }).find({ name: "apple" });
      expect(matched.requests.map((r) => r.url.pathname)).toEqual(["/fdc/v1/foods/search", "/fdc/v1/food/2"]);

      const none = fakeFetch([food(1, "Croissants, apple")]);
      await createUsdaDatabase({ apiKey: "k", fetch: none.fetch }).find({ name: "apple" });
      expect(none.requests).toHaveLength(1);
    });
  });
});
