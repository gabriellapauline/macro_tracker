import { withoutRepeats } from "./repeats.ts";
import type { KnownRow, TextItem } from "./types.ts";

export const YA_KUN_BRAND = "Ya Kun";
/** Ya Kun's nutrition page, which links the PDF the facts are read from. */
export const YA_KUN_URL = "https://app.yakun.com/nutritional-information";
export const YA_KUN_PDF_URL = "https://app.yakun.com/media/Yakun-NIP-this-is-for-product-nutrition-page.pdf";

/** The PDF lays drinks out as cards in three columns; items left of these x positions belong to a column. */
const COLUMN_EDGES = [330, 590];
const ROW_TOLERANCE = 2;
const LABELS = ["Item", "Size", "Hot/Cold", "Energy (kcal)", "Protein (g)", "Fat (g)", "Carbohydrate (g)", "Dine In/Takeaway", "Sugar %", "Grade"] as const;
type Label = (typeof LABELS)[number];
type Card = Partial<Record<Label, string>>;

/** A cup's nominal volume. */
const CUP_ML: Record<string, number> = { "6oz": 177, "8oz": 237, "12oz": 355, "22oz": 651 };

/** The PDF says Coffee and Tea; Ya Kun's customers say kopi and teh. */
const DRINK_NAMES: Record<string, string> = {
  Coffee: "Kopi",
  "Coffee O": "Kopi O",
  "Coffee C": "Kopi C",
  Tea: "Teh",
  "Tea O": "Teh O",
  "Tea C": "Teh C",
};

/**
 * Ya Kun's nutrition PDF: drinks only, one card each per cup size, hot or iced, with Calories and Macros per
 * 100 ml. Hot cups are turned into the facts of a whole cup (per 100 ml times the cup's volume) so "1 kopi"
 * resolves; a canister and an iced cup stay per 100 ml, since an iced cup's volume includes ice. The plain name ("Ya Kun Kopi") is the usual cup: hot 8 oz, or the
 * smallest iced cup for an iced drink. Drinks the PDF states twice with different facts are left out as
 * ambiguous. Throws when the text has no drink cards.
 */
