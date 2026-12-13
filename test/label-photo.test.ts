import { describe, expect, it, onTestFinished } from "vitest";
import { findOfficialSource, saveOfficialSource } from "../src/core/knowledge-store.ts";
import { migrate } from "../src/db/migrate.ts";
import type { LabelReading } from "../src/core/model-port.ts";
import { buttonTap, createRecordingTestBot, createTestBot, fakeOfficialFacts, privatePhoto, privateText, scriptedModel, testDatabase } from "./harness.ts";

const photo = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: "image/jpeg" } as const;
const now = new Date("2026-12-04T05:00:00Z");

const questBar: LabelReading = {
  brand: "Quest",
  product: "Chocolate Chip Cookie Dough Protein Bar",
  serving: "1 bar (60 g)",
  basis: "serving",
  servingSize: 60,
  servingUnit: "g",
  protein: 21,
  carbohydrate: 22,
  fat: 8,
  calories: 200,
};
const unnamed: LabelReading = { ...questBar, brand: null, product: null };

/** The model's estimate of one bar, deliberately different from the label. */
const barEstimate = (name: string) => ({
  name,
  quantity: "1 bar",
  protein: 10,
  carbohydrate: 10,
  fat: 10,
  calories: 100,
  kind: "branded" as const,
  servings: 1,
});

/** What the model estimates for the Foods the labels below are named after: close enough that a label is credible. */
const labelEstimates = {
  ...Object.fromEntries(
    ["Quest Chocolate Chip Cookie Dough Protein Bar", "Quest Protein Bar", "Quest protein bar"].map((name) => [name, [barEstimate(name)]]),
  ),
  "Oat Crunch Bar": [{ ...barEstimate("Oat Crunch Bar"), calories: 300, grams: 100 }],
  "Pure Juice": [{ ...barEstimate("Pure Juice"), calories: 800 }],
};

