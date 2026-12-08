import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import { TARGET_FROM_PRESETS } from "./preset-replies.ts";
import { TARGET_HOW_TO, targetSet } from "./replies.ts";
import { presetTargetOn } from "./preset-store.ts";
import { saveTarget, type Target } from "./target-store.ts";
import { ensureUser } from "./users.ts";

/**
 * Whether a message asks to set a Target: the /target command, or plain
 * language such as "set my target to 160p 250c 70f" or "my target is …", or
 * a message of nothing but amounts ("160p 250c 70f", or a mistyped "160p 250c",
 * which gets the how-to).
 * A message that only mentions a Target in passing is a Meal.
 */
export function isTargetRequest(text: string): boolean {
  if (TARGET_COMMAND.test(text)) return true;
  const request = plainLanguageRequest(text);
  if (!request) return false;
  // "Set my target to …" is a request even when unreadable, so the User learns how to write it.
  // "my Target 20g protein bar" counts only when it reads as a full Target; otherwise it's a Meal.
  return request.explicit || parseTarget(request.amounts) !== null;
}

/** Sets the User's Target from today on, or explains how to when the message can't be read. */
export async function setTarget(
  deps: { db: Db },
  request: { userId: number; text: string; now: Date },
): Promise<Reply[]> {
  const amounts = TARGET_COMMAND.test(request.text)
    ? request.text.replace(TARGET_COMMAND, "")
    : (plainLanguageRequest(request.text)?.amounts ?? null);
  const target = amounts === null ? null : parseTarget(amounts);
  if (!target) return [{ text: TARGET_HOW_TO }];

  const user = await ensureUser(deps.db, request.userId);
  const day = dayOf(request.now, user.timeZone);
  // A preset decides the Day's Target; a plain Target would be hidden behind it.
  if (await presetTargetOn(deps.db, user.id, day)) return [{ text: TARGET_FROM_PRESETS }];
  await saveTarget(deps.db, { userId: user.id, day, target, setAt: request.now });
  return [{ text: targetSet(day, target) }];
}

const TARGET_COMMAND = /^\s*\/target(@\w+)?(?=\s|$)/i;

/** "my daily macro target for today", the Target as named in a request (after any "my", "the" or "a"). */
const TARGET_NOUN = String.raw`(?:new\s+)?(?:daily\s+)?(?:macros?\s+)?targets?\b(?:\s+for\s+(?:today|every\s+day|each\s+day))?`;
/** What joins the Target to its amounts: "to", "to be", "of", "is", "is:", ":" or nothing. */
const CONNECTOR = String.raw`\s*(?:(?:to(?:\s+be)?|of|is|are|as)\b\s*[:=]?\s*|[:=]\s*)?`;

/**
 * The whole of what comes before the amounts, with a verb: "set my target to",
 * "Can you set my target to", "Set a target of", "change my daily target to be".
 * Such a message is always a Target request.
 */
const VERB_LEAD = new RegExp(
  String.raw`^\s*(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:please\s+)?(?:set|change|update|make)\s+(?:(?:my|a|the)\s+)?${TARGET_NOUN}${CONNECTOR}$`,
  "i",
);

/**
 * The whole of what comes before the amounts, without a verb: "my target is",
 * "my new target:", "I want my target to be", "new targets:". "Target" needs
 * "my", "the" or "new" before it, so a snack from the Target store
 * ("Target 30p 5c 2f") is a Meal.
 */
const NOUN_LEAD = new RegExp(
  String.raw`^\s*(?:I\s+want\s+)?(?:(?:my|the)\s+|(?=new\s))${TARGET_NOUN}${CONNECTOR}$`,
  "i",
);

/** The whole of what comes after the amounts when they come first: "is my new target", "are my targets." */
const REQUEST_TAIL = /^\s*(?:is|are|as)\s+(?:my|the)\s+(?:new\s+)?(?:daily\s+)?(?:macros?\s+)?targets?\s*[.!]*\s*$/i;

/**
 * The amounts of a plain-language Target request, and whether it was asked for
 * with a verb; null when the words around the amounts don't ask for a Target.
 * Anything else, such as "Lunch was" or "to hit my target I had", makes the message a Meal.
 */
function plainLanguageRequest(text: string): { amounts: string; explicit: boolean } | null {
  const amounts = [...text.matchAll(AMOUNT)];
  const first = amounts[0];
  const last = amounts.at(-1);
  if (!first || !last) return null;
  const lead = text.slice(0, first.index);
  if (VERB_LEAD.test(lead)) return { amounts: text.slice(first.index), explicit: true };
  if (NOUN_LEAD.test(lead)) return { amounts: text.slice(first.index), explicit: false };
  const lastEnd = last.index + last[0].length;
  if (lead.trim() === "" && REQUEST_TAIL.test(text.slice(lastEnd))) {
    return { amounts: text.slice(0, lastEnd), explicit: false };
  }
  // A message of nothing but amounts ("160p 250c 70f", optionally with kcal) asks for a Target:
  // Users don't send a Meal as raw Macros. Explicit, so a mistyped one gets the how-to.
  if (SEPARATORS.test(text.replace(AMOUNT, " "))) return { amounts: text, explicit: true };
  return null;
}

