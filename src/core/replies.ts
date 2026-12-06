import { dayOf } from "./days.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { Macros, Nutrition } from "./nutrition.ts";

/** Everything the bot says to a User lives here, so wording changes stay in one file. */

/** Telegram rejects messages longer than this. */
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

export const COMMAND_HINT = 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.';
export const NO_FOOD_FOUND = 'I couldn\'t find any food in that. Tell me what you ate, e.g. "2 eggs and toast".';
export const NO_FOOD_IN_PHOTO =
  'I couldn\'t see any food in that photo. Send a photo of your food, or tell me what you ate, e.g. "2 eggs and toast".';
export const ALBUM_FIRST_PHOTO_ONLY =
  "I only looked at the first photo of that album. To log more food, send it in its own message.";
export const IMPLAUSIBLE_NUTRITION =
  "I couldn't work out the nutrition for that, so I didn't log it. Please try describing it differently.";
export const TOO_MANY_FOODS =
  "That's too many foods for one message, so I didn't log it. Please send it as a few smaller messages.";

export const TARGET_HOW_TO =
  "To set your Target, give protein, carbohydrate and fat in grams, and Calories if you like, e.g. /target 160p 250c 70f or /target 160p 250c 70f 2200 kcal.";

/** The User has made all of today's model calls; they come back at their midnight. */
export function modelLimitReached(limit: number, timeZone: string): string {
  if (limit === 0) return "AI requests are turned off, so I couldn't handle that message.";
  return (
    `You've used all ${limit} of today's AI requests, so I couldn't handle that message. ` +
    `They reset at midnight (00:00 ${timeZoneName(timeZone)} time).`
  );
}

export const SEVERAL_DAYS = "That mentions more than one Day. Please send each Day's Meal as its own message.";

/** A Meal logged to an earlier Day than today. */
export type PastDay = { day: string; daysAgo: number };

/** The "Logged:" block listing each Food Entry of a Meal, naming the Day when it isn't today. */
export function loggedFoodEntries(foodEntries: FoodEntry[], pastDay?: PastDay): string {
  return [
    pastDay ? `Logged to ${daysAgoName(pastDay.daysAgo)}, ${formatDay(pastDay.day)}:` : "Logged:",
    ...foodEntries.map(
      (entry) =>
        `• ${entry.name} (${entry.quantity}): ${formatNutrition(entry)} (estimate${entry.assumption ? `, ${entry.assumption}` : ""})`,
    ),
  ].join("\n");
}

export function dayTotalLine(total: Nutrition, pastDay?: PastDay): string {
  return `Day total${pastDay ? ` (${formatDay(pastDay.day)})` : ""}: ${formatNutrition(total)}`;
}

function daysAgoName(daysAgo: number): string {
  return daysAgo === 1 ? "yesterday" : daysAgo === 2 ? "the day before yesterday" : `${daysAgo} days ago`;
}

/**
 * What is left of the Day's Target; negative once the User has eaten more than it.
 * Worked out from the rounded figures, so the Day total and Budget shown add up to the Target.
 */
export function budgetLine(target: Nutrition, total: Nutrition): string {
  const left = (key: keyof Nutrition) => Math.round(target[key]) - Math.round(total[key]);
  return `Budget: ${formatNutrition({
    protein: left("protein"),
    carbohydrate: left("carbohydrate"),
    fat: left("fat"),
    calories: left("calories"),
  })}`;
}

export function targetSet(day: string, target: Nutrition): string {
  return `Target set from today (${day}): ${formatNutrition(target)}. Earlier Days are unchanged.`;
}

/** e.g. "30p 80c 20f · 620 kcal" */
export function formatNutrition(n: Nutrition): string {
  return `${formatMacros(n)} · ${Math.round(n.calories)} kcal`;
}

function formatMacros(m: Macros): string {
  return `${Math.round(m.protein)}p ${Math.round(m.carbohydrate)}c ${Math.round(m.fat)}f`;
}

const TIME_ZONE_HOW_TO = 'send /timezone with a city, e.g. "/timezone London", or share your location.';

export function timeZoneSet(timeZone: string, now: Date): string {
  return `Your time zone is now ${timeZoneName(timeZone)}. ${localTime(timeZone, now)}`;
}

export function currentTimeZone(timeZone: string, now: Date): string {
  return `Your time zone is ${timeZoneName(timeZone)}. ${localTime(timeZone, now)}\nTo change it, ${TIME_ZONE_HOW_TO}`;
}

/** Etc/GMT zones (set from a location at sea) read backwards: Etc/GMT-9 is UTC+9, so show that. */
function timeZoneName(timeZone: string): string {
  const offset = /^Etc\/GMT([+-])(\d+)$/.exec(timeZone);
  return offset ? `UTC${offset[1] === "+" ? "-" : "+"}${offset[2]}` : timeZone;
}

export function unknownTimeZone(query: string): string {
  // Echo only the start of it: Telegram refuses replies over 4096 characters.
  const characters = Array.from(query);
  const shown = characters.length > 50 ? `${characters.slice(0, 50).join("")}…` : query;
  return `I couldn't find a time zone for "${shown}". Try the nearest big city, e.g. "/timezone London", or share your location.`;
}

export const LOCATION_NOT_SHARED_ONCE =
  'To set your time zone from a location, share your current location once (not live), or send /timezone with a city, e.g. "/timezone London".';

export const LOCATION_WITHOUT_TIME_ZONE =
  'I couldn\'t work out a time zone from that location. Send /timezone with a city instead, e.g. "/timezone London".';

/** e.g. "It's 14:05 on Fri 4 Dec there." */
function localTime(timeZone: string, now: Date): string {
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `It's ${time.format(now)} on ${formatDay(dayOf(now, timeZone))} there.`;
}

/** A Day (YYYY-MM-DD) as Users read it, e.g. "Fri 4 Dec". */
export function formatDay(day: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(
    new Date(`${day}T00:00:00Z`),
  );
}
