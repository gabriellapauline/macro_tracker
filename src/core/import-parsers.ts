import { formatCsv, parseCsv } from "./csv.ts";
import { caloriesFromMacros, MAX_CALORIES, MAX_MACRO_GRAMS, type Nutrition } from "./nutrition.ts";
import { sanitizeName, stripFormula } from "./sanitize.ts";

/**
 * Parsers for the CSV exports the bot can import. Formats are recognised by
 * their header row, so the User never says which app a file came from.
 *
 * The generic layout is ours. The MyFitnessPal, Cronometer and MacroFactor layouts are written from
 * the vendors' documented fields and third-party descriptions, not from a real export, so column
 * lookup is tolerant: case and spacing are ignored and several names are accepted.
 */

export type ImportFormat = "generic" | "myfitnesspal" | "cronometer" | "macrofactor";

/** The name given to the one Food Entry that stands for a whole Day's totals. */
export const DAILY_TOTAL_NAME = "Imported daily total";
const DAILY_TOTAL_QUANTITY = "1 day";

export type ImportedFoodEntry = Nutrition & { day: string; name: string; quantity: string };

export type ParsedImport = {
  format: ImportFormat;
  /** Per-food rows and daily-total rows alike, in file order (daily totals last). */
  foodEntries: ImportedFoodEntry[];
  /** The Target each Day had, for the Days whose rows say, earliest first. */
  dayTargets: { day: string; target: Nutrition }[];
  /** Rows that had data but could not be read (bad date or number). */
  skippedRows: number;
};

/** The header of the generic CSV, which `/export` writes and the importer reads back. */
export const GENERIC_HEADER = ["date", "food", "quantity", "protein", "carbs", "fat", "calories"] as const;
const GENERIC_TARGET_HEADER = ["target_protein", "target_carbs", "target_fat", "target_calories"] as const;

const key = (header: string) => header.trim().toLowerCase().replace(/\s+/g, " ");

type Columns = Map<string, number>;

function columns(header: string[]): Columns {
  const map: Columns = new Map();
  header.forEach((h, i) => {
    if (!map.has(key(h))) map.set(key(h), i);
  });
  return map;
}

/** Index of the first of `names` present in the header, or -1. */
function find(cols: Columns, names: string[]): number {
  for (const name of names) {
    const index = cols.get(name);
    if (index !== undefined) return index;
  }
  return -1;
}