export function parseYaKun(items: TextItem[], warn: (message: string) => void = () => {}): KnownRow[] {
  const cards = cardsOf(items);
  if (cards.length === 0) throw new Error("Ya Kun: no drinks found in the PDF text");
  type Variant = { drink: string; size: string; iced: boolean; per100: { calories: number; protein: number; fat: number; carbohydrate: number } };
  const byKey = new Map<string, Variant[]>();
  for (const card of cards) {
    const item = card.Item;
    const size = card.Size;
    const temperature = card["Hot/Cold"];
    const calories = number(card["Energy (kcal)"]);
    const protein = number(card["Protein (g)"], true);
    const fat = number(card["Fat (g)"], true);
    const carbohydrate = number(card["Carbohydrate (g)"], true);
    if (!item || !size || !temperature || calories === null || protein === null || fat === null || carbohydrate === null) {
      throw new Error(`Ya Kun: unreadable drink card ${JSON.stringify(card)}`);
    }
    if (temperature !== "Hot" && temperature !== "Iced") throw new Error(`Ya Kun: unknown temperature "${temperature}"`);
    if (size !== "Canister" && !(size in CUP_ML)) throw new Error(`Ya Kun: unknown size "${size}"`);
    const variant: Variant = { drink: DRINK_NAMES[item] ?? item, size, iced: temperature === "Iced", per100: { calories, protein, fat, carbohydrate } };
    const key = [variant.drink, variant.size, variant.iced].join("|");
    byKey.set(key, [...(byKey.get(key) ?? []), variant]);
  }
  // Dine in and takeaway cups of a size have the same facts; the same drink and size twice with different facts is ambiguous.
  const left: Variant[] = [];
  const variants = [...byKey.values()].flatMap((same) => {
    if (same.every((v) => JSON.stringify(v.per100) === JSON.stringify(same[0]!.per100))) return [same[0]!];
    left.push(same[0]!);
    warn(`Ya Kun: left out ${same[0]!.iced ? "iced " : ""}${same[0]!.drink} ${same[0]!.size}, which the PDF states ${same.length} times with different facts`);
    return [];
  });

  const rows: KnownRow[] = [];
  const usual = new Map<string, Variant>();
  for (const v of variants) {
    rows.push(rowOf(v, true));
    if (v.size === "Canister") continue;
    const key = `${v.drink}|${v.iced}`;
    const best = usual.get(key);
    if (!best || isUsualer(v.size, best.size, v.iced)) usual.set(key, v);
  }
  for (const v of usual.values()) {
    // If the cup that would be the usual one was left out as ambiguous, no other cup stands in for it under the plain name.
    const moved = left.some((d) => d.drink === v.drink && d.iced === v.iced && d.size !== "Canister" && isUsualer(d.size, v.size, v.iced));
    if (moved) warn(`Ya Kun: no plain "${v.iced ? "Iced " : ""}${v.drink}" row, because its usual cup was left out`);
    else rows.push(rowOf(v, false));
  }
  return withoutRepeats(YA_KUN_BRAND, rows);

  function rowOf(v: Variant, withSize: boolean): KnownRow {
    const name = [v.iced ? "Iced" : "", v.drink, withSize ? sizeWords(v.size) : ""].filter(Boolean).join(" ");
    const base = { brand: YA_KUN_BRAND, foodName: `${YA_KUN_BRAND} ${name}`, product: name, url: YA_KUN_URL };
    // A canister, and an iced cup (whose nominal volume includes ice, so its liquid is unknown), stay per 100 ml.
    if (v.size === "Canister" || v.iced) return { ...base, serving: "100 ml", basis: "per_100", servingSize: null, ...v.per100 };
    const ml = CUP_ML[v.size]!;
    const oz = v.size.replace("oz", "");
    const scale = (per100: number) => Math.round(((per100 * ml) / 100) * 10) / 10;
    return {
      ...base,
      serving: `1 cup (${oz} oz, ${ml} ml)`,
      basis: "serving",
      servingSize: { amount: ml, unit: "ml" },
      calories: scale(v.per100.calories),
      protein: scale(v.per100.protein),
      fat: scale(v.per100.fat),
      carbohydrate: scale(v.per100.carbohydrate),
    };
  }
}

function sizeWords(size: string): string {
  return size === "Canister" ? "Canister" : size.replace("oz", " oz");
}

/** Hot drinks are usually the 8 oz cup, else the smallest; iced ones the smallest. */
function isUsualer(size: string, than: string, iced: boolean): boolean {
  if (!iced && size === "8oz") return true;
  if (!iced && than === "8oz") return false;
  return CUP_ML[size]! < CUP_ML[than]!;
}

function number(text: string | undefined, traceAllowed = false): number | null {
  // "<0.1" g is a trace of a macro: stored as 0. Calories have no such form, so "<1" kcal stays unreadable.
  if (traceAllowed && text !== undefined && /^<\s*0?\.1$/.test(text)) return 0;
  return text !== undefined && /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}

/** The cards in reading order within each column. A card may carry on onto the next page, so each column is followed across pages. */
function cardsOf(items: TextItem[]): Card[] {
  const column = (x: number) => COLUMN_EDGES.filter((edge) => x >= edge).length;
  const cards: Card[] = [];
  for (let c = 0; c <= COLUMN_EDGES.length; c++) {
    const inColumn = items.filter((item) => column(item.x) === c).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
    let current: Card | null = null;
    const finish = () => {
      if (current) cards.push(current);
    };
    for (const item of inColumn) {
      if (item.str === "Item") {
        finish();
        current = {};
      }
      if (!current) continue;
      if (!(LABELS as readonly string[]).includes(item.str)) continue;
      const value = inColumn.find((other) => other.page === item.page && Math.abs(other.y - item.y) <= ROW_TOLERANCE && other.x > item.x && !(LABELS as readonly string[]).includes(other.str));
      if (value) current[item.str as Label] = value.str;
    }
    finish();
  }
  return cards;
}
