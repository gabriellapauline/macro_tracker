/**
 * Reads a User's reply to an Edit without the model, where that is cheap and
 * certain: deletions, simple ratios ("half", "2x"), and a new amount in the
 * same unit ("300g" after "250 g").
 */

/** What a reply to an Edit asks to delete. */
export type DeleteRequest =
  | { target: "foodEntry" }
  | { target: "meal" }
  /** Another Food Entry of the same Meal, named in the reply, e.g. "remove the coke". */
  | { target: "named"; name: string };

/** A new portion: the new quantity, and the factor the Macros and Calories scale by. */
export type Portion = { quantity: string; scale: number };

export function isCancel(reply: string): boolean {
  return /^(cancel|never ?mind|nothing)$/.test(normalise(reply));
}

/**
 * "delete" or "remove it" deletes the tapped Food Entry; "delete the whole
 * meal" the Meal; "remove the coke" names a Food Entry. Null if the reply
 * isn't a deletion.
 */
export function readDelete(reply: string): DeleteRequest | null {
  // "Please delete it, please!" is "delete it".
  const polite = reply.replace(/\bplease\b/gi, " ").replace(/,/g, " ");
  // The verb must stand alone: "remove-the-crust pizza" is a Meal.
  const match = /^(?:delete|remove)(?: (.*))?$/.exec(normalise(polite));
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  // Only a reply that is wholly about the Meal deletes it: "remove the egg from my meal" names the egg.
  if (
    /^(?:(?:the|this|my) )?(?:(?:whole|entire) )?meal$/.test(rest) ||
    /^(?:the )?(?:whole|entire) thing$/.test(rest) ||
    /^(?:everything|it all|all|all of it|all of them|them|both)$/.test(rest)
  ) {
    return { target: "meal" };
  }
  const name = rest
    .replace(/ from (?:the|this|that|my) meal$/, "")
    .replace(/^(?:the|a|an|my)\s+/, "")
    .trim();
  if (/^(?:|it|this|that|this one|that one|entry|this entry|this food)$/.test(name)) return { target: "foodEntry" };
  return { target: "named", name };
}

/**
 * The Food Entries a name in a reply refers to, e.g. "coke" for "Coke Zero",
 * matched by whole words. An exact name match wins over partial ones.
 */
export function entriesNamed<T extends { name: string }>(entries: T[], named: string): T[] {
  const exact = entries.filter((e) => plain(e.name) === plain(named));
  if (exact.length > 0) return exact;
  const namedWords = words(named);
  return entries.filter((e) => {
    const entryWords = words(e.name);
    // Only this way round: "remove one of the eggs" mentions Egg but doesn't name it.
    return containsAll(entryWords, namedWords);
  });
}

/** Lower case without accents, so "pao" matches "Pão". */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function words(text: string): string[] {
  return plain(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function containsAll(haystack: string[], needles: string[]): boolean {
  const hay = haystack.map(singular);
  return needles.length > 0 && needles.every((w) => hay.includes(singular(w)));
}

/**
 * Whether a reply can only be meant as an edit (a deletion, or a ratio like
 * "half"), so it mustn't be logged as a Meal even when no edit is pending.
 */
export function isClearlyAnEdit(reply: string): boolean {
  const text = normalise(reply);
  return readDelete(text) !== null || RATIO_WORDS.has(text) || multiplier(text) !== undefined;
}

// A Map, not an object literal, so replies like "constructor" don't find inherited keys.
const RATIO_WORDS = new Map<string, number>([
  ["half", 0.5],
  ["half of it", 0.5],
  ["half portion", 0.5],
  ["half a portion", 0.5],
  ["½", 0.5],
  ["quarter", 0.25],
  ["a quarter", 0.25],
  ["double", 2],
  ["twice", 2],
  ["twice as much", 2],
  ["triple", 3],
]);

/** A new portion worked out without the model, or null if it needs the model. */
export function readSimplePortion(currentQuantity: string, reply: string): Portion | null {
  const text = normalise(reply);
  const ratio = RATIO_WORDS.get(text) ?? multiplier(text);
  if (ratio !== undefined) return { quantity: scaleQuantity(currentQuantity, ratio), scale: ratio };

  const next = amount(text);
  const current = amount(currentQuantity.toLowerCase());
  if (next && current && current.value > 0 && singular(next.unit) === singular(current.unit)) {
    return { quantity: `${formatNumber(next.value)} ${next.unit}`, scale: next.value / current.value };
  }
  return null;
}

/** "2x", "x2", "2×", "1.5x" */
function multiplier(text: string): number | undefined {
  const match = /^(?:(\d+(?:\.\d+)?)\s*[x×]|[x×]\s*(\d+(?:\.\d+)?))$/.exec(text);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

/** "300g", "2 plates" */
function amount(text: string): { value: number; unit: string } | null {
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/.exec(text.trim());
  return match ? { value: Number(match[1]), unit: match[2]! } : null;
}

function singular(unit: string): string {
  return unit.length > 2 && unit.endsWith("s") ? unit.slice(0, -1) : unit;
}

/**
 * "1 plate" × 0.5 is "0.5 plate". A quantity that doesn't start with a plain
 * number ("a bowl", "1/2 plate", "1-2 pieces", "1,000 ml") becomes "0.5 × a bowl".
 */
function scaleQuantity(quantity: string, scale: number): string {
  const match = /^(\d+(?:\.\d+)?)(?![\d.,/\-–])(\s*)(.*)$/.exec(quantity.trim());
  if (!match) return `${formatNumber(scale)} × ${quantity}`;
  return `${formatNumber(Number(match[1]) * scale)}${match[2]}${match[3]}`;
}

function formatNumber(n: number): string {
  // Three decimals keep repeated halving ("0.125 plate") readable as the base for a later edit.
  return String(Number(n.toFixed(3)));
}

/** Lower case, single spaces, no trailing punctuation or emoji. */
/** Lowercase, single-spaced and without trailing punctuation, so replies compare as the User means them. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}×]+$/u, "")
    .trim();
}
