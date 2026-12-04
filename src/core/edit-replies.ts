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
  const match = /^(?:delete|remove)\b(.*)$/.exec(normalise(reply));
  if (!match) return null;
  const rest = match[1]!.trim();
  if (/\b(meal|whole|entire|everything)\b/.test(rest)) return { target: "meal" };
  const name = rest.replace(/^(?:the|a|an|my)\s+/, "").trim();
  if (/^(?:|it|this|that|this one|that one|entry|this entry|this food)$/.test(name)) return { target: "foodEntry" };
  return { target: "named", name };
}

/** Whether a Food Entry's name matches a name in a reply, e.g. "coke" and "Coke Zero". */
export function namesMatch(foodEntryName: string, named: string): boolean {
  const entry = foodEntryName.toLowerCase();
  return entry.includes(named) || named.includes(entry);
}

const RATIO_WORDS: Record<string, number> = {
  half: 0.5,
  "half of it": 0.5,
  "half portion": 0.5,
  "half a portion": 0.5,
  "½": 0.5,
  quarter: 0.25,
  "a quarter": 0.25,
  double: 2,
  twice: 2,
  "twice as much": 2,
  triple: 3,
};

/** A new portion worked out without the model, or null if it needs the model. */
export function readSimplePortion(currentQuantity: string, reply: string): Portion | null {
  const text = normalise(reply);
  const ratio = RATIO_WORDS[text] ?? multiplier(text);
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

/** "1 plate" × 0.5 is "0.5 plate"; a quantity without a leading number becomes "0.5 × a bowl". */
function scaleQuantity(quantity: string, scale: number): string {
  const match = /^(\d+(?:\.\d+)?)(\s*)(.*)$/.exec(quantity.trim());
  if (!match) return `${formatNumber(scale)} × ${quantity}`;
  return `${formatNumber(Number(match[1]) * scale)}${match[2]}${match[3]}`;
}

function formatNumber(n: number): string {
  return String(Number(n.toFixed(2)));
}

/** Lower case, single spaces, no trailing punctuation. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "")
    .trim();
}
