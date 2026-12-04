import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import { TARGET_HOW_TO, targetSet } from "./replies.ts";
import { saveTarget, type Target } from "./target-store.ts";
import { ensureUser } from "./users.ts";

/**
 * Whether a message asks to set a Target: the /target command; plain language
 * that mentions a Target and gives an amount, e.g. "set my target to 160p 250c 70f";
 * or a message that is nothing but a full Target, e.g. "160p 250c 70f".
 */
export function isTargetRequest(text: string): boolean {
  if (TARGET_COMMAND.test(text)) return true;
  if (MENTIONS_TARGET.test(text)) return readAmounts(text).length > 0;
  return parseTarget(text, { strict: true }) !== null;
}

/** Sets the User's Target from today on, or explains how to when the message can't be read. */
export async function setTarget(
  deps: { db: Db },
  request: { userId: number; text: string; now: Date },
): Promise<Reply[]> {
  const isCommand = TARGET_COMMAND.test(request.text);
  const body = request.text.replace(TARGET_COMMAND, "");
  // Plain language may wrap the amounts in other words; a command or a bare Target may not.
  const target = parseTarget(body, { strict: isCommand || !MENTIONS_TARGET.test(body) });
  if (!target) return [{ text: TARGET_HOW_TO }];

  const user = await ensureUser(deps.db, request.userId);
  const day = dayOf(request.now, user.timeZone);
  await saveTarget(deps.db, { userId: user.id, day, target, setAt: request.now });
  return [{ text: targetSet(day, target) }];
}

const TARGET_COMMAND = /^\/target(@\w+)?(?=\s|$)/i;
const MENTIONS_TARGET = /\btargets?\b/i;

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
/** What may sit between amounts in a command or a bare Target. */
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
 * When `strict`, nothing but amounts and separators may appear.
 */
function parseTarget(text: string, options: { strict: boolean }): Target | null {
  if (options.strict && !SEPARATORS.test(text.replace(AMOUNT, " "))) return null;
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
