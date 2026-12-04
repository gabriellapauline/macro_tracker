/** A Meal description with any mention of a past Day taken out. */
export type PastDayMention = {
  /** What is left to send to the model. */
  text: string;
  /** 0 for today, 1 for yesterday, 2 for the day before yesterday. */
  daysAgo: number;
};

// "yesterday's" is left alone: "yesterday's leftover pizza" was eaten today.
const NOT_POSSESSIVE = String.raw`(?!['’]s\b)`;
const PHRASES: { pattern: RegExp; daysAgo: number }[] = [
  { pattern: new RegExp(String.raw`\b(?:on\s+)?(?:the\s+)?day\s+before\s+yesterday\b${NOT_POSSESSIVE}`, "i"), daysAgo: 2 },
  { pattern: new RegExp(String.raw`\b(?:for\s+|on\s+)?yesterday\b${NOT_POSSESSIVE}`, "i"), daysAgo: 1 },
];
const EDGE_PUNCTUATION = /^[\s,.:;!-]+|[\s,.:;!-]+$/g;

/**
 * Finds "yesterday" (or "the day before yesterday") in a Meal description,
 * deterministically, so the Day never depends on the model.
 */
export function readPastDay(description: string): PastDayMention {
  for (const { pattern, daysAgo } of PHRASES) {
    if (!pattern.test(description)) continue;
    const text = description.replace(pattern, " ").replace(/\s{2,}/g, " ").replace(EDGE_PUNCTUATION, "");
    return { text, daysAgo };
  }
  return { text: description, daysAgo: 0 };
}
