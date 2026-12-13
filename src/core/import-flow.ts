import type { Db, Queryable } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import {
  IMPORT_CANCELLED,
  IMPORT_EMPTY,
  IMPORT_EXPIRED,
  IMPORT_STALE,
  IMPORT_HOW_TO,
  IMPORT_NOT_CSV,
  IMPORT_TOO_BIG,
  IMPORT_TOO_MANY_ROWS,
  MAX_IMPORT_ROWS,
  IMPORT_UNREADABLE_ROWS,
  IMPORT_UNRECOGNISED,
  IMPORT_YES,
  NO_SCHEDULE_CHOICE,
  SCHEDULE_CHOICE_EXPIRED,
  SCHEDULE_KEEP,
  SCHEDULE_KEPT,
  SCHEDULE_KEPT_UNCHANGED,
  SCHEDULE_USE,
  SCHEDULE_USED,
  MAX_IMPORT_BYTES,
  NOTHING_TO_CONFIRM,
  confirmReplace,
  importSummary,
} from "./import-replies.ts";
import { parseImport, type ParsedImport } from "./import-parsers.ts";
import { applyImport, clearPendingImport, findOverlap, savePendingImport, savePendingScheduleChoice, clearPendingScheduleChoice, takePendingImport, takePendingScheduleChoice, useImportedForEveryDay } from "./import-store.ts";
import { clearPendingEdit } from "./edit-store.ts";
import { clearCorrectionChoice } from "./nutrition-corrections.ts";
import { clearPendingLabel } from "./label-store.ts";
import { ensureUser } from "./users.ts";

export type ImportDocument = {
  fileName: string;
  mimeType?: string;
  /** Size in bytes as Telegram reports it; checked before the file is downloaded. */
  size?: number;
  loadFile(): Promise<Uint8Array>;
};

/** /import: how to bring data in. */
export function isImportCommand(text: string): boolean {
  return /^\s*\/import(?:@\w+)?\s*$/i.test(text);
}

export function importHowTo(): Reply[] {
  return [IMPORT_HOW_TO];
}

/** UTF-8, or UTF-16 when the file starts with its byte-order mark (comma-separated only). */
function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  // Strict, so a Windows-1252 file is refused rather than imported with corrupted names.
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** The data rows of a CSV text: its lines but the header and any blank ones. Quoted line breaks count too, which only errs towards refusing. */
function countRows(text: string): number {
  let lines = 0;
  for (const line of text.split(/\r\n|\r|\n/)) if (line.trim() !== "") lines++;
  return Math.max(0, lines - 1);
}

const looksLikeCsv = (d: ImportDocument) =>
  /\.(csv|txt)$/i.test(d.fileName) || /^text\/(csv|plain)$/i.test(d.mimeType ?? "");

