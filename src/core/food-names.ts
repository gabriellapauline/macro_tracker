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

/**
 * Brand aliases, applied before matching: how people say a chain's name, and the name the chain's menu uses.
 * One small table, easy to extend; each alias is written as it appears after `nameWords`.
 */
const BRANDS: readonly { brand: string; aliases: readonly string[]; words?: Readonly<Record<string, string>> }[] = [
  { brand: "Guzman y Gomez", aliases: ["gyg"] },
  // `words`: what the brand's menu calls things, said the usual way ("Ya Kun Coffee" is "Ya Kun Kopi").
  { brand: "Ya Kun", aliases: ["yakun"], words: { coffee: "kopi", tea: "teh" } },
  { brand: "The Daily Cut", aliases: ["daily cut", "dailycut", "the dailycut"] },
];

/** A name as words for matching, with a brand alias at its start written as the brand's own name ("gyg burrito" becomes "guzman y gomez burrito"). */
export function matchWords(name: string): string[] {
  return expandWordAliases(expandBrandAlias(nameWords(name)));
}

/** The brand's own words for the rest of a name that starts with the brand ("ya kun coffee" becomes "ya kun kopi"). */
function expandWordAliases(words: string[]): string[] {
  for (const { brand, words: aliases } of BRANDS) {
    const known = nameWords(brand);
    if (!aliases || !known.every((word, i) => words[i] === word)) continue;
    return [...known, ...words.slice(known.length).map((word) => aliases[word] ?? word)];
  }
  return words;
}

/**
 * Every spelling of a name's start that a stored name_key may carry: as said, with the brand written out, and
 * with each of the brand's aliases. A source stored as "GYG Burrito" must still match "Guzman y Gomez burrito".
 */
export function brandSpellings(name: string): string[][] {
  const said = nameWords(name);
  const full = expandBrandAlias(said);
  const spellings = [expandWordAliases(full), full, said];
  for (const { brand, aliases } of BRANDS) {
    const known = nameWords(brand);
    if (!known.every((word, i) => full[i] === word)) continue;
    for (const alias of aliases) spellings.push([...nameWords(alias), ...full.slice(known.length)]);
  }
  const seen = new Set<string>();
  return spellings.filter((words) => !seen.has(words.join(" ")) && seen.add(words.join(" ")));
}

function expandBrandAlias(words: string[]): string[] {
  for (const { brand, aliases } of BRANDS) {
    for (const alias of aliases) {
      const aliasWords = nameWords(alias);
      if (aliasWords.every((word, i) => words[i] === word)) return [...nameWords(brand), ...words.slice(aliasWords.length)];
    }
  }
  return words;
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
  const words = matchWords(name);
  if (words.length === 0) return false;
  return [food.fullName, food.product].some((candidate) => wordsPair(words, matchWords(candidate)));
}

/** The brand's words at the start of a stored name: a known brand, else what comes before the product name. Empty when it has none. */
function brandOf(fullWords: string[], productWords: string[]): string[] {
  for (const { brand } of BRANDS) {
    const known = nameWords(brand);
    if (known.every((word, i) => fullWords[i] === word)) return known;
  }
  const brandLength = fullWords.length - productWords.length;
  const endsWithProduct = productWords.every((word, i) => fullWords[brandLength + i] === word);
  return brandLength > 0 && endsWithProduct ? fullWords.slice(0, brandLength) : [];
}

/**
 * For a chain's menu names. When `name` starts with the brand of the stored Food and its remaining words
 * are all words of the Food's product name (each spelled the same apart from a typo, singular or plural),
 * returns the product's words, else null. Never true across brands, nor for a name that is only the brand.
 * Says nothing about whether another product qualifies too; the caller decides that.
 */
export function subNameMatch(name: string, food: { fullName: string; product: string }): { productWords: string[] } | null {
  const words = matchWords(name);
  const full = matchWords(food.fullName);
  const brand = brandOf(full, matchWords(food.product));
  if (brand.length === 0 || words.length <= brand.length) return null;
  if (!brand.every((word, i) => isSameWord(word, words[i]!))) return null;
  const productWords = full.slice(brand.length);
  return wordsWithin(words.slice(brand.length), productWords) ? { productWords } : null;
}

/** Whether every word of `a` pairs with its own, different word of `b`. */
function wordsWithin(a: string[], b: string[]): boolean {
  if (a.length === 0) return true;
  const [word, ...rest] = a;
  return b.some((other, i) => (isSameWord(word!, other) || isSameWord(singular(word!), singular(other))) && wordsWithin(rest, b.toSpliced(i, 1)));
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
export function isSameWord(a: string, b: string): boolean {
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