describe("label photos", () => {
  it("stores a readable label with a known name as a shared Official Source and cites the photo and its date", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": questBar });
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies).toEqual([
      {
        text: [
          "Logged:",
          "• Quest Chocolate Chip Cookie Dough Protein Bar (1 bar (60 g)): 21p 22c 8f · 200 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)",
          "",
          "Day total: 21p 22c 8f · 200 kcal",
        ].join("\n"),
        buttons: [[{ text: "Edit Quest Chocolate Chip Cookie Dough Protein Bar", data: "edit:1" }, { text: "🚩 wrong", data: "rs:1" }]],
      },
    ]);
    expect(model.labelReads).toEqual([{ text: "", image: photo }]);
  });

  it("reuses the stored label for any User, without a search, still citing the photo's date", async () => {
    const search = fakeOfficialFacts({});
    const model = scriptedModel(
      { ...labelEstimates, "a quest bar": [barEstimate("Quest Chocolate Chip Cookie Dough Protein Bar")] },
      {},
      search,
      { "": questBar },
    );
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    const later = new Date("2026-12-06T05:00:00Z");
    const replies = await bot.handle(privateText(222, "a quest bar"), later);

    expect(search.searches).toEqual([]);
    expect(replies[0]!.text).toContain(
      "• Quest Chocolate Chip Cookie Dough Protein Bar (1 bar): 21p 22c 8f · 200 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)",
    );
  });

  it("uses the caption as a hint and the User's time zone for the date", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "my bar": questBar });
    const bot = await createTestBot({}, model);
    await bot.handle(privateText(111, "/timezone Los Angeles"), now);

    const replies = await bot.handle(privatePhoto(111, photo, "my bar"), now);

    expect(model.labelReads).toEqual([{ text: "my bar", image: photo }]);
    expect(replies[0]!.text).toContain("(🏷️ label photo, Thu 3 Dec · 1 serving = 60 g)");
  });

  it("asks for the name when the label doesn't show it, then stores the label under that name", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);

    const asked = await bot.handle(privatePhoto(111, photo), now);

    expect(asked).toEqual([
      {
        text: [
          "🏷️ I read the label, but not the product's name.",
          '• Reply with the name, e.g. "Quest protein bar"',
          "• Or tap below to use the label for this food only",
        ].join("\n"),
        buttons: [[{ text: "🙈 Don't name it", data: "label:skip" }]],
      },
    ]);

    const replies = await bot.handle(privateText(111, "Quest protein bar"), now);

    expect(replies[0]!.text).toBe(
      [
        "Logged:",
        "• Quest protein bar (1 bar (60 g)): 21p 22c 8f · 200 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)",
        "",
        "Day total: 21p 22c 8f · 200 kcal",
      ].join("\n"),
    );
    expect(replies[0]!.buttons).toEqual([[{ text: "Edit Quest protein bar", data: "edit:1" }, { text: "🚩 wrong", data: "rs:1" }]]);
    // The name was the answer, not a Meal to log; the only model call checked the label against the Food's Estimate.
    expect(model.calls).toEqual([{ text: "Quest protein bar" }]);
  });

  it("stores the label under the name the User gave, for other Users' Food Entries", async () => {
    const search = fakeOfficialFacts({});
    const model = scriptedModel({ ...labelEstimates, "quest protein bar": [barEstimate("Quest Protein Bar")] }, {}, search, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);
    await bot.handle(privateText(111, "Quest Protein Bar"), now);

    const replies = await bot.handle(privateText(222, "quest protein bar"), now);

    expect(search.searches).toEqual([]);
    expect(replies[0]!.text).toContain("21p 22c 8f · 200 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)");
  });

  it("applies a label the User won't name to that Food Entry only, and doesn't store it", async () => {
    const search = fakeOfficialFacts({ "Mystery Bar": null });
    const model = scriptedModel({ ...labelEstimates, "mystery bar": [barEstimate("Mystery Bar")] }, {}, search, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    const replies = await bot.handle(buttonTap(111, "label:skip"), now);

    expect(replies[0]!.text).toBe(
      [
        "Logged:",
        "• Packaged food (1 bar (60 g)): 21p 22c 8f · 200 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)",
        "",
        "Day total: 21p 22c 8f · 200 kcal",
      ].join("\n"),
    );
    expect(replies[0]!.buttons).toEqual([[{ text: "Edit Packaged food", data: "edit:1" }]]);
    // Not shared: another User's bar is still looked up and left an Estimate.
    const other = await bot.handle(privateText(222, "mystery bar"), now);
    expect(search.searches).toEqual(["Mystery Bar"]);
    expect(other[0]!.text).toContain("(estimate)");
  });

  it("also takes a typed refusal to name the product", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    const replies = await bot.handle(privateText(111, "no"), now);

    expect(replies[0]!.text).toContain("• Packaged food (1 bar (60 g)): 21p 22c 8f · 200 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)");
  });

  it("logs the label once even if the skip button is tapped twice", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    await bot.handle(buttonTap(111, "label:skip"), now);
    const again = await bot.handle(buttonTap(111, "label:skip"), now);

    expect(again).toEqual([{ text: "🏷️ There's no label waiting for a name, so nothing changed." }]);
  });

  it("drops a label waiting for a name when the User sends a command or the wait has expired", async () => {
    const eggs = [{ name: "Egg", quantity: "2", protein: 12, carbohydrate: 1, fat: 10, calories: 140 }];
    const model = scriptedModel({ ...labelEstimates, "2 eggs": eggs }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);
    await bot.handle(privateText(111, "/timezone Singapore"), now);
    const afterCommand = await bot.handle(privateText(111, "2 eggs"), now);
    expect(afterCommand[0]!.text).toContain("Egg");
    expect(afterCommand[0]!.text).not.toContain("label photo");

    await bot.handle(privatePhoto(111, photo), now);
    const expired = await bot.handle(privateText(111, "2 eggs"), new Date(now.getTime() + 2 * 60 * 60 * 1000));
    expect(expired[0]!.text).toContain("Egg");
    expect(expired[0]!.text).not.toContain("label photo");
  });

  it("treats a message starting with a quantity as a new Meal, not as the product's name", async () => {
    const eggs = [{ name: "Egg", quantity: "2", protein: 12, carbohydrate: 1, fat: 10, calories: 140 }];
    const model = scriptedModel({ ...labelEstimates, "2 eggs and toast": eggs }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    const replies = await bot.handle(privateText(111, "2 eggs and toast"), now);

    expect(replies[0]!.text).toContain("• Egg (2)");
    expect(replies[0]!.text).not.toContain("label photo");
  });

  it("takes a name that starts with a number, like 5 Hour Energy", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    const replies = await bot.handle(privateText(111, "5 Hour Energy"), now);

    expect(replies[0]!.text).toContain("• 5 Hour Energy (1 bar (60 g))");
    expect(replies[0]!.text).toContain("label photo");
  });

  it("treats a label with nothing on it as a food photo", async () => {
    const blank = { ...questBar, protein: 0, carbohydrate: 0, fat: 0, calories: null };
    const model = scriptedModel({ ...labelEstimates, "": [{ name: "Egg", quantity: "1", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }] }, {}, undefined, { "": blank });
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("• Egg (1)");
  });

  it("logs a zero-calorie label like Coke Zero as a label", async () => {
    const zero = { ...questBar, brand: "Coca-Cola", product: "Zero Sugar", serving: "1 can (330 ml)", protein: 0, carbohydrate: 0, fat: 0, calories: 0 };
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": zero });
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("• Coca-Cola Zero Sugar (1 can (330 ml)): 0p 0c 0f · 0 kcal (🏷️ label photo");
  });

  it("keeps a label waiting for a name when a food photo hits the daily limit", async () => {
    const lunch = [{ name: "Egg", quantity: "1", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }];
    const model = scriptedModel({ lunch }, {}, undefined, { "": unnamed });
    const { bot } = await createRecordingTestBot({}, { model, modelCallsPerDay: 2 });
    await bot.handle(privatePhoto(111, photo), now); // label read: call 1

    const limited = await bot.handle(privatePhoto(111, photo, "lunch"), now); // label read: call 2, split: over the limit
    const named = await bot.handle(privateText(111, "Quest protein bar"), now);

    expect(limited[0]!.text).toContain("AI requests");
    expect(named[0]!.text).toContain("• Quest protein bar");
  });

  it("logs a food photo as before when the photo isn't a label", async () => {
    const model = scriptedModel({ ...labelEstimates, "": [{ name: "Egg", quantity: "1", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }] });
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("• Egg (1): 6p 0c 5f · 70 kcal (estimate)");
  });

  it("still logs a food photo when reading it as a label fails", async () => {
    const model = scriptedModel({ ...labelEstimates, "": [{ name: "Egg", quantity: "1", protein: 6, carbohydrate: 0, fat: 5, calories: 70 }] });
    model.readLabel = async () => {
      throw new Error("malformed output");
    };
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("• Egg (1): 6p 0c 5f · 70 kcal (estimate)");
  });

  it("drops a label waiting for a name when the User sends another photo", async () => {
    const eggs = [{ name: "Egg", quantity: "2", protein: 12, carbohydrate: 1, fat: 10, calories: 140 }];
    const model = scriptedModel({ ...labelEstimates, "2 eggs": eggs }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);
    await bot.handle(privatePhoto(111, photo, "2 eggs"), now); // food, not a label

    const replies = await bot.handle(privateText(111, "2 eggs"), now);

    expect(replies[0]!.text).toContain("• Egg (2)");
    expect(replies[0]!.text).not.toContain("label photo");
  });

  it("ignores the skip button of a question that has expired", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": unnamed });
    const bot = await createTestBot({}, model);
    await bot.handle(privatePhoto(111, photo), now);

    const replies = await bot.handle(buttonTap(111, "label:skip"), new Date(now.getTime() + 2 * 60 * 60 * 1000));

    expect(replies).toEqual([{ text: "🏷️ There's no label waiting for a name, so nothing changed." }]);
  });

  it("refuses a label with impossible numbers", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": { ...questBar, protein: -3 } });
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("didn't log it");
  });

  it("works out Calories as 4/4/9 when the label gives none", async () => {
    const model = scriptedModel({ ...labelEstimates }, {}, undefined, { "": { ...questBar, calories: null } });
    const bot = await createTestBot({}, model);

    const replies = await bot.handle(privatePhoto(111, photo), now);

    expect(replies[0]!.text).toContain("21p 22c 8f · 244 kcal");
  });

  describe("labels given per 100 g", () => {
    /** A label whose only column is per 100 g; its serving size is printed as 40 g, or not at all. */
    const per100: LabelReading = {
      brand: "Oat",
      product: "Crunch Bar",
      serving: "100 g",
      basis: "per_100",
      servingSize: 40,
      servingUnit: "g",
      protein: 10,
      carbohydrate: 50,
      fat: 20,
      calories: 400,
    };
    const noSize: LabelReading = { ...per100, servingSize: null };

    it("logs a per 100 g label with a serving size as one serving, and shows the serving", async () => {
      const bot = await createTestBot({}, scriptedModel({ ...labelEstimates }, {}, undefined, { "": per100 }));

      const replies = await bot.handle(privatePhoto(111, photo), now);

      expect(replies[0]!.text).toContain("• Oat Crunch Bar (1 serving (40 g)): 4p 20c 8f · 160 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 40 g)");
    });

    it("scales '2 bars' for another User by servings of the label's serving size, never by 100 g", async () => {
      const search = fakeOfficialFacts({});
      const model = scriptedModel({ ...labelEstimates, "2 oat crunch bars": [{ ...barEstimate("Oat Crunch Bar"), quantity: "2 bars", servings: 2 }] }, {}, search, { "": per100 });
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const replies = await bot.handle(privateText(222, "2 oat crunch bars"), now);

      expect(replies[0]!.text).toContain("• Oat Crunch Bar (2 bars): 8p 40c 16f · 320 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 40 g)");
    });

    it("scales an explicit weight by the serving size", async () => {
      const model = scriptedModel({ ...labelEstimates, "60g oat crunch bar": [{ ...barEstimate("Oat Crunch Bar"), quantity: "60 g", grams: 60 }] }, {}, fakeOfficialFacts({}), { "": per100 });
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const replies = await bot.handle(privateText(222, "60g oat crunch bar"), now);

      expect(replies[0]!.text).toContain("• Oat Crunch Bar (60 g): 6p 30c 12f · 240 kcal");
    });

    it("keeps '2 bars' an Estimate that says why when the per 100 g label has no serving size", async () => {
      const model = scriptedModel({ ...labelEstimates, "2 oat crunch bars": [{ ...barEstimate("Oat Crunch Bar"), quantity: "2 bars", servings: 2 }] }, {}, fakeOfficialFacts({}), { "": noSize });
      const bot = await createTestBot({}, model);
      const own = await bot.handle(privatePhoto(111, photo), now);
      expect(own[0]!.text).toContain("• Oat Crunch Bar (100 g): 10p 50c 20f · 400 kcal (🏷️ label photo, Fri 4 Dec, 🏷️ no serving size on the label, so I logged 100 g. Tap Edit to change the amount)");

      const replies = await bot.handle(privateText(222, "2 oat crunch bars"), now);

      expect(replies[0]!.text).toContain("• Oat Crunch Bar (2 bars): 10p 10c 10f · 100 kcal (estimate, 🏷️ label has no serving size, so I couldn't scale it)");
    });

    it("doesn't divide a weight in grams by a serving size in ml, and counts servings instead", async () => {
      const juice: LabelReading = { ...per100, brand: "Pure", product: "Juice", serving: "100 ml", servingSize: 250, servingUnit: "ml" };
      const model = scriptedModel(
        { ...labelEstimates, "300g pure juice": [{ ...barEstimate("Pure Juice"), quantity: "1 bottle", grams: 300, servings: 1 }] },
        {},
        fakeOfficialFacts({}),
        { "": juice },
      );
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const replies = await bot.handle(privateText(222, "300g pure juice"), now);

      expect(replies[0]!.text).toContain("• Pure Juice (1 bottle): 25p 125c 50f · 1000 kcal (🏷️ label photo, Fri 4 Dec · 1 serving = 250 ml)");
    });

    it("still searches for the brand's own per-serving facts when a per 100 g label can't scale the count", async () => {
      const search = fakeOfficialFacts({
        "Oat Crunch Bar": { brand: "Oat", product: "Crunch Bar", serving: "1 bar (40 g)", protein: 5, carbohydrate: 20, fat: 8, calories: 170, url: "https://oat.example/crunch" },
      });
      const model = scriptedModel({ ...labelEstimates, "2 oat crunch bars": [{ ...barEstimate("Oat Crunch Bar"), quantity: "2 bars", servings: 2 }] }, {}, search, { "": noSize });
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const replies = await bot.handle(privateText(222, "2 oat crunch bars"), now);

      expect(search.searches).toEqual(["Oat Crunch Bar"]);
      expect(replies[0]!.text).toContain("• Oat Crunch Bar (2 bars): 10p 40c 16f · 340 kcal (source: https://oat.example/crunch)");
    });

    it("treats a question typed while a label waits for a name as a new message, not a name", async () => {
      const model = scriptedModel({ ...labelEstimates, "how much protein is in tofu?": { question: [barEstimate("Tofu")] } }, {}, undefined, { "": unnamed });
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const replies = await bot.handle(privateText(111, "how much protein is in tofu?"), now);

      expect(replies[0]!.text).toContain("📝 Nothing logged");
    });

    it("scales an explicit weight by 100 g when the per 100 g label has no serving size", async () => {
      const model = scriptedModel({ ...labelEstimates, "80g oat crunch bar": [{ ...barEstimate("Oat Crunch Bar"), quantity: "80 g", grams: 80 }] }, {}, fakeOfficialFacts({}), { "": noSize });
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const replies = await bot.handle(privateText(222, "80g oat crunch bar"), now);

      expect(replies[0]!.text).toContain("• Oat Crunch Bar (80 g): 8p 40c 16f · 320 kcal");
    });
  });

  describe("beside the other Official Sources", () => {
    it("ranks a label photo above a brand's published facts of the same day, as ADR-0001 says", async () => {
      const db = testDatabase();
      onTestFinished(() => db.close());
      await migrate(db);
      const base = { foodName: "Quest Bar", product: "Quest Bar", serving: "1 bar", protein: 20, carbohydrate: 20, fat: 8, calories: 200 };
      const day = new Date("2026-12-04T09:00:00Z");
      await saveOfficialSource(db, { ...base, kind: "brand", url: "https://quest.example/bar", retrievedAt: new Date("2026-12-04T10:00:00Z") });
      await saveOfficialSource(db, { ...base, kind: "label_photo", url: null, protein: 21, retrievedAt: day });

      const found = await findOfficialSource(db, "Quest Bar", ["brand", "label_photo"]);

      expect(found?.kind).toBe("label_photo");
    });

    it("reuses an older stored label photo without searching, citing its own date", async () => {
      const search = fakeOfficialFacts({
        "Quest Chocolate Chip Cookie Dough Protein Bar": {
          brand: "Quest",
          product: "Chocolate Chip Cookie Dough Protein Bar",
          serving: "1 bar (60 g)",
          protein: 20,
          carbohydrate: 22,
          fat: 9,
          calories: 210,
          url: "https://quest.example/cookie-dough",
        },
      });
      const model = scriptedModel({ ...labelEstimates, "quest bar": [barEstimate("Quest Chocolate Chip Cookie Dough Protein Bar")] }, {}, search, { "": questBar });
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), new Date("2026-01-04T05:00:00Z"));
      const fresh = await bot.handle(privateText(222, "quest bar"), now);

      expect(search.searches).toEqual([]);
      expect(fresh[0]!.text).toContain("label photo, Sun 4 Jan");
    });

    it("cites a label photo in an answer to a question, and when the answer is logged later", async () => {
      const model = scriptedModel(
        { ...labelEstimates, "protein in a quest bar?": { question: [barEstimate("Quest Chocolate Chip Cookie Dough Protein Bar")] } },
        {},
        fakeOfficialFacts({}),
        { "": questBar },
      );
      const bot = await createTestBot({}, model);
      await bot.handle(privatePhoto(111, photo), now);

      const answer = await bot.handle(privateText(222, "protein in a quest bar?"), now);
      expect(answer[0]!.text).toContain("📎 Source: 🏷️ label photo, Fri 4 Dec · 1 serving = 60 g");

      const logged = await bot.handle(buttonTap(222, answer[0]!.buttons![0]![0]!.data), now);
      expect(logged[0]!.text).toContain("(🏷️ label photo, Fri 4 Dec · 1 serving = 60 g)");
    });

    it("still answers a photo captioned with a question when the photo isn't a label", async () => {
      const bot = await createTestBot({ "how much protein is in this?": { question: [barEstimate("Egg")] } });

      const replies = await bot.handle(privatePhoto(111, photo, "how much protein is in this?"), now);

      expect(replies[0]!.text).toContain("📝 Nothing logged");
    });

    it("uses a button prefix of its own", () => {
      for (const other of ["tp:", "day:", "log:", "edit:"]) expect("label:skip".startsWith(other)).toBe(false);
    });
  });
});

