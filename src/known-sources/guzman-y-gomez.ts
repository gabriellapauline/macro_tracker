import { titleCase } from "./names.ts";
import { withoutRepeats } from "./repeats.ts";
import type { KnownRow, TextItem } from "./types.ts";

export const GYG_BRAND = "Guzman y Gomez";
/** The Australian guide, current at 30 January 2024; the owner accepted it for Singapore. */
export const GYG_URL = "https://www.guzmanygomez.com.au/wp-content/uploads/2024/01/420x297mm_NutritionalAllergenGuide_Jan2024.pdf";

/** How far a value may sit from its column's heading, and from its row's line, in PDF points. */
const COLUMN_TOLERANCE = 12;
const ROW_TOLERANCE = 2;
/** A name line belongs to the row whose numbers are within this distance (wrapped names are centred on their numbers). */
const NAME_TOLERANCE = 9;
/** The first column's items start left of this. */
const NAME_COLUMN_MAX_X = 120;

type Columns = { serve: number; calories: number; protein: number; fat: number; carbohydrate: number };
type Section = { page: number; top: number; bottom: number; title: string; columns: Columns };

/**
 * The tables of Guzman y Gomez's nutritional guide, from the PDF's extracted text. Each table has a heading, a
 * header row (SERVE SIZE (g), ENERGY (Cal), PROTEIN, TOTAL FAT, CARBOHYDRATE ...) and one row per item, per
 * serve. "For spicy add" rows are left out: they only add to another item. Throws when no table is found.
 */
