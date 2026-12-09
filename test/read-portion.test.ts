import { describe, expect, it } from "vitest";
import { toPortionReading } from "../src/model/read-portion.ts";

const empty = { quantity: null, scale: null, protein: null, carbohydrate: null, fat: null, calories: null };

describe("reading the model's answer to a reply to Edit", () => {
  it("keeps only the nutrition the reply stated", () => {
    expect(toPortionReading({ ...empty, kind: "nutrition", protein: 30 })).toEqual({ kind: "nutrition", facts: { protein: 30 } });
  });

  it("keeps both readings of an ambiguous reply", () => {
    expect(toPortionReading({ ...empty, kind: "ambiguous", quantity: "30 g", scale: 0.5, protein: 30 })).toEqual({
      kind: "ambiguous",
      portion: { quantity: "30 g", scale: 0.5 },
      facts: { protein: 30 },
    });
  });

  it.each([
    ["nutrition without any value", { ...empty, kind: "nutrition" as const }],
    ["ambiguous without a portion", { ...empty, kind: "ambiguous" as const, protein: 30 }],
    ["ambiguous without nutrition", { ...empty, kind: "ambiguous" as const, quantity: "30 g", scale: 0.5 }],
    ["portion without a scale", { ...empty, kind: "portion" as const, quantity: "30 g" }],
  ])("is unclear for %s", (_, output) => {
    expect(toPortionReading(output)).toEqual({ kind: "unclear" });
  });
});
