import type { Reply } from "./bot.ts";
import type { Nutrition } from "./nutrition.ts";
import type { ImportFormat, ParsedImport } from "./import-parsers.ts";
import { formatDay } from "./replies.ts";
import { escapeHtml } from "./view-replies.ts";

/** Wording of the import flow. Replies are HTML: tables sit in <pre>, and every User-sourced string is escaped. */

/** Callback data of the confirmation buttons. */
export const IMPORT_YES = "imp:yes";
export const IMPORT_NO = "imp:no";
export const isImportButton = (data: string) => data.startsWith("imp:");

/** Callback data of the schedule choice that follows an import with Targets (`isch:use:<token>`, `isch:keep:<token>`). */
export const SCHEDULE_USE = "isch:use";
export const SCHEDULE_KEEP = "isch:keep";
export const isScheduleChoiceButton = (data: string) => data.startsWith("isch:");

export const MAX_IMPORT_BYTES = 2_000_000;
/** More rows than this (a header counts as none) is refused. */
export const MAX_IMPORT_ROWS = 20_000;
/** Telegram rejects messages over 4096 characters, so long Day lists are cut. */
const MAX_LISTED_DAYS = 40;

const FORMAT_NAMES: Record<ImportFormat, string> = {
  generic: "generic CSV",
  myfitnesspal: "MyFitnessPal",
  cronometer: "Cronometer",
  macrofactor: "MacroFactor",
};

const pre = (lines: string[]) => `<pre>${lines.map(escapeHtml).join("\n")}</pre>`;

export const IMPORT_HOW_TO: Reply = {
  html: true,
  text: [
    "📥 <b>Import your history</b>",
    "• 📎 Send me a <b>.csv</b> file here",
    "• 🥗 MyFitnessPal: Nutrition Summary",
    "• 📊 Cronometer: servings or daily summary",
    "• 🏋️ MacroFactor: data export, saved as CSV",
    "• 🧾 Generic CSV, with this header:",
    pre(["date,food,quantity,protein,carbs,fat,calories"]),
    "• 🎯 Targets in the file become each Day's Target",
    "• 🔁 Days I already have are replaced, after you confirm",
  ].join("\n"),
};

export const IMPORT_NOT_CSV: Reply = {
  text: [
    "📎 I can only read .csv files.",
    "• 📊 A spreadsheet (.xlsx)? Open it and save it as CSV",
    "• ℹ️ Send /import to see the formats I know",
  ].join("\n"),
};

export const IMPORT_TOO_MANY_ROWS: Reply = { text: "📎 That file has too many rows to import (over 20,000). Try a shorter date range." };
export const IMPORT_TOO_BIG: Reply = { text: "📎 That file is too big to import (over 2 MB). Try a shorter date range." };

export const IMPORT_UNRECOGNISED: Reply = {
  text: [
    "🤔 I couldn't recognise that CSV.",
    "• 🔤 Columns must be separated by commas, in a UTF-8 or UTF-16 file",
    "• ℹ️ Send /import to see the formats I know",
  ].join("\n"),
};

export const IMPORT_EMPTY: Reply = {
  text: ["🤷 There was nothing to import in that file.", "• ℹ️ I need rows with a date and nutrition figures"].join("\n"),
};

export const IMPORT_UNREADABLE_ROWS: Reply = {
  text: [
    "🤔 I recognised the file but couldn't read its rows.",
    "• 📅 Dates need to look like 2026-12-03",
    "• 🔢 Numbers need a dot for decimals, e.g. 12.5",
  ].join("\n"),
};

export const NOTHING_TO_CONFIRM: Reply = { text: "🤷 There is no import waiting. Send me a CSV file to start one." };

export const NO_SCHEDULE_CHOICE: Reply = { text: "🤷 There is no schedule choice waiting." };
export const SCHEDULE_CHOICE_EXPIRED: Reply = {
  text: "⏰ That choice timed out. Your schedule is unchanged. Use /schedule to change it.",
};
export const SCHEDULE_KEPT: Reply = { text: '✋ Schedule kept. Your "imported" preset is saved for later.' };
export const SCHEDULE_KEPT_UNCHANGED: Reply = { text: '✋ Schedule kept. Your "imported" preset is unchanged.' };
export const SCHEDULE_USED: Reply = { text: '🗓️ Done. "imported" now applies on every weekday from today.' };

