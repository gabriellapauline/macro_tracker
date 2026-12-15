import { describe, expect, it } from "vitest";
import { MealEstimate, SPLIT_MEAL_SYSTEM } from "../src/model/split-meal.ts";

describe("the Meal split's grams", () => {
  it("asks for grams of generic Foods, as before", () => {
    expect(SPLIT_MEAL_SYSTEM).toContain("For a generic single-ingredient Food (an apple, two eggs, a chicken breast), also give the total weight in grams");
  });

  it("also asks for grams when the User states a branded item's weight, but not when they count items", () => {
    expect(SPLIT_MEAL_SYSTEM).toContain('give grams only when the message states its weight ("50 g of Brand granola")');
    expect(SPLIT_MEAL_SYSTEM).toContain('not when it counts items ("2 bars")');
    const description = MealEstimate.shape.foodEntries.element.shape.grams.description;
    expect(description).toContain("50 g of Brand granola");
  });

  it("accepts grams on a branded Food Entry", () => {
    const parsed = MealEstimate.parse({
      intent: "meal",
      foodEntries: [
        { name: "Brand Granola", quantity: "50 g", protein: 5, carbohydrate: 30, fat: 8, calories: 220, kind: "branded", servings: 1, grams: 50, typicalServingGrams: null, assumption: null },
      ],
    });
    expect(parsed.foodEntries[0]!.grams).toBe(50);
  });

  it("asks for the weight of one typical serving of a generic Food, and the number eaten", () => {
    expect(SPLIT_MEAL_SYSTEM).toContain("typicalServingGrams");
    expect(MealEstimate.shape.foodEntries.element.shape.typicalServingGrams.description).toContain("ONE typical serving");
  });

  describe("build-your-own chain bowls", () => {
    it("keeps the chain's name first on every component, as a restaurant Food", () => {
      expect(SPLIT_MEAL_SYSTEM).toContain("build-your-own");
      expect(SPLIT_MEAL_SYSTEM).toContain('"The Daily Cut Brown Rice"');
      expect(SPLIT_MEAL_SYSTEM).toContain('"The Daily Cut Onsen Egg"');
      expect(SPLIT_MEAL_SYSTEM).toContain('kind "restaurant"');
    });

    it("counts one serving per scoop or portion named", () => {
      expect(SPLIT_MEAL_SYSTEM).toContain('"double chicken" is 2, "2 onsen eggs" is 2, otherwise 1');
    });

    it("splits add-ons off a named chain item, but keeps a single named item whole", () => {
      expect(SPLIT_MEAL_SYSTEM).toContain('"Guzman y Gomez Guacamole"');
      expect(SPLIT_MEAL_SYSTEM).toContain("a single named menu item stays one entry");
      expect(SPLIT_MEAL_SYSTEM).toContain("never invent picks");
      expect(SPLIT_MEAL_SYSTEM).toContain("signature item whose parts the person does not list");
    });

    it("spells chains canonically and keeps generic dishes generic", () => {
      expect(SPLIT_MEAL_SYSTEM).toContain('"The Daily Cut", "Guzman y Gomez" (for GYG), "Ya Kun" (for yakun), "Salad Stop" (for saladstop)');
      expect(SPLIT_MEAL_SYSTEM).toContain("any other chain by its official full name");
      expect(SPLIT_MEAL_SYSTEM).toContain("not a chain");
    });
  });
});
