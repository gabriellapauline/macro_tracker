import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDailyCut } from "../src/known-sources/daily-cut.ts";

const html = readFileSync(new URL("./fixtures/known-sources/daily-cut.html", import.meta.url), "utf8");

describe("Daily Cut macro calculator parser", () => {
  const rows = parseDailyCut(html);

  it("reads all 39 ingredients, one portion each", () => {
    expect(rows).toHaveLength(39);
    expect(new Set(rows.map((r) => r.foodName)).size).toBe(39);
    for (const row of rows) {
      expect(row.brand).toBe("The Daily Cut");
      expect(row.basis).toBe("serving");
      expect(row.serving).toBe("1 portion");
    }
  });

  it("names items in title case behind the brand and keeps the page's numbers", () => {
    expect(rows.find((r) => r.foodName === "The Daily Cut Roast Chicken Breast")).toMatchObject({
      product: "Roast Chicken Breast",
      calories: 235.4,
      protein: 39.4,
      carbohydrate: 2.8,
      fat: 7.4,
    });
    expect(rows.find((r) => r.foodName === "The Daily Cut Brown Rice")).toMatchObject({ calories: 190.7, protein: 3.7, carbohydrate: 35.2, fat: 3.9 });
  });

  it("decodes entities and capitalises hyphenated words", () => {
    const names = rows.map((r) => r.product);
    expect(names).toContain("Rosemary-Garlic Chicken Leg");
    expect(names).toContain("Whipped Feta W/ Honey & Sage");
    expect(names).toContain("Pickled Jalapeños");
  });

  it("refuses a page that no longer has the calculator", () => {
    expect(() => parseDailyCut("<html><body>Not found</body></html>")).toThrow(/no ingredients/i);
  });

  it("does not give an ingredient the next one's name when its own name is missing", () => {
    const input = (cal: number) => `<input class="qty" data-cal="${cal}" data-protein="1" data-carbs="2" data-fat="3">`;
    const page = `<div>${input(10)}</div><div>${input(20)}<div class="n">PESTO</div></div>`;
    expect(() => parseDailyCut(page)).toThrow(/unreadable/i);
  });

  it("refuses an empty number rather than reading it as zero", () => {
    const page = `<input data-cal="" data-protein="1" data-carbs="2" data-fat="3"><div>PESTO</div>`;
    expect(() => parseDailyCut(page)).toThrow(/unreadable/i);
  });

  it("decodes an escaped ampersand once", () => {
    const page = `<input data-cal="10" data-protein="1" data-carbs="2" data-fat="3"><div>A &amp;amp;lt; B</div>`;
    expect(parseDailyCut(page)[0]!.product).toBe("A &amp;lt; B");
  });
});
