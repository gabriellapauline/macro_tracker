import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import { TARGET_HOW_TO, targetSet } from "./replies.ts";
import { saveTarget, type Target } from "./target-store.ts";
import { ensureUser } from "./users.ts";

/**
 * Whether a message asks to set a Target: the /target command, or plain
 * language such as "set my target to 160p 250c 70f" or "my target is …".
 * A message that only mentions a Target in passing, or only lists Macros, is a Meal.
 */
export function isTargetRequest(text: string): boolean {
  return TARGET_COMMAND.test(text) || plainLanguageAmounts(text) !== null;
}

/** Sets the User's Target from today on, or explains how to when the message can't be read. */
export async function setTarget(
  deps: { db: Db },
  request: { userId: number; text: string; now: Date },
): Promise<Reply[]> {
  const amounts = TARGET_COMMAND.test(request.text)
    ? request.text.replace(TARGET_COMMAND, "")
    : plainLanguageAmounts(request.text);
  const target = amounts === null ? null : parseTarget(amounts);
  if (!target) return [{ text: TARGET_HOW_TO }];

  const user = await ensureUser(deps.db, request.userId);
  const day = dayOf(request.now, user.timeZone);
  await saveTarget(deps.db, { userId: user.id, day, target, setAt: request.now });
  return [{ text: targetSet(day, target) }];
}

const TARGET_COMMAND = /^\s*\/target(@\w+)?(?=\s|$)/i;

/**
 * The whole of what comes before the amounts in a plain-language Target
 * request: "set my target to", "Set a target of", "change my daily target to",
 * "my macro target is", "set my target for today to", "new targets:".
 * "Target" needs a verb or "my", "the" or "new" before it, so a snack from the
 * Target store ("Target 30p 5c 2f") is a Meal. Anything else, such as
 * "Lunch was" or "to hit my target I had", makes the message a Meal too.
 */
const REQUEST_LEAD =
  /^\s*(?:please\s+)?(?:(?:set|change|update|make)\s+(?:(?:my|a|the)\s+)?|(?:my|the)\s+|(?=new\s))(?:new\s+)?(?:daily\s+)?(?:macros?\s+)?targets?(?:\s+for\s+(?:today|every\s+day|each\s+day))?\s*(?:(?:to|of|is|are|as)\s+|[:=]\s*)?$/i;

/** The whole of what comes after the amounts when they come first: "is my new target", "are my targets." */
const REQUEST_TAIL = /^\s*(?:is|are|as)\s+(?:my|the)\s+(?:new\s+)?(?:daily\s+)?(?:macros?\s+)?targets?\s*[.!]*\s*$/i;

/** The amounts of a plain-language Target request; null when the message isn't one. */
function plainLanguageAmounts(text: string): string | null {
  const amounts = [...text.matchAll(AMOUNT)];
  const first = amounts[0];
  const last = amounts.at(-1);
  if (!first || !last) return null;
  if (REQUEST_LEAD.test(text.slice(0, first.index))) return text.slice(first.index);
  const lastEnd = last.index + last[0].length;
  if (text.slice(0, first.index).trim() === "" && REQUEST_TAIL.test(text.slice(lastEnd))) {
    return text.slice(0, lastEnd);
  }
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
/**
 * One amount: "160p", "160 g protein", "2200 kcal", "protein 160", "protein: 160g"
 * or "calories 2200". Grams go only with a Macro, and kcal only with Calories.
 */
const AMOUNT = new RegExp(
  [
    String.raw`\b${NUMBER}\s*(?:g\s*)?${MACRO_LETTER_OR_WORD}\b`,
    String.raw`\b${NUMBER}\s*${CALORIE_WORD}\b`,
    String.raw`\b${MACRO_WORD}\s*[:=]?\s*${NUMBER}(?:\s*g)?\b`,
    String.raw`\b${CALORIE_WORD}\s*[:=]?\s*${NUMBER}(?:\s*(?:kcals?|cals?))?\b`,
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
function parseTarget(text: string): Target | null {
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
