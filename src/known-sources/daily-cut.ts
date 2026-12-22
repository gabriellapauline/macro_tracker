import { decodeEntities, titleCase } from "./names.ts";
import { withoutRepeats } from "./repeats.ts";
import type { KnownRow } from "./types.ts";

export const DAILY_CUT_BRAND = "The Daily Cut";
export const DAILY_CUT_URL = "https://www.thedailycut.sg/macro-calculator/";

/**
 * The Daily Cut's macro calculator: each ingredient is an `<input data-cal data-protein data-carbs data-fat>`
 * followed by its name, one portion each. Throws when the page has none, so a changed page fails the refresh
 * instead of storing nothing.
 */
export function parseDailyCut(html: string): KnownRow[] {
  const rows: KnownRow[] = [];
  // The name is the text of the element right after the input's own (the + button and the closing of its cell), so a changed layout is an error, not another element's text.
  const parts = html.split(/(?=<input\b)/).filter((part) => /^<input\b[^>]*\bdata-cal=/.test(part));
  for (const part of parts) {
    const match = /^<input\b([^>]*)>\s*<button[^>]*>\s*<\/button>\s*<\/div>\s*<div[^>]*>\s*([^<]*?)\s*<\/div>/.exec(part);
    const pairs = [...(match?.[1] ?? "").matchAll(/(?:^|\s)(data-[a-z]+)="([^"]*)"/g)].map((m) => [m[1]!, /^\d+(\.\d+)?$/.test(m[2]!) ? Number(m[2]) : NaN] as const);
    // A repeated attribute is ambiguous: reject the row rather than keep the last.
    const repeated = pairs.length !== new Set(pairs.map(([key]) => key)).size;
    const attributes: Record<string, number> = repeated ? {} : Object.fromEntries(pairs);
    const name = titleCase(decodeEntities(match?.[2] ?? ""));
    const calories = attributes["data-cal"];
    const protein = attributes["data-protein"];
    const carbohydrate = attributes["data-carbs"];
    const fat = attributes["data-fat"];
    if (!match || name === "" || /&[a-z#0-9]+;/i.test(name) || [calories, protein, carbohydrate, fat].some((n) => n === undefined || !Number.isFinite(n) || n < 0)) {
      throw new Error(`Daily Cut: unreadable ingredient "${match?.[2] ?? part.slice(0, 60)}"${repeated ? " (repeats a data attribute)" : ""}`);
    }
    rows.push({
      brand: DAILY_CUT_BRAND,
      foodName: `${DAILY_CUT_BRAND} ${name}`,
      product: name,
      serving: "1 portion",
      basis: "serving",
      servingSize: null,
      calories: calories!,
      protein: protein!,
      carbohydrate: carbohydrate!,
      fat: fat!,
      url: DAILY_CUT_URL,
    });
  }
  if (rows.length === 0) throw new Error("Daily Cut: no ingredients found on the page");
  return withoutRepeats(DAILY_CUT_BRAND, rows);
}
