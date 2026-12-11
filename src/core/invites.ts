import { createHash, randomInt } from "node:crypto";
import type { Db, Queryable } from "../db/db.ts";
import type { Incoming, Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { INVITE_ONLY, INVITE_REFUSED, inviteCreated, WELCOME } from "./replies.ts";

/** How long an invite code works after the owner asks for it. */
export const INVITE_VALID_DAYS = 7;
/** An uninvited User gets one reply, and at most MAX_CODE_ATTEMPTS code checks, per window. */
const WINDOW_HOURS = 1;
const MAX_CODE_ATTEMPTS = 5;

/** No 0/O or 1/I, which are easy to misread. 32 symbols, so 8 characters carry 40 bits. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const BARE_CODE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

/** A new code like "JX7K-29QF", from the operating system's CSPRNG (randomInt has no modulo bias). */
export function generateInviteCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The code as typed (any case, with or without the hyphen or spaces), or null if it can't be a code. */
function normalizeCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  return BARE_CODE.test(code) ? code : null;
}

/**
 * Codes are stored as SHA-256 hashes. Looking a hash up by equality in the
 * database needs no constant-time comparison: the hash of a guess says nothing
 * about the hash of a real code, so how long the lookup takes tells a guesser nothing.
 */
function hashCode(normalized: string): Buffer {
  return createHash("sha256").update(normalized).digest();
}

/** The code in `/start <code>`, or in a message that is nothing but a code; null for any other message. */
function codeIn(text: string): string | null {
  const start = /^\/start(?:@\w+)?(?:\s+(.*))?$/is.exec(text.trim());
  return normalizeCode(start ? (start[1] ?? "") : text.trim());
}

const INVITE_COMMAND = /^\/invite(?:@\w+)?$/i;

/**
 * Decides whether a message may go on to the rest of the bot, before anything
 * costly happens (no model call, no photo download, no User row).
 *
 * Returns the replies to send instead, or `null` to let the message through:
 * the owner and admitted Users pass (the owner's `/invite` is answered here).
 * Anyone else gets the invite-only reply, once per window, or joins by sending
 * a valid code.
 */
export async function gateByInvite(
  deps: { db: Db; ownerTelegramId: number },
  incoming: Incoming,
  now: Date,
): Promise<Reply[] | null> {
  const { db, ownerTelegramId } = deps;
  const userId = incoming.from.id;
  const text = incoming.kind === "text" ? incoming.text : undefined;

  if (userId === ownerTelegramId) {
    if (text !== undefined && INVITE_COMMAND.test(text.trim())) return [{ text: await createInvite(db, now) }];
    return null;
  }
  if (await isAdmitted(db, userId)) return null;

  const code = text === undefined ? null : codeIn(text);
  const { messages, codeAttempts } = await touchUninvited(db, userId, now, code !== null);
  if (code === null) return messages === 1 ? [{ text: INVITE_ONLY }] : [];
  if (codeAttempts > MAX_CODE_ATTEMPTS) return [];
  return [{ text: (await redeemInvite(db, userId, code, now)) ? WELCOME : INVITE_REFUSED }];
}

async function isAdmitted(db: Queryable, userId: number): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM users WHERE telegram_id = $1 AND admitted_at IS NOT NULL`, [userId]);
  return rows.length > 0;
}

/** Makes a code and stores its hash; the code itself is only ever in the returned reply. */
async function createInvite(db: Queryable, now: Date): Promise<string> {
  const code = generateInviteCode();
  const expiresAt = new Date(now.getTime() + INVITE_VALID_DAYS * 24 * 3_600_000);
  await db.query(`INSERT INTO invite_codes (code_hash, created_at, expires_at) VALUES ($1, $2, $3)`, [
    hashCode(normalizeCode(code)!),
    now,
    expiresAt,
  ]);
  return inviteCreated(code, dayOf(expiresAt, "UTC"), INVITE_VALID_DAYS);
}

/** Uses the code up and admits the User in one transaction. False if it is unknown, used or expired. */
async function redeemInvite(db: Db, userId: number, code: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `UPDATE invite_codes SET used_by = $2, used_at = $3
        WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $3
       RETURNING 1`,
      [hashCode(code), userId, now],
    );
    if (rows.length === 0) return false;
    await tx.query(
      `INSERT INTO users (telegram_id, admitted_at) VALUES ($1, $2)
       ON CONFLICT (telegram_id) DO UPDATE SET admitted_at = EXCLUDED.admitted_at`,
      [userId, now],
    );
    await tx.query(`DELETE FROM uninvited_contacts WHERE telegram_id = $1`, [userId]);
    return true;
  });
}

/**
 * Counts one more message (and code attempt) from someone not admitted in their
 * current window, starting a new window an hour after the last began. Also
 * forgets windows that ended long ago, so strangers don't pile up rows.
 */
async function touchUninvited(
  db: Queryable,
  userId: number,
  now: Date,
  isCodeAttempt: boolean,
): Promise<{ messages: number; codeAttempts: number }> {
  await db.query(`DELETE FROM uninvited_contacts WHERE window_start < $1::timestamptz - interval '1 day'`, [now]);
  const attempt = isCodeAttempt ? 1 : 0;
  const { rows } = await db.query<{ messages: number; code_attempts: number }>(
    `INSERT INTO uninvited_contacts (telegram_id, window_start, messages, code_attempts)
     VALUES ($1, $2, 1, $3)
     ON CONFLICT (telegram_id) DO UPDATE SET
       messages = CASE WHEN uninvited_contacts.window_start + make_interval(hours => $4) <= $2
                       THEN 1 ELSE uninvited_contacts.messages + 1 END,
       code_attempts = CASE WHEN uninvited_contacts.window_start + make_interval(hours => $4) <= $2
                            THEN $3 ELSE uninvited_contacts.code_attempts + $3 END,
       window_start = CASE WHEN uninvited_contacts.window_start + make_interval(hours => $4) <= $2
                           THEN $2 ELSE uninvited_contacts.window_start END
     RETURNING messages, code_attempts`,
    [userId, now, attempt, WINDOW_HOURS],
  );
  return { messages: rows[0]!.messages, codeAttempts: rows[0]!.code_attempts };
}
