import { writeFileSync } from "node:fs";
import { KNOWN_SOURCES } from "../src/known-sources/registry.ts";
import { mergeSnapshot, withPlausibleCalories } from "../src/known-sources/refresh.ts";
import { loadSnapshot, SNAPSHOT_URL, type Snapshot } from "../src/known-sources/snapshot.ts";
import type { KnownRow } from "../src/known-sources/types.ts";
import { extractPdfText } from "./pdf-text.ts";

/**
 * `npm run refresh-known-sources`: fetches every Known Source's page, parses it and rewrites the checked-in
 * snapshot (src/known-sources/snapshot.json). Review the diff and commit it; the bot seeds itself from the
 * snapshot at startup, so production needs no network and no manual SQL. Nothing is written unless every
 * source was fetched and parsed. Pages and PDFs are untrusted: they are only read as text, in memory.
 */
const BROWSER_HEADERS = {
  // thedailycut.sg answers 406 to anything that doesn't look like a browser.
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8",
};
const MAX_BYTES = 25 * 1024 * 1024;

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  // Read as a stream and stopped at the cap, so an endless body can't fill memory.
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > MAX_BYTES) throw new Error(`${url}: more than ${MAX_BYTES} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const warn = (message: string) => console.warn(`  ${message}`);
const fresh: KnownRow[] = [];
for (const source of KNOWN_SOURCES) {
  const rows =
    source.fetch === "html"
      ? source.parse(new TextDecoder().decode(await download(source.url)), warn)
      : await download(source.pdfUrl).then(async (bytes) => {
          if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw new Error(`${source.pdfUrl}: not a PDF`);
          return source.parse(await extractPdfText(bytes), warn);
        });
  const { kept, rejected } = withPlausibleCalories(rows);
  console.log(`${source.brand}: ${kept.length} rows from ${source.url}`);
  for (const row of rejected) console.warn(`  left out, Calories don't match the Macros: ${row.foodName} (${row.calories} kcal, ${row.protein}p ${row.carbohydrate}c ${row.fat}f)`);
  fresh.push(...kept);
}

let previous: Snapshot = { version: 1, rows: [] };
try {
  previous = loadSnapshot();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
const now = new Date();
const next = mergeSnapshot(previous, fresh, now, KNOWN_SOURCES.map((source) => source.brand));
const added = next.rows.filter((row) => row.retrievedAt === now.toISOString()).length;
const kept = new Set(next.rows.map((row) => row.foodName));
const gone = previous.rows.filter((row) => !kept.has(row.foodName)).map((row) => row.foodName);
if (gone.length > 0) console.warn(`${gone.length} rows are no longer listed (their stored rows stay): ${gone.slice(0, 20).join("; ")}${gone.length > 20 ? "; ..." : ""}`);
// One row per line, so a refresh's diff shows exactly which items changed.
writeFileSync(SNAPSHOT_URL, `{\n  "version": 1,\n  "rows": [\n${next.rows.map((row) => `    ${JSON.stringify(row)}`).join(",\n")}\n  ]\n}\n`);
console.log(`Wrote ${next.rows.length} rows (${added} new or changed) to src/known-sources/snapshot.json`);
