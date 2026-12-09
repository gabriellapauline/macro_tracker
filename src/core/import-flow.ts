import type { Db, Queryable } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import {
  IMPORT_CANCELLED,
  IMPORT_EMPTY,
  IMPORT_EXPIRED,
  IMPORT_HOW_TO,
  IMPORT_NOT_CSV,
  IMPORT_TOO_BIG,
  IMPORT_UNREADABLE_ROWS,
  IMPORT_UNRECOGNISED,
  IMPORT_YES,
  MAX_IMPORT_BYTES,
  NOTHING_TO_CONFIRM,
  confirmReplace,
  importSummary,
} from "./import-replies.ts";
import { parseImport, type ParsedImport } from "./import-parsers.ts";
import { applyImport, clearPendingImport, findOverlap, savePendingImport, takePendingImport } from "./import-store.ts";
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

const looksLikeCsv = (d: ImportDocument) =>
  /\.(csv|txt)$/i.test(d.fileName) || /^text\/(csv|plain)$/i.test(d.mimeType ?? "");

/** A CSV the User sent: imports it straight away, or lists the Days it would replace and waits for confirmation. */
export async function importDocument(
  deps: { db: Db },
  message: { userId: number; document: ImportDocument; now: Date },
): Promise<Reply[]> {
  const { document } = message;
  if (!looksLikeCsv(document)) return [IMPORT_NOT_CSV];
  if (document.size !== undefined && document.size > MAX_IMPORT_BYTES) return [IMPORT_TOO_BIG];
  const bytes = await document.loadFile();
  if (bytes.length > MAX_IMPORT_BYTES) return [IMPORT_TOO_BIG];
  const parsed = parseImport(new TextDecoder("utf-8").decode(bytes));
  if (!parsed) return [IMPORT_UNRECOGNISED];
  if (parsed.foodEntries.length === 0 && parsed.dayTargets.length === 0) {
    return [parsed.skippedRows > 0 ? IMPORT_UNREADABLE_ROWS : IMPORT_EMPTY];
  }

  const user = await ensureUser(deps.db, message.userId);
  const overlap = await findOverlap(deps.db, user.id, parsed);
  if (overlap.length > 0) {
    await savePendingImport(deps.db, user.id, parsed, message.now);
    return [confirmReplace(overlap, parsed)];
  }
  await clearPendingImport(deps.db, user.id);
  return [await runImport(deps.db, user.id, user.timeZone, parsed, message.now, 0)];
}

/** A tap on Replace or Cancel. */
export async function handleImportButton(
  deps: { db: Db },
  tap: { userId: number; data: string; now: Date },
): Promise<Reply[]> {
  const user = await ensureUser(deps.db, tap.userId);
  // The pending import is used up in the same transaction that applies it: a failure puts it back for another tap,
  // and a repeated tap finds nothing.
  const reply = await deps.db.transaction(async (tx): Promise<Reply> => {
    const pending = await takePendingImport(tx, tap.userId, tap.now);
    if (!pending) return NOTHING_TO_CONFIRM;
    if (pending.expired) return IMPORT_EXPIRED;
    if (tap.data !== IMPORT_YES) return IMPORT_CANCELLED;
    // Days may have been logged since the file was sent; the replaced count is what is replaced now.
    const overlap = await findOverlap(tx, user.id, pending.parsed);
    return summarise(tx, user, pending.parsed, tap.now, overlap.length);
  });
  return [{ ...reply, replace: true }];
}

async function runImport(
  db: Db,
  userId: number,
  timeZone: string,
  parsed: ParsedImport,
  now: Date,
  replacedDays: number,
): Promise<Reply> {
  return db.transaction((tx) => summarise(tx, { id: userId, timeZone }, parsed, now, replacedDays));
}

async function summarise(
  tx: Queryable,
  user: { id: number; timeZone: string },
  parsed: ParsedImport,
  now: Date,
  replacedDays: number,
): Promise<Reply> {
  const done = await applyImport(tx, user.id, parsed, dayOf(now, user.timeZone));
  return { html: true, text: importSummary(parsed, done, replacedDays) };
}