/** A Day from "2026-12-03", optionally followed by a time. */
function readDay(text: string | undefined): string | null {
  const match = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(text ?? "");
  if (!match) return null;
  const day = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

/** undefined: blank cell; NaN: unreadable, negative or beyond `max` (the plausibility caps: larger cells are typos, unit mix-ups or hostile). */
function readNumber(text: string | undefined, max: number): number | undefined {
  const t = (text ?? "").trim();
  if (t === "") return undefined;
  // A comma is a thousands separator only in "1,234"; "12,5" is a decimal comma we don't read.
  if (t.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return Number.NaN;
  const plain = t.replace(/,/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(plain)) return Number.NaN;
  const value = Number(plain);
  return value <= max ? value : Number.NaN;
}

type Layout = {
  day: number;
  /** -1 when the layout has no per-food names: each row is then part of a Day's total. */
  name: number;
  quantity: number;
  unit: number;
  protein: number;
  carbohydrate: number;
  fat: number;
  calories: number;
  target: { protein: number; carbohydrate: number; fat: number; calories: number } | null;
};

/** Reads the data rows of a layout. Rows without a food name fold into one total per Day. */
function readRows(rows: string[][], layout: Layout): Omit<ParsedImport, "format"> {
  const foodEntries: ImportedFoodEntry[] = [];
  const targets = new Map<string, Nutrition>();
  const totals = new Map<string, Nutrition>();
  let skippedRows = 0;
  const cell = (row: string[], index: number) => (index < 0 ? undefined : row[index]);

  for (const row of rows) {
    let rowSkipped = false;
    const day = readDay(cell(row, layout.day));
    if (day === null) {
      if (row.some((x) => x.trim() !== "")) skippedRows++;
      continue;
    }
    const readFacts = (i: { protein: number; carbohydrate: number; fat: number; calories: number }) =>
      [
        readNumber(cell(row, i.protein), MAX_MACRO_GRAMS),
        readNumber(cell(row, i.carbohydrate), MAX_MACRO_GRAMS),
        readNumber(cell(row, i.fat), MAX_MACRO_GRAMS),
        readNumber(cell(row, i.calories), MAX_CALORIES),
      ] as const;
    const [p, c, f, kcal] = readFacts(layout);
    if (layout.target) {
      const t = layout.target;
      const [tp, tc, tf, tk] = readFacts(t);
      const bad = [tp, tc, tf, tk].some((v) => v !== undefined && Number.isNaN(v));
      const partial = [tp, tc, tf].some((v) => v !== undefined) && [tp, tc, tf].some((v) => v === undefined);
      if (bad || partial) {
        rowSkipped = true;
      } else if (tp !== undefined && tc !== undefined && tf !== undefined) {
        const macros = { protein: tp, carbohydrate: tc, fat: tf };
        const target = { ...macros, calories: tk ?? caloriesFromMacros(macros) };
        if (tp + tc + tf > 0) targets.set(day, target);
      }
    }
    // A Day without food logged (MacroFactor lists every Day) still carries its Target, handled above.
    if (![p, c, f, kcal].some((v) => v !== undefined)) {
      if (rowSkipped) skippedRows++;
      continue;
    }
    if ([p, c, f, kcal].some((v) => v !== undefined && Number.isNaN(v))) {
      skippedRows++; // once per row, whether or not its Target was unreadable too
      continue;
    }
    if (rowSkipped) skippedRows++;
    const macros = { protein: p ?? 0, carbohydrate: c ?? 0, fat: f ?? 0 };
    const nutrition = { ...macros, calories: kcal ?? caloriesFromMacros(macros) };
    // Text from a file is untrusted: a spreadsheet must not read it as a formula, and it is one short line.
    const name = sanitizeName(stripFormula(cell(row, layout.name) ?? ""));

    if (layout.name < 0 || name.toLowerCase() === DAILY_TOTAL_NAME.toLowerCase()) {
      const sum = totals.get(day) ?? { protein: 0, carbohydrate: 0, fat: 0, calories: 0 };
      totals.set(day, {
        protein: sum.protein + nutrition.protein,
        carbohydrate: sum.carbohydrate + nutrition.carbohydrate,
        fat: sum.fat + nutrition.fat,
        calories: sum.calories + nutrition.calories,
      });
      continue;
    }
    const amount = sanitizeName(cell(row, layout.quantity) ?? "");
    const unit = sanitizeName(cell(row, layout.unit) ?? "");
    const joined = stripFormula(unit && /^[\d.,]+$/.test(amount) ? `${amount} ${unit}` : amount);
    const quantity = joined === "" ? "1 serving" : sanitizeName(joined);
    foodEntries.push({ day, name: name || "Unnamed food", quantity, ...nutrition });
  }
  for (const [day, total] of totals) {
    // A Day with every cell zero logged nothing: it is not an "imported daily total".
    if (total.protein + total.carbohydrate + total.fat + total.calories === 0) continue;
    foodEntries.push({ day, name: DAILY_TOTAL_NAME, quantity: DAILY_TOTAL_QUANTITY, ...total });
  }
  return {
    foodEntries,
    dayTargets: [...targets].map(([day, target]) => ({ day, target })).sort((a, b) => a.day.localeCompare(b.day)),
    skippedRows,
  };
}

const NAME = ["food name", "name", "food", "item"];
const QUANTITY = ["quantity", "amount", "serving size", "servings", "serving"];

function genericLayout(cols: Columns): Layout | null {
  if (!GENERIC_HEADER.every((h) => cols.has(h))) return null;
  const t = GENERIC_TARGET_HEADER.map((h) => cols.get(h) ?? -1);
  return {
    day: cols.get("date")!,
    name: cols.get("food")!,
    quantity: cols.get("quantity")!,
    unit: -1,
    protein: cols.get("protein")!,
    carbohydrate: cols.get("carbs")!,
    fat: cols.get("fat")!,
    calories: cols.get("calories")!,
    target: t.every((i) => i >= 0) ? { protein: t[0]!, carbohydrate: t[1]!, fat: t[2]!, calories: t[3]! } : null,
  };
}

/** Cronometer's servings.csv (one row per food) and dailysummary.csv (one row per Day). */
function cronometerLayout(cols: Columns): Layout | null {
  const kcal = find(cols, ["energy (kcal)", "energy"]);
  const day = find(cols, ["day", "date"]);
  const carbs = find(cols, ["carbs (g)", "net carbs (g)"]);
  const [fat, protein] = [find(cols, ["fat (g)"]), find(cols, ["protein (g)"])];
  if (kcal < 0 || day < 0 || carbs < 0 || fat < 0 || protein < 0 || cols.has("meal")) return null;
  return {
    day,
    name: find(cols, ["food name"]),
    quantity: find(cols, ["amount"]),
    unit: find(cols, ["unit"]),
    protein,
    carbohydrate: carbs,
    fat,
    calories: kcal,
    target: null,
  };
}

/** MacroFactor's progress sheet: one row per Day with calories, macros and the Day's targets. */
function macroFactorLayout(cols: Columns): Layout | null {
  const kcal = find(cols, ["calories (kcal)", "calories"]);
  const day = find(cols, ["date"]);
  const [protein, fat, carbs] = [
    find(cols, ["protein (g)", "protein"]),
    find(cols, ["fat (g)", "fat"]),
    find(cols, ["carbs (g)", "carbohydrates (g)", "carbs"]),
  ];
  const isMacroFactor =
    cols.has("expenditure") ||
    cols.has("trend weight (kg)") ||
    cols.has("trend weight (lbs)") ||
    [...cols.keys()].some((k) => k.startsWith("target "));
  if (!isMacroFactor || kcal < 0 || day < 0 || protein < 0 || fat < 0 || carbs < 0) return null;
  const t = [
    find(cols, ["target protein (g)", "target protein"]),
    find(cols, ["target carbs (g)", "target carbohydrates (g)", "target carbs"]),
    find(cols, ["target fat (g)", "target fat"]),
    find(cols, ["target calories (kcal)", "target calories"]),
  ] as [number, number, number, number];
  return {
    day,
    name: find(cols, NAME),
    quantity: find(cols, QUANTITY),
    unit: -1,
    protein,
    carbohydrate: carbs,
    fat,
    calories: kcal,
    target: t[0] >= 0 && t[1] >= 0 && t[2] >= 0 ? { protein: t[0], carbohydrate: t[1], fat: t[2], calories: t[3] } : null,
  };
}

/**
 * MyFitnessPal's Nutrition Summary: one row per Meal (breakfast, lunch...) per Day, or per food when
 * a name column is present. Meal rows have no food name, so they sum into one total per Day.
 */
function myFitnessPalLayout(cols: Columns): Layout | null {
  const day = find(cols, ["date"]);
  const [protein, fat, carbs, kcal] = [
    find(cols, ["protein (g)", "protein"]),
    find(cols, ["fat (g)", "fat"]),
    find(cols, ["carbohydrates (g)", "carbs (g)", "carbs"]),
    find(cols, ["calories", "energy (kcal)"]),
  ];
  if (!cols.has("meal") || day < 0 || protein < 0 || fat < 0 || carbs < 0 || kcal < 0) return null;
  return {
    day,
    name: find(cols, NAME),
    quantity: find(cols, QUANTITY),
    unit: -1,
    protein,
    carbohydrate: carbs,
    fat,
    calories: kcal,
    target: null,
  };
}

/** Reads a CSV export; null when its header is none of the four known layouts. */
export function parseImport(text: string): ParsedImport | null {
  const [header, ...rows] = parseCsv(text);
  if (!header) return null;
  const cols = columns(header);
  const candidates: [ImportFormat, Layout | null][] = [
    ["generic", genericLayout(cols)],
    ["cronometer", cronometerLayout(cols)],
    ["macrofactor", macroFactorLayout(cols)],
    ["myfitnesspal", myFitnessPalLayout(cols)],
  ];
  for (const [format, layout] of candidates) {
    if (layout) return { format, ...readRows(rows, layout) };
  }
  return null;
}

/**
 * Writes Food Entries (and optionally each Day's Target) as the generic CSV. Reading it back with
 * `parseImport` gives the same Food Entries: this is the format `/export` writes.
 */
export function formatGenericCsv(
  foodEntries: ImportedFoodEntry[],
  dayTargets: Map<string, Nutrition> = new Map(),
): string {
  const withTargets = dayTargets.size > 0;
  const header: string[] = [...GENERIC_HEADER, ...(withTargets ? GENERIC_TARGET_HEADER : [])];
  const rows = foodEntries.map((e) => {
    const t = dayTargets.get(e.day);
    return [
      e.day,
      e.name,
      e.quantity,
      String(e.protein),
      String(e.carbohydrate),
      String(e.fat),
      String(e.calories),
      ...(withTargets ? (t ? [t.protein, t.carbohydrate, t.fat, t.calories].map(String) : ["", "", "", ""]) : []),
    ];
  });
  return formatCsv([header, ...rows]);
}