export const IMPORT_CANCELLED: Reply = { text: "❌ Import cancelled. Nothing changed." };

export const IMPORT_STALE: Reply = { text: "🤷 That button belongs to an older import. Use the latest prompt, or send the file again." };

export const IMPORT_EXPIRED: Reply = { text: "⏰ That import was waiting too long, so I dropped it. Send the file again." };

export type Overlap = { day: string; foodEntries: number; target: boolean };

/** The list of Days the import would replace, with the Replace and Cancel buttons (which carry `token`). */
export function confirmReplace(overlap: Overlap[], parsed: ParsedImport, token: string): Reply {
  const listed = overlap.slice(0, MAX_LISTED_DAYS);
  const rows = listed.map(
    (o) => `${formatDay(o.day).padEnd(11)} ${String(o.foodEntries).padStart(3)} ${o.foodEntries === 1 ? "entry " : "entries"}  ${o.target ? "🎯" : ""}`,
  );
  if (overlap.length > listed.length) rows.push(`…and ${overlap.length - listed.length} more Days`);
  return {
    html: true,
    text: [
      `⚠️ <b>${overlap.length} ${overlap.length === 1 ? "Day" : "Days"} already ${overlap.length === 1 ? "has" : "have"} data in the bot</b>`,
      pre(["Day         Logged      Target", ...rows]),
      `• 📥 ${escapeHtml(FORMAT_NAMES[parsed.format])} file: ${parsed.foodEntries.length} Food Entries`,
      "• 🔁 Replacing swaps those Days' Meals for the imported ones",
      ...(overlap.some((o) => o.target) ? ["• 🎯 Imported Targets replace those Days' Targets (🎯)"] : []),
      "• 🧠 Nutrition Corrections are kept",
    ].join("\n"),
    buttons: [
      [
        { text: `✅ Replace ${overlap.length} ${overlap.length === 1 ? "Day" : "Days"}`, data: `${IMPORT_YES}:${token}` },
        { text: "❌ Cancel", data: `${IMPORT_NO}:${token}` },
      ],
    ],
  };
}

/** What an import did. */
export function importSummary(
  parsed: ParsedImport,
  done: { days: number; foodEntries: number; targets: number; schedule: "applied" | "ask" | "none"; deferredPreset: Nutrition | null },
  replacedDays: number,
): string {
  const firstLast = (days: string[]) => (days.length === 0 ? "-" : `${formatDay(days[0]!)} to ${formatDay(days.at(-1)!)}`);
  const days = [...new Set(parsed.foodEntries.map((e) => e.day))].sort();
  const dailyTotals = parsed.foodEntries.filter((e) => e.name === "Imported daily total").length;
  const rows = [
    `📅 Days          ${done.days}`,
    `🍽 Food Entries  ${done.foodEntries}`,
    ...(dailyTotals > 0 ? [`🧮 Daily totals  ${dailyTotals}`] : []),
    `🎯 Targets       ${done.targets}`,
    `🔁 Replaced      ${replacedDays}`,
    ...(parsed.skippedRows > 0 ? [`⚠️ Skipped rows  ${parsed.skippedRows}`] : []),
  ];
  return [
    `📥 <b>Imported from ${escapeHtml(FORMAT_NAMES[parsed.format])}</b>`,
    pre(rows),
    `• 🗓 ${escapeHtml(firstLast(days))}`,
    "• 🏷 Marked Imported, never used as nutrition knowledge",
    ...(done.targets > 0 ? [
          "• 🎯 Each imported Day keeps its own Target",
          done.deferredPreset
            ? '• 💾 "imported" preset is updated only if you use it for every day'
            : '• 💾 Latest Target saved as the "imported" preset',
        ] : []),
    ...(done.schedule === "applied" ? ['• 🗓️ "imported" is on every weekday from today'] : []),
    ...(done.schedule === "ask" ? ['• 🗓️ Your schedule is unchanged. Use "imported" for every day?'] : []),
  ].join("\n");
}
