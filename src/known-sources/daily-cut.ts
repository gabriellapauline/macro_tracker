import { decodeEntities, titleCase } from "./names.ts";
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
  for (const match of html.matchAll(/<input\b([^>]*\bdata-cal=[^>]*)>[\s\S]*?<div[^>]*>\s*([^<]*?)\s*<\/div>/g)) {
    const attributes = Object.fromEntries([...match[1]!.matchAll(/\b(data-[a-z]+)="([^"]*)"/g)].map((m) => [m[1]!, Number(m[2])]));
    const name = titleCase(decodeEntities(match[2]!));
    const calories = attributes["data-cal"];
    const protein = attributes["data-protein"];
    const carbohydrate = attributes["data-carbs"];
    const fat = attributes["data-fat"];
    if (name === "" || [calories, protein, carbohydrate, fat].some((n) => n === undefined || !Number.isFinite(n) || n < 0)) {
      throw new Error(`Daily Cut: unreadable ingredient "${match[2]}"`);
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
  return rows;
}
