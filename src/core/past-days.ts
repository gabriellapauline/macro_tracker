/** A Meal description with any mention of a past Day taken out. */
export type PastDayMention = {
  /** What is left to send to the model. */
  text: string;
  /** 0 for today, 1 for yesterday, 2 for the day before yesterday. */
  daysAgo: number;
};

const PUNCTUATION = String.raw`[\s,.:;!?-]*`;
const PHRASE = String.raw`(?:on\s+|for\s+)?((?:the\s+)?day\s+before\s+yesterday|yesterday)(?!['’]s\b)\b`;
// Only at the start or the end of the message counts: "yesterday I had…",
// "…2 eggs yesterday". In the middle ("same breakfast as yesterday, 2 eggs")
// it rarely says when the Meal was eaten. "Yesterday's" is never a past Day:
// "yesterday's leftover pizza" was eaten today.
const AT_START = new RegExp(String.raw`^${PUNCTUATION}${PHRASE}${PUNCTUATION}`, "i");
// "…same as yesterday", "…more than yesterday" compare with yesterday instead.
const AT_END = new RegExp(String.raw`${PUNCTUATION}(?<!\b(?:as|than|like|since|from|until|till|not)\s+)${PHRASE}${PUNCTUATION}$`, "i");

/**
 * Finds "yesterday" (or "the day before yesterday") in a Meal description,
 * deterministically, so the Day never depends on the model.
 */
export function readPastDay(description: string): PastDayMention {
  const start = AT_START.exec(description);
  const end = AT_END.exec(description);
  if (!start && !end) return { text: description, daysAgo: 0 };

  const phrase = (start ?? end)![1]!;
  const text = description.replace(AT_START, "").replace(AT_END, "").trim();
  return { text, daysAgo: /before/i.test(phrase) ? 2 : 1 };
}
