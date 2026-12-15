import { matchWords, nameWords } from "../core/food-names.ts";
import { DAILY_CUT_BRAND, DAILY_CUT_URL, parseDailyCut } from "./daily-cut.ts";
import { GYG_BRAND, GYG_URL, parseGuzmanYGomez } from "./guzman-y-gomez.ts";
import type { KnownRow, TextItem } from "./types.ts";
import { YA_KUN_BRAND, YA_KUN_PDF_URL, YA_KUN_URL, parseYaKun } from "./ya-kun.ts";

/**
 * The registry of Known Sources: brands whose own page is fetched and read by a parser written for it (no
 * model reads the numbers). `npm run refresh-known-sources` fetches each, and the rows go into the snapshot
 * the bot seeds its knowledge store from.
 */
export type KnownSource =
  | { brand: string; url: string; fetch: "html"; parse: (html: string, warn: (message: string) => void) => KnownRow[] }
  | { brand: string; url: string; fetch: "pdf"; /** Where the PDF is, when the page `url` only links it. */ pdfUrl: string; parse: (text: TextItem[], warn: (message: string) => void) => KnownRow[] };

export const KNOWN_SOURCES: readonly KnownSource[] = [
  { brand: DAILY_CUT_BRAND, url: DAILY_CUT_URL, fetch: "html", parse: parseDailyCut },
  { brand: GYG_BRAND, url: GYG_URL, fetch: "pdf", pdfUrl: GYG_URL, parse: parseGuzmanYGomez },
  { brand: YA_KUN_BRAND, url: YA_KUN_URL, fetch: "pdf", pdfUrl: YA_KUN_PDF_URL, parse: parseYaKun },
];

/** The Known Source whose brand a Food name starts with, as said or spelled out ("GYG chicken burrito"), else undefined. */
export function knownSourceOf(name: string): KnownSource | undefined {
  const words = matchWords(name);
  return KNOWN_SOURCES.find((source) => nameWords(source.brand).every((word, i) => words[i] === word));
}
