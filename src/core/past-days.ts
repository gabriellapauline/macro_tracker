/** A Meal description with any mention of a past Day taken out. */
export type PastDayMention =
  | {
      /** What is left to send to the model. */
      text: string;
      /** 0 for today, 1 for yesterday, 2 for the day before yesterday. */
      daysAgo: number;
    }
  /** The message names two different Days, so no single Day is right. */
  | { severalDays: true };

const PUNCTUATION = String.raw`[\s,.:;!?()\[\]"'“”‘’-]*`;
const MEAL = String.raw`(?:breakfast|brunch|lunch|dinner|supper)`;
// "yesterday-ish" is another word, and so is "yesterday's" unless a meal name
// follows: "yesterday's leftover pizza" was eaten today, "yesterday's dinner"
// wasn't. A time of day, meal name or clock time may follow: "2 eggs yesterday
// afternoon", "pizza yesterday for dinner", "2 eggs yesterday at 10pm".
const PHRASE =
  String.raw`(?:on\s+|for\s+)?((?:the\s+)?day\s+before\s+yesterday|yesterday)(?:(?![-'’]\w)\b|['’]s(?=\s+${MEAL}\b))` +
  String.raw`(?:\s+(?:morning|afternoon|evening|night|(?:for\s+|at\s+)?${MEAL}|at\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)\b)?`;
// Only at the start or the end of the message counts: "yesterday I had…",
// "…2 eggs yesterday". In the middle it rarely says when the Meal was eaten.
const AT_START = new RegExp(String.raw`^${PUNCTUATION}${PHRASE}${PUNCTUATION}`, "i");
// "…same as yesterday", "…like on yesterday", "…from the day before yesterday"
// compare with an earlier Day instead. "before" stops "the day before
// yesterday" from being read as plain "yesterday".
const AT_END = new RegExp(
  String.raw`${PUNCTUATION}(?<!\b(?:as|than|like|since|from|until|till|not|before)\s+(?:(?:on|for)\s+)?(?:the\s+)?)${PHRASE}${PUNCTUATION}$`,
  "i",
);
// Anywhere in the message, these mean the Meal was eaten today
// ("Yesterday was rest day, today 2 eggs"). Next to a past Day, they make it
// unclear which food belongs to which Day.
const SAYS_TODAY = /\b(?:today|tonight|now|this\s+(?:morning|afternoon|evening))\b/i;
// Before a "yesterday" at the end, these usually compare with it
// ("2 eggs, same breakfast as I had yesterday"). "Yesterday: leftovers pizza" is still yesterday.
const COMPARES = /\b(?:same|leftovers?)\b/i;

/**
 * Finds "yesterday" (or "the day before yesterday") in a Meal description,
 * deterministically, so the Day never depends on the model. When in doubt the
 * Meal stays on today; when it names today too, it is refused (severalDays).
 */
export function readPastDay(description: string): PastDayMention {
  const today = { text: description, daysAgo: 0 };
  const start = AT_START.exec(description);
  const end = start || !COMPARES.test(description) ? AT_END.exec(description) : null;
  if (!start && !end) return today;
  if (SAYS_TODAY.test(description)) return { severalDays: true };

  const [startDaysAgo, endDaysAgo] = [start, end].map((match) => match && daysAgoOf(match[1]!));
  if (startDaysAgo && endDaysAgo && startDaysAgo !== endDaysAgo) return { severalDays: true };

  const text = description.replace(AT_START, "").replace(AT_END, "").trim();
  return { text, daysAgo: (startDaysAgo ?? endDaysAgo)! };
}

function daysAgoOf(phrase: string): number {
  return /before/i.test(phrase) ? 2 : 1;
}