/** A CSV the User sent: imports it straight away, or lists the Days it would replace and waits for confirmation. */
export async function importDocument(
  deps: { db: Db },
  message: { userId: number; document: ImportDocument; now: Date },
): Promise<Reply[]> {
  const { document } = message;
  // Images, GIFs, videos and audio sent as files are not ours to answer.
  if (/^(image|video|audio)\//i.test(document.mimeType ?? "")) return [];
  if (!looksLikeCsv(document)) return [IMPORT_NOT_CSV];
  if (document.size !== undefined && document.size > MAX_IMPORT_BYTES) return [IMPORT_TOO_BIG];
  const bytes = await document.loadFile();
  if (bytes.length > MAX_IMPORT_BYTES) return [IMPORT_TOO_BIG];
  let text: string;
  try {
    text = decodeText(bytes);
  } catch {
    return [IMPORT_UNRECOGNISED];
  }
  if (countRows(text) > MAX_IMPORT_ROWS) return [IMPORT_TOO_MANY_ROWS];
  const parsed = parseImport(text);
  if (!parsed) return [IMPORT_UNRECOGNISED];
  if (parsed.foodEntries.length === 0 && parsed.dayTargets.length === 0) {
    return [parsed.skippedRows > 0 ? IMPORT_UNREADABLE_ROWS : IMPORT_EMPTY];
  }

  const user = await ensureUser(deps.db, message.userId);
  // Checking and importing share one transaction. A User's updates are handled one at a time (update-queue.ts), so no Meal of theirs is logged meanwhile.
  return deps.db.transaction(async (tx): Promise<Reply[]> => {
    const overlap = await findOverlap(tx, user.id, parsed);
    if (overlap.length > 0) {
      const token = await savePendingImport(tx, user.id, parsed, overlap, message.now);
      return [confirmReplace(overlap, parsed, token)];
    }
    await clearPendingImport(tx, user.id);
    return [await summarise(tx, user, parsed, message.now, 0)];
  });
}

/** A tap on Replace or Cancel. */
export async function handleImportButton(
  deps: { db: Db },
  tap: { userId: number; data: string; now: Date },
): Promise<Reply[]> {
  const user = await ensureUser(deps.db, tap.userId);
  const [, action, token = ""] = tap.data.split(":");
  // The pending import is used up in the same transaction that applies it: a failure puts it back for another tap,
  // and a repeated tap finds nothing.
  const reply = await deps.db.transaction(async (tx): Promise<Reply> => {
    const pending = await takePendingImport(tx, tap.userId, token, tap.now);
    if (!pending) return NOTHING_TO_CONFIRM;
    if (pending === "stale") return IMPORT_STALE;
    if (`imp:${action}` !== IMPORT_YES) return IMPORT_CANCELLED;
    if (pending.expired) return IMPORT_EXPIRED;
    const overlap = await findOverlap(tx, user.id, pending.parsed);
    // Days logged since the prompt were never shown: ask again rather than replace them unasked.
    const grew = (o: (typeof overlap)[number]) => {
      const seen = pending.confirmed.find((c) => c.day === o.day);
      return !seen || o.foodEntries > seen.foodEntries || (o.target && !seen.target);
    };
    if (overlap.some(grew)) {
      const fresh = await savePendingImport(tx, user.id, pending.parsed, overlap, tap.now);
      return confirmReplace(overlap, pending.parsed, fresh);
    }
    return summarise(tx, user, pending.parsed, tap.now, overlap.filter((o) => o.foodEntries > 0).length);
  });
  return [{ ...reply, replace: true }];
}

async function summarise(
  tx: Queryable,
  user: { id: number; timeZone: string },
  parsed: ParsedImport,
  now: Date,
  replacedDays: number,
): Promise<Reply> {
  // An applied import leaves a label waiting for a name, or an Edit waiting for a reply, behind: the next text is not theirs.
  await clearPendingLabel(tx, user.id);
  await clearPendingEdit(tx, user.id);
  await clearCorrectionChoice(tx, user.id);
  const done = await applyImport(tx, user.id, parsed, dayOf(now, user.timeZone));
  const reply: Reply = { html: true, text: importSummary(parsed, done, replacedDays) };
  if (done.schedule !== "ask") {
    // Buttons of an earlier import's choice must not act on this import's Targets.
    if (done.targets > 0) await clearPendingScheduleChoice(tx, user.id);
    return reply;
  }
  const token = await savePendingScheduleChoice(tx, user.id, now, done.deferredPreset);
  return {
    ...reply,
    buttons: [
      [
        { text: "🗓️ Use for every day", data: `${SCHEDULE_USE}:${token}` },
        { text: "✋ Keep my schedule", data: `${SCHEDULE_KEEP}:${token}` },
      ],
    ],
  };
}

/** A tap on "Use for every day" or "Keep my schedule". */
export async function handleScheduleChoice(
  deps: { db: Db },
  tap: { userId: number; data: string; now: Date },
): Promise<Reply[]> {
  const user = await ensureUser(deps.db, tap.userId);
  const [prefix, action, token = ""] = tap.data.split(":");
  const reply = await deps.db.transaction(async (tx): Promise<Reply> => {
    const pending = await takePendingScheduleChoice(tx, user.id, token, tap.now);
    if (!pending) return NO_SCHEDULE_CHOICE;
    if (pending === "stale") return IMPORT_STALE;
    if (pending.expired) return SCHEDULE_CHOICE_EXPIRED;
    if (`${prefix}:${action}` !== SCHEDULE_USE) return pending.deferredPreset ? SCHEDULE_KEPT_UNCHANGED : SCHEDULE_KEPT;
    await useImportedForEveryDay(tx, user.id, dayOf(tap.now, user.timeZone), pending.deferredPreset);
    return SCHEDULE_USED;
  });
  return [{ ...reply, replace: true }];
}
