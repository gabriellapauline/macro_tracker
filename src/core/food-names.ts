/**
 * Deciding whether two Food names mean the same Food. Typos and a missing
 * brand are tolerated; an extra, missing or different word is not, because
 * it usually means another size or variant ("Tall" vs "Venti", "Big Mac" vs
 * "Big Mac Meal").
 */

/** A Food name reduced for matching, as words. The knowledge store keeps these as name_key and product_key. */
export function nameWords(name: string): string[] {
  const key = name
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return key === "" ? [] : key.split(" ");
}

/** One form for singular and plural, also for -y and -ie words: "berries", "berry"; "cookies", "cookie". */
export function singular(word: string): string {
  return stem(word).replace(/ie$/, "y");
}

function stem(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|oes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/**
 * True when `name` is the Food called `fullName` (brand first, e.g.
 * "McDonald's Big Mac") or, without the brand, `product` (e.g. "Big Mac"):
 * the same number of words, each pairing with a word of the other name
 * spelled the same apart from a typo.
 */
export function isSameFood(name: string, food: { fullName: string; product: string }): boolean {
  const words = nameWords(name);
  if (words.length === 0) return false;
  return [food.fullName, food.product].some((candidate) => wordsPair(words, nameWords(candidate)));
}

/** Whether every word of `a` pairs with its own word of `b`, trying every pairing (names are only a few words long). */
function wordsPair(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const [word, ...rest] = a;
  return b.some((other, i) => isSameWord(word!, other) && wordsPair(rest, b.toSpliced(i, 1)));
}

/**
 * Words with digits must match exactly ("6" vs "9" pieces), and so must short
 * words, where one letter often makes another variant ("Lite" vs "Lime", "Mild"
 * vs "Wild"). Words of 5 letters or more may differ by one typo, 8 or more by two.
 */
function isSameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\p{N}/u.test(a) || /\p{N}/u.test(b)) return false;
  const shorter = Math.min(a.length, b.length);
  const allowed = shorter >= 8 ? 2 : shorter >= 5 ? 1 : 0;
  return allowed > 0 && editDistance(a, b, allowed) <= allowed;
}

/** Levenshtein distance, giving up (returning more than `max`) once it exceeds `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    if (Math.min(...current) > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}