type Part = keyof Target;

const UNITS: Record<string, Part> = {
  p: "protein",
  protein: "protein",
  c: "carbohydrate",
  carb: "carbohydrate",
  carbs: "carbohydrate",
  carbohydrate: "carbohydrate",
  carbohydrates: "carbohydrate",
  f: "fat",
  fat: "fat",
  fats: "fat",
  kcal: "calories",
  kcals: "calories",
  cal: "calories",
  cals: "calories",
  calorie: "calories",
  calories: "calories",
};

/** Largest amounts accepted, to catch typos such as "1600p". */
const MAX: Record<Part, number> = { protein: 1000, carbohydrate: 1000, fat: 1000, calories: 20000 };

/** "2,200", "160" or "72.5". At most 2 decimals, so "2.200" (a dot as thousands separator) is refused, not read as 2.2. */
const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)`;
const MACRO_WORD = String.raw`(protein|carbs?|carbohydrates?|fats?)`;
const MACRO_LETTER_OR_WORD = String.raw`(p|c|f|protein|carbs?|carbohydrates?|fats?)`;
const CALORIE_WORD = String.raw`(kcals?|cals?|calories|calorie)`;
const GRAMS = String.raw`(?:g|grams?)`;
/** A number starts at neither a digit, "." nor ",", so ".5f" is unreadable rather than 5 g. */
const NUMBER_START = String.raw`(?<![\d.,])`;
/** A unit isn't followed by a letter; a number isn't followed by more of a number. */
const UNIT_END = String.raw`(?![a-z])`;
const NUMBER_END = String.raw`(?![a-z]|\.?\d)`;
/**
 * One amount: "160p", "160 g protein", "160 grams of protein", "2200 kcal",
 * "protein 160", "protein: 160g" or "calories 2200". Grams go only with a
 * Macro, and kcal only with Calories. Amounts may run together: "160p250c70f".
 */
const AMOUNT = new RegExp(
  [
    String.raw`${NUMBER_START}${NUMBER}\s*(?:${GRAMS}(?:\s+of)?\s*)?${MACRO_LETTER_OR_WORD}${UNIT_END}`,
    String.raw`${NUMBER_START}${NUMBER}\s*${CALORIE_WORD}${UNIT_END}`,
    String.raw`\b${MACRO_WORD}\s*[:=]?\s*${NUMBER}(?:\s*${GRAMS})?${NUMBER_END}`,
    String.raw`\b${CALORIE_WORD}\s*[:=]?\s*${NUMBER}(?:\s*(?:kcals?|cals?))?${NUMBER_END}`,
  ].join("|"),
  "gi",
);
/**
 * All that may sit between amounts, plus closing punctuation. Anything else,
 * such as a minus sign or another word, makes the Target unreadable.
 */
const SEPARATORS = /^(?:[\s,;/+&.!]|\band\b)*$/i;

type Amount = { part: Part; value: number };

function readAmounts(text: string): Amount[] {
  return [...text.matchAll(AMOUNT)].map((m) => {
    // Each alternative of AMOUNT captures a number and a unit; group order differs between them.
    const [number, unit] =
      m[1] !== undefined ? [m[1], m[2]!]
      : m[3] !== undefined ? [m[3], m[4]!]
      : m[5] !== undefined ? [m[6]!, m[5]]
      : [m[8]!, m[7]!];
    return { part: UNITS[unit.toLowerCase()]!, value: Number(number.replaceAll(",", "")) };
  });
}

/**
 * Reads a Target from text, deterministically. Protein, carbohydrate and fat
 * must each be given once; Calories are optional and default to 4/4/9, and a
 * Target under 1 kcal (shown as 0 kcal) is refused. Nothing but amounts and
 * separators may appear.
 */
export function parseTarget(text: string): Target | null {
  if (!SEPARATORS.test(text.replace(AMOUNT, " "))) return null;
  const found: Partial<Target> = {};
  for (const { part, value } of readAmounts(text)) {
    if (found[part] !== undefined || !Number.isFinite(value) || value > MAX[part]) return null;
    found[part] = value;
  }
  const { protein, carbohydrate, fat, calories } = found;
  if (protein === undefined || carbohydrate === undefined || fat === undefined) return null;
  const macros = { protein, carbohydrate, fat };
  const target = { ...macros, calories: calories ?? caloriesFromMacros(macros) };
  return target.calories >= 1 ? target : null;
}