export function parseGuzmanYGomez(items: TextItem[], warn: (message: string) => void = () => {}): KnownRow[] {
  const rows: KnownRow[] = [];
  const pages = [...new Set(items.map((item) => item.page))].sort((a, b) => a - b);
  for (const page of pages) {
    const onPage = items.filter((item) => item.page === page);
    const pageTitle = onPage.find((item) => item.y > 700 && item.x < 60 && /^[A-Z’' ]+$/.test(item.str) && item.str !== "NUTRITIONAL")?.str ?? "";
    for (const section of sectionsOf(onPage)) rows.push(...rowsOf(onPage, section, pageTitle, warn));
  }
  if (rows.length === 0) throw new Error("Guzman y Gomez: no nutrition tables found in the PDF text");
  return withoutRepeats(GYG_BRAND, rows);
}

/** The tables of a page, top to bottom: a "SERVE SIZE" heading marks the start of each. */
function sectionsOf(onPage: TextItem[]): Section[] {
  const headers = onPage.filter((item) => item.str === "SERVE SIZE").sort((a, b) => b.y - a.y);
  return headers.map((header, i) => {
    // Exactly one heading of each name in the band: a repeated word would make the column a guess.
    const near = (str: string) => {
      const found = onPage.filter((item) => item.str === str && item.y <= header.y + ROW_TOLERANCE && item.y >= header.y - 22);
      if (found.length > 1) throw new Error(`Guzman y Gomez: table at page ${header.page} has ${found.length} ${str} headings`);
      return found[0];
    };
    const column = (str: string): number => {
      const found = near(str);
      if (!found) throw new Error(`Guzman y Gomez: table at page ${header.page} has no ${str} column`);
      return found.x;
    };
    // The second heading line ("(g)", "(Cal)") sits under the first.
    const low = onPage.filter((item) => item.str === "(g)" && Math.abs(item.x - header.x) <= COLUMN_TOLERANCE && item.y < header.y && item.y > header.y - 22).map((item) => item.y);
    // Every table is stated in grams; anything else would make the serving sizes wrong.
    if (low.length === 0) throw new Error(`Guzman y Gomez: table at page ${header.page} does not give its serve size in g`);
    const lowest = Math.min(...low);
    const titleLines = onPage
      .filter((item) => item.x < NAME_COLUMN_MAX_X && item.y <= header.y + 4 && item.y >= lowest - 4)
      .sort((a, b) => b.y - a.y)
      .map((item) => item.str);
    return {
      page: header.page,
      top: lowest - 4,
      bottom: headers[i + 1] ? headers[i + 1]!.y + 4 : -Infinity,
      title: titleLines.join(" "),
      columns: { serve: header.x, calories: column("(Cal)"), protein: column("PROTEIN"), fat: column("TOTAL FAT"), carbohydrate: column("CARBOHYDRATE") },
    };
  });
}

function rowsOf(onPage: TextItem[], section: Section, pageTitle: string, warn: (message: string) => void): KnownRow[] {
  const { columns } = section;
  const inSection = onPage.filter((item) => item.y < section.top && item.y > section.bottom);
  const valueAt = (y: number, x: number): number | null => {
    const item = inSection.find((candidate) => Math.abs(candidate.y - y) <= ROW_TOLERANCE && Math.abs(candidate.x - x) <= COLUMN_TOLERANCE);
    if (!item) return null;
    // "less than 0.1" g is a trace: stored as 0.
    if (/^less than \d+(\.\d+)?$/i.test(item.str)) return 0;
    return /^\d+(\.\d+)?$/.test(item.str) ? Number(item.str) : null;
  };
  // A row is a line of numbers: its Calories are a plain number ("For spicy add" has "+ 17").
  const numberLines = inSection
    .filter((item) => Math.abs(item.x - columns.calories) <= COLUMN_TOLERANCE && /^\d+(\.\d+)?$/.test(item.str))
    .map((item) => item.y);
  const names = inSection.filter((item) => item.x < NAME_COLUMN_MAX_X);
  const result: KnownRow[] = [];
  // Text in the name column that no row claims (a footnote, a sub-heading) is reported, so a layout change is noticed.
  for (const item of names) {
    const claimed = numberLines.length > 0 && Math.abs(item.y - nearestLine(numberLines, item.y)) <= NAME_TOLERANCE;
    if (!claimed && !/^for (added )?spicy/i.test(item.str) && !/^\d+$/.test(item.str)) warn(`Guzman y Gomez: text "${item.str}" (page ${section.page}) belongs to no row`);
  }
  for (const y of numberLines) {
    const lines = names
      .filter((item) => nearestLine(numberLines, item.y) === y && Math.abs(item.y - y) <= NAME_TOLERANCE)
      .sort((a, b) => b.y - a.y)
      .map((item) => item.str);
    const grams = valueAt(y, columns.serve);
    const calories = valueAt(y, columns.calories);
    const protein = valueAt(y, columns.protein);
    const fat = valueAt(y, columns.fat);
    const carbohydrate = valueAt(y, columns.carbohydrate);
    if (lines.length === 0 || grams === null || grams <= 0 || calories === null || protein === null || fat === null || carbohydrate === null) {
      warn(`Guzman y Gomez: left out "${lines.join(" ") || "an unnamed row"}" (page ${section.page}), whose serve size or Macros are not plain numbers`);
      continue;
    }
    const product = productName(sectionLabel(section.title, pageTitle), lines.join(" "));
    result.push({
      brand: GYG_BRAND,
      foodName: `${GYG_BRAND} ${product}`,
      product,
      serving: `1 serve (${grams} g)`,
      basis: "serving",
      servingSize: { amount: grams, unit: "g" },
      calories,
      protein,
      carbohydrate,
      fat,
      url: GYG_URL,
    });
  }
  return result;
}

function nearestLine(lines: number[], y: number): number {
  return lines.reduce((best, line) => (Math.abs(line - y) < Math.abs(best - y) ? line : best));
}

/** The words a section adds to the name of its items; none for sections whose items are named in full. */
function sectionLabel(title: string, pageTitle: string): string {
  const cleaned = title
    .replace(/\((?:cont\.?|[^)]*)\)/gi, " ")
    .replace(/,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
  const upper = cleaned.toUpperCase();
  if (upper === "EXTRAS") return pageTitle === "MINIS" ? "Mini Extra" : "Extra";
  if (upper.startsWith("EXTRAS - REG")) return "Extra";
  if (upper === "EXTRAS - BREAKFAST") return "Breakfast Extra";
  if (/^(SIDES|DESSERTS|DIPPING SAUCES|CORN CHIPS)\b/.test(upper)) return "";
  return titleCase(cleaned);
}

/** The section label before the item's name, unless the name already says it. */
function productName(label: string, name: string): string {
  const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}$]+/u).filter(Boolean);
  const inName = new Set(words(name));
  if (label === "" || words(label).every((word) => inName.has(word))) return name;
  return `${label} ${name}`;
}
