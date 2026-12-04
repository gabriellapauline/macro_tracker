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
// "…2 eggs yesterday". In the middle it rarely says when the Meal was eaten.
// "Yesterday's" is never a past Day: "yesterday's leftover pizza" was eaten today.
const AT_START = new RegExp(String.raw`^${PUNCTUATION}${PHRASE}${PUNCTUATION}`, "i");
// "…same as yesterday", "…like on yesterday", "…from the day before yesterday"
// compare with an earlier Day instead. "before" stops "the day before
// yesterday" from being read as plain "yesterday".
const AT_END = new RegExp(
  String.raw`${PUNCTUATION}(?<!\b(?:as|than|like|since|from|until|till|not|before)\s+(?:(?:on|for)\s+)?(?:the\s+)?)${PHRASE}${PUNCTUATION}$`,
  "i",
);
// Anywhere in the message, these mean the Meal wasn't eaten on the past Day
// ("Yesterday was rest day, today 2 eggs"; "same breakfast as I had yesterday").
const NOT_A_PAST_MEAL = /\b(?:today|tonight|this\s+(?:morning|afternoon|evening)|same|leftovers?)\b/i;

/**
 * Finds "yesterday" (or "the day before yesterday") in a Meal description,
 * deterministically, so the Day never depends on the model. When in doubt the
 * Meal stays on today; the reply always names the Day it was logged to.
 */
export function readPastDay(description: string): PastDayMention {
  const today = { text: description, daysAgo: 0 };
  const match = AT_START.exec(description) ?? AT_END.exec(description);
  if (!match || NOT_A_PAST_MEAL.test(description)) return today;

  const text = description.replace(AT_START, "").replace(AT_END, "").trim();
  return { text, daysAgo: /before/i.test(match[1]!) ? 2 : 1 };
}
