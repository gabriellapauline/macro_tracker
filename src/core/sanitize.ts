/**
 * The one sanitizer for text the bot doesn't control: Food names, quantities, Notes,
 * Preparation wording, assumptions and source titles, whether they came from a User,
 * the model, a web page or a file. Everything stored or shown goes through here (docs/security.md).
 */

/** Longest Food name, product name, quantity or serving, in characters. */
export const MAX_NAME_LENGTH = 80;
/** Longest Note, Preparation wording or assumption, in characters. */
export const MAX_NOTE_LENGTH = 200;

/**
 * Control characters (newlines and tabs too), line and paragraph separators, zero-width space and
 * bidirectional-override characters, the byte-order mark. Not the joiners emoji use.
 */
const UNSAFE = /[\p{Cc}\u2028\u2029\u200b\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** `text` on one line with single spaces, cut to `max` characters (ending in "…" when cut). */
export function sanitizeText(text: string, max: number): string {
  const line = text.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  const characters = Array.from(line);
  return characters.length > max ? `${characters.slice(0, max - 1).join("").trimEnd()}…` : line;
}

export const sanitizeName = (text: string): string => sanitizeText(text, MAX_NAME_LENGTH);
export const sanitizeNote = (text: string): string => sanitizeText(text, MAX_NOTE_LENGTH);

/** Like sanitizeNote, for text that may be missing. */
export const sanitizeOptionalNote = (text: string | null | undefined): string | null =>
  text == null ? null : sanitizeNote(text) || null;

/** The URL if it is a plain `https:` link, else null: nothing else is ever shown or stored. */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url || /[\s\p{Cc}]/u.test(url.trim())) return null;
  try {
    return new URL(url.trim()).protocol === "https:" ? url.trim() : null;
  } catch {
    return null;
  }
}

/** Drops the characters a spreadsheet reads as the start of a formula (= + - @, and tab or CR). */
export function stripFormula(text: string): string {
  return text.replace(/^[=+\-@\t\r\s]+/, "");
}
