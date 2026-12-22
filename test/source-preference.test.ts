import { describe, expect, it } from "vitest";
import { preferredSource, type SourceKind } from "../src/core/source-preference.ts";

const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 11, day, hour));
const from = (kind: SourceKind, date: Date) => ({ kind, date });

describe("preferring one source of Nutrition Facts", () => {
  it("has nothing to prefer without candidates", () => {
    expect(preferredSource([])).toBeUndefined();
  });

  it("orders sources of the same age: Nutrition Correction, label photo, brand, HPB, USDA", () => {
    const order: SourceKind[] = ["correction", "label_photo", "brand", "hpb", "usda"];
    for (let i = 0; i < order.length - 1; i++) {
      const rest = order.slice(i);
      expect(preferredSource([...rest].reverse().map((kind) => from(kind, at(4))))!.kind).toBe(order[i]);
    }
  });

  it("does not depend on the order candidates are given in", () => {
    const hpb = from("hpb", at(4));
    const usda = from("usda", at(4));
    expect(preferredSource([usda, hpb])).toBe(hpb);
    expect(preferredSource([hpb, usda])).toBe(hpb);
  });

  it("lets the newest win over a more trusted but older source", () => {
    const oldCorrection = from("correction", at(1));
    const newUsda = from("usda", at(4));
    expect(preferredSource([oldCorrection, newUsda])).toBe(newUsda);
  });

  it("lets a newer Official Source replace a Nutrition Correction", () => {
    const correction = from("correction", at(1));
    const label = from("label_photo", at(2));
    expect(preferredSource([correction, label])).toBe(label);
  });

  it("treats facts from the same calendar day as the same age", () => {
    const morningCorrection = from("correction", at(4, 1));
    const eveningUsda = from("usda", at(4, 23));
    expect(preferredSource([eveningUsda, morningCorrection])).toBe(morningCorrection);
  });

  it("prefers the later of two equally trusted sources from the same day", () => {
    const early = from("brand", at(4, 8));
    const late = from("brand", at(4, 20));
    expect(preferredSource([early, late])).toBe(late);
  });
});

describe("unofficial sources rank last", () => {
  it("ranks unofficial below every other kind of the same age", () => {
    const order: SourceKind[] = ["correction", "label_photo", "brand", "hpb", "usda", "unofficial"];
    for (let i = 0; i < order.length - 1; i++) {
      const rest = order.slice(i);
      expect(preferredSource([...rest].reverse().map((kind) => from(kind, at(4))))!.kind).toBe(order[i]);
    }
  });

  it("never lets a newer unofficial source beat an older Official Source or correction", () => {
    for (const kind of ["correction", "label_photo", "brand", "hpb", "usda"] as const) {
      const older = from(kind, at(1));
      expect(preferredSource([from("unofficial", at(9)), older])).toBe(older);
    }
  });

  it("still prefers the newest among unofficial sources", () => {
    const newer = from("unofficial", at(9));
    expect(preferredSource([from("unofficial", at(1)), newer])).toBe(newer);
  });
});
