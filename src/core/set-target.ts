import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import { TARGET_HOW_TO, targetSet } from "./replies.ts";
import { saveTarget, type Target } from "./target-store.ts";
import { ensureUser } from "./users.ts";

/**
 * Whether a message asks to set a Target: the /target command, or plain
 * language that starts by saying so, e.g. "set my target to 160p 250c 70f" or
 * "my target is 160p 250c 70f". A message that only mentions a Target in
 * passing, or only lists Macros, is a Meal.
 */
export function isTargetRequest(text: string): boolean {
  return TARGET_COMMAND.test(text) || SET_TARGET_PHRASE.test(text);
}

/** Sets the User's Target from today on, or explains how to when the message can't be read. */
export async function setTarget(
  deps: { db: Db },
  request: { userId: number; text: string; now: Date },
): Promise<Reply[]> {
  const target = parseTarget(request.text.replace(TARGET_COMMAND, "").replace(SET_TARGET_PHRASE, ""));
  if (!target) return [{ text: TARGET_HOW_TO }];

  const user = await ensureUser(deps.db, request.userId);
  const day = dayOf(request.now, user.timeZone);
  await saveTarget(deps.db, { userId: user.id, day, target, setAt: request.now });
  return [{ text: targetSet(day, target) }];
}

const TARGET_COMMAND = /^\/target(@\w+)?(?=\s|$)/i;
/**
 * At the start of a message: a verb and the Target ("set my target to",
 * "change my daily target to"), or the Target followed by "is", "=", ":" or a
 * number ("my new target is", "target:", "target 160p"). "Target granola bar"
 * and "my target was…" don't match.
 */
const SET_TARGET_PHRASE =
  /^\s*(?:(?:please\s+)?(?:set|change|update|make)\s+(?:my\s+)?(?:new\s+)?(?:daily\s+)?target\b\s*(?:to\b|=|:|as\b)?|(?:my\s+)?(?:new\s+)?(?:daily\s+)?target\s*(?:is\b|=|:|(?=\d)))/i;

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
  cal: "calories",
  cals: "calories",
  calorie: "calories",
  calories: "calories",
};

/** Largest amounts accepted, to catch typos such as "1600p". */
const MAX: Record<Part, number> = { protein: 1000, carbohydrate: 1000, fat: 1000, calories: 20000 };

const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)`;
const WORD = String.raw`(protein|carbs?|carbohydrates?|fats?|kcal|cals?|calories|calorie)`;
const LETTER_OR_WORD = String.raw`(p|c|f|protein|carbs?|carbohydrates?|fats?|kcal|cals?|calories|calorie)`;
/** "160p", "160 g protein", "2200 kcal", or "protein 160", "protein: 160g", "calories 2200". */
const AMOUNT = new RegExp(
  String.raw`\b${NUMBER}\s*(?:g\s*)?${LETTER_OR_WORD}\b|\b${WORD}\s*[:=]?\s*${NUMBER}\s*(?:g|kcal)?\b`,
  "gi",
);
/** All that may sit between amounts. Anything else, such as a minus sign, makes the Target unreadable. */
const SEPARATORS = /^(?:[\s,;/+&]|\band\b)*$/i;

type Amount = { part: Part; value: number };

function readAmounts(text: string): Amount[] {
  return [...text.matchAll(AMOUNT)].map((m) => {
    const [number, unit] = m[1] !== undefined ? [m[1], m[2]!] : [m[4]!, m[3]!];
    return { part: UNITS[unit.toLowerCase()]!, value: Number(number.replaceAll(",", "")) };
  });
}

/**
 * Reads a Target from text, deterministically. Protein, carbohydrate and fat
 * must each be given once; Calories are optional and default to 4/4/9.
 * Nothing but amounts and separators may appear.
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
  return { ...macros, calories: calories ?? caloriesFromMacros(macros) };
}
