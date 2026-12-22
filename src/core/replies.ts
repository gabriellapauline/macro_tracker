import { siteName } from "./unofficial-sources.ts";
import { DEFAULT_TIME_ZONE, dayOf } from "./days.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { Macros, Nutrition } from "./nutrition.ts";
import { safeUrl } from "./sanitize.ts";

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

/**
 * The "Logged:" block listing each Food Entry of a Meal, naming the Day when it isn't today.
 * Label photos are cited by the date they were sent in the User's time zone.
 */
export function loggedFoodEntries(foodEntries: FoodEntry[], pastDay?: PastDay, timeZone = DEFAULT_TIME_ZONE): string {
  return [
    pastDay ? `Logged to ${daysAgoName(pastDay.daysAgo)}, ${formatDay(pastDay.day)}:` : "Logged:",
    ...foodEntries.map((entry) => foodEntryLine(entry, timeZone)),
  ].join("\n");
}

/** One Food Entry as a bullet: its Nutrition Facts and where they come from. */
export function foodEntryLine(entry: FoodEntry, timeZone = DEFAULT_TIME_ZONE): string {
  return `• ${entry.name} (${entry.quantity}): ${formatNutrition(entry)} (${provenance(entry, timeZone)}${entry.assumption ? `, ${entry.assumption}` : ""})`;
}

/** "your Nutrition Correction, Fri 4 Dec" for a Food Entry backed by the User's own correction, else null. */
function correctionCitation(entry: FoodEntry, timeZone: string): string | null {
  return entry.nutritionCorrection
    ? `your Nutrition Correction, ${formatDay(dayOf(entry.nutritionCorrection.correctedAt, timeZone))}`
    : null;
}

/** "🏷️ label photo, Fri 4 Dec · 1 serving = 40 g" for a Food Entry backed by a label photo, else null. */
function labelPhotoCitation(entry: FoodEntry, timeZone: string): string | null {
  const photoDate = entry.officialSource?.kind === "label_photo" ? entry.officialSource.retrievedAt : entry.labelPhotoAt;
  if (!photoDate) return null;
  const serving = entry.servingSize ? ` · 1 serving = ${entry.servingSize.amount} ${entry.servingSize.unit}` : "";
  return `🏷️ label photo, ${formatDay(dayOf(photoDate, timeZone))}${serving}${onlyYouNote(entry)}`;
}

/** " · 🔒 only you, until confirmed" for a source that only its contributor may use, else "". */
function onlyYouNote(entry: FoodEntry): string {
  const state = entry.officialSource?.onlyYou;
  if (!state) return "";
  return state === "reported" ? " · 🔒 only you, until the owner reviews it" : " · 🔒 only you, until confirmed";
}

/** ➕ A forgotten Food added to the Meal by an Edit: its Macros, Calories and where they come from. */
export function foodEntryAdded(entry: FoodEntry, timeZone = DEFAULT_TIME_ZONE): string {
  return `➕ ${entry.name} · ${formatNutrition(entry)} · ${provenance(entry, timeZone)}${entry.assumption ? ` · ${entry.assumption}` : ""}`;
}

/** What an Estimate is called wherever a number's origin is shown. */
const ESTIMATE_LABEL = "⚠️ Estimate: no source found";

/** "🌐 fatsecret.com (unofficial) · https://…" for a third-party site's facts: the site, and the link to check it. */
function unofficialLabel(url: string | null): string {
  const link = safeUrl(url);
  const site = siteName(link);
  return link && site ? `🌐 ${site} (unofficial) · ${link}` : "🌐 unofficial source (link not shown)";
}

/** Links the Official Source backing a Food Entry, cites its label photo and date, or marks it as an Estimate. */
function provenance(entry: FoodEntry, timeZone: string): string {
  const photo = labelPhotoCitation(entry, timeZone) ?? correctionCitation(entry, timeZone);
  if (photo) return photo;
  if (!entry.officialSource) return ESTIMATE_LABEL;
  if (entry.officialSource.kind === "unofficial") return `${unofficialLabel(entry.officialSource.url)}${onlyYouNote(entry)}`;
  // Only https links are shown; an older source with any other kind of link keeps its place but not its link.
  const link = safeUrl(entry.officialSource.url);
  return `${link ? `source: ${link}` : "source: Official Source (link not shown)"}${onlyYouNote(entry)}`;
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

// Label photos

export const LABEL_NAME_PROMPT = [
  "🏷️ I read the label, but not the product's name.",
  '• Reply with the name, e.g. "Quest protein bar"',
  "• Or tap below to use the label for this food only",
].join("\n");
export const LABEL_NAME_TOO_LONG = "🏷️ That's too long for a name. Reply with just the product's name, or tap below.";
export const LABEL_CANT_SCALE =
  "🏷️ That label doesn't say how much one serving weighs, so I can't scale it to the amount you logged. I left the food as it was. Tap Edit to try again with the portion as a count, e.g. \"2 bars\".";
export const LABEL_NOT_WAITING = "🏷️ There's no label waiting for a name, so nothing changed.";
export const LABEL_SKIP_BUTTON_TEXT = "🙈 Don't name it";
export const LABEL_SKIP_BUTTON_DATA = "label:skip";

// Editing a Food Entry

export function editButtonLabel(foodEntryName: string): string {
  return `Edit ${foodEntryName}`;
}

export function editPrompt(entry: { name: string; quantity: string }): string {
  return [
    `What should I change in ${entry.name} (${entry.quantity})?`,
    'Send a new portion, like "300g", "2 plates" or "half".',
    'Or send "delete" to remove it, or "delete the whole meal".',
  ].join("\n");
}

export const FOOD_ENTRY_NOT_FOUND = "I couldn't find that food. It may have been deleted already.";
export const EDIT_CANCELLED = "OK, nothing changed.";
export const EDIT_ALREADY_MADE = "I already made that change, so nothing changed this time.";
export const EDIT_EXPIRED = "That edit has expired, so nothing changed. Tap Edit again to change the food.";
export const TAP_EDIT_FIRST = "To change or delete a logged food, tap Edit under it first.";

/** The kinds of change an Edit can ask for that the bot recognises but doesn't apply yet, with the label each is named by. */
export const COMING_SOON_KINDS = {
  food: "🔄 Food Correction",
} as const;

/** An Edit asked for a kind of change that isn't built yet: nothing was changed. */
export function editComingSoon(kinds: string[]): string {
  return [
    "🚧 Coming soon, so I changed nothing:",
    ...[...new Set(kinds)].map((kind) => `• ${Object.hasOwn(COMING_SOON_KINDS, kind) ? COMING_SOON_KINDS[kind as keyof typeof COMING_SOON_KINDS] : kind}`),
  ].join("\n");
}

/** An Edit can't be applied because of one of its parts, so none of it was: names the part and why. */
export function editFailed(part: string, reason: string): string {
  return [`🚫 ${shorten(part, 40)} failed, so nothing changed`, `• ${shorten(reason, 100)}`, "• Tap Edit to try again, fixing that part"].join("\n");
}

/** 🔄 A Food Correction: the Food Entry named `from` is now these Foods, with their numbers and sources. */
export function foodCorrected(from: string, foodEntries: FoodEntry[], timeZone = DEFAULT_TIME_ZONE): string {
  const [only] = foodEntries;
  if (foodEntries.length === 1 && only) return `🔄 ${from} → ${foodEntryLine(only, timeZone).replace(/^• /, "")}`;
  return [`🔄 ${from} → ${foodEntries.map((e) => e.name).join(" + ")}`, ...foodEntries.map((e) => foodEntryLine(e, timeZone))].join("\n");
}

export function portionUpdated(entry: { name: string; quantity: string } & Nutrition): string {
  return `⚖️ Updated the portion of ${entry.name} to ${entry.quantity}: ${formatNutrition(entry)}`;
}

export function portionNotUnderstood(foodEntryName: string): string {
  return `I couldn't work out a new portion from that, so I left ${foodEntryName} as it was. Tap Edit to try again, e.g. "300g" or "half". If you meant to log a new meal, send it again.`;
}

export function foodNotUnderstood(foodEntryName: string): string {
  return `I couldn't work out which food that was, so I left ${foodEntryName} as it was. Tap Edit to try again, e.g. "it was tofu, not paneer", or one change at a time.`;
}

export function nutritionNotUnderstood(foodEntryName: string): string {
  return `I couldn't work out the nutrition from that, so I left ${foodEntryName} as it was. Tap Edit to try again, e.g. "30g protein" or "250 kcal".`;
}

/** The Food Entry's Nutrition Facts were fixed by the User's own typed correction. */
export function nutritionCorrected(entry: { name: string; quantity: string } & Nutrition, remembered = true): string {
  return [
    `🧪 Nutrition Correction saved for ${entry.name} (${entry.quantity})`,
    `• Now: ${formatNutrition(entry)}`,
    remembered
      ? `• 🔒 Only you: I'll use it whenever you log ${entry.name} again`
      : "• 🙈 This food's name has no words to match on, so this fixes only this entry",
    "• 🔔 A newer Official Source would replace it, and I'd tell you",
  ].join("\n");
}

/** The question when a reply to Edit could be a Portion Correction or a Nutrition Correction. */
export function whichCorrection(
  entry: { name: string; quantity: string },
  portion: { quantity: string },
  facts: Partial<Nutrition>,
  alsoChanging: string[] = [],
): string {
  return [
    `🤔 Did you mean a different portion, or different nutrition for ${entry.name} (${entry.quantity})?`,
    `• ⚖️ Portion: ${portion.quantity}`,
    `• 🧪 Nutrition: ${describeFacts(facts)}`,
    ...(alsoChanging.length > 0 ? ["Nothing changes until you answer. Then I'll also do:", ...alsoChanging.map((label) => `• ${label}`)] : []),
    'Tap one below, or reply "portion" or "nutrition".',
  ].join("\n");
}

function describeFacts(facts: Partial<Nutrition>): string {
  const parts = [
    facts.protein !== undefined && `${formatGrams(facts.protein)} g protein`,
    facts.carbohydrate !== undefined && `${formatGrams(facts.carbohydrate)} g carbohydrate`,
    facts.fat !== undefined && `${formatGrams(facts.fat)} g fat`,
    facts.calories !== undefined && `${formatGrams(facts.calories)} kcal`,
  ];
  return parts.filter(Boolean).join(", ");
}

function formatGrams(n: number): string {
  return String(Number(n.toFixed(1)));
}

export const CORRECTION_PORTION_BUTTON = { text: "⚖️ Portion", data: "nc:portion" };
export const CORRECTION_NUTRITION_BUTTON = { text: "🧪 Nutrition", data: "nc:nutrition" };
export const CORRECTION_NOT_WAITING = "🤔 There's no question waiting about a correction, so nothing changed.";

/** Said once, on the Food Entry an Official Source newer than the User's Nutrition Correction now backs. */
export const NEWER_SOURCE_NOTICE = "🔔 a newer Official Source replaced your Nutrition Correction";

/** A label photo sent as a correction fixed this Food Entry. */
export function labelFixed(entryLine: string, shared: boolean): string {
  return [
    "🏷️ Fixed from the label photo:",
    entryLine,
    shared ? "• 📎 Saved as an Official Source for everyone, not just you" : "• 🙈 Used for this food only, since it has no name",
  ].join("\n");
}

export function foodEntryDeleted(entry: { name: string; quantity: string }): string {
  return `🗑️ Deleted ${entry.name} (${entry.quantity}).`;
}

export function mealDeleted(foodEntryNames: string[]): string {
  return `🗑️ Deleted the whole meal: ${foodEntryNames.join(", ")}.`;
}

export function foodNotInMeal(named: string): string {
  return `I couldn't find "${shorten(named)}" in that meal, so nothing changed. Tap Edit on the food you want to change.`;
}

export function severalFoodsMatch(named: string): string {
  return `More than one food in that meal matches "${shorten(named)}", so nothing changed. Tap Edit on the one you want to change.`;
}

/** Keeps the User's own words short when echoing them back, so a reply stays within Telegram's limit. */
export function shorten(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Nutrition questions and other messages

export const LOG_THIS_LABEL = "➕ Log this";
export const ALREADY_LOGGED = "✅ Already logged, so nothing changed.";
export const ANSWER_EXPIRED = "🤷 I couldn't find that answer, so I logged nothing. Ask again or tell me what you ate.";
export const ASK_ABOUT_FEWER_FOODS = "🙈 That's too many foods for one answer. Please ask about a few at a time.";

/** What the bot does, for a message that is neither food nor a question. */
export const OTHER_HINT = [
  "👋 I track your macros. You can:",
  '• 🍳 Tell me what you ate, e.g. "2 eggs and toast"',
  "• 📷 Send a photo of your food",
  '• ❓ Ask about a food, e.g. "how much protein is in tofu?"',
].join("\n");

/** The answer to a nutrition question: each Food's Macros, its source, and that nothing was logged. */
export function answerToQuestion(foodEntries: FoodEntry[], pastDay?: PastDay, timeZone = DEFAULT_TIME_ZONE): string {
  const foods = foodEntries.map((entry) =>
    [
      `🔎 ${entry.name} (${entry.quantity})`,
      `🥩 Protein: ${grams(entry.protein)} g`,
      `🍞 Carbs: ${grams(entry.carbohydrate)} g`,
      `🧈 Fat: ${grams(entry.fat)} g`,
      `🔥 Calories: ${Math.round(entry.calories)} kcal`,
      answerSource(entry, timeZone),
    ].join("\n"),
  );
  const logsTo = pastDay ? ` It will log to ${daysAgoName(pastDay.daysAgo)}, ${formatDay(pastDay.day)}.` : "";
  return [...foods.flatMap((food) => [food, ""]), `📝 Nothing logged. Ate it? Tap below.${logsTo}`].join("\n");
}

/** Where a question's answer comes from: the Official Source's link, its label photo and date, or none. */
function answerSource(entry: FoodEntry, timeZone: string): string {
  const photo = labelPhotoCitation(entry, timeZone);
  if (photo) return `📎 Source: ${photo}`;
  const correction = correctionCitation(entry, timeZone);
  if (correction) return `📎 Source: ${correction}`;
  if (!entry.officialSource) return `📎 Source: ${ESTIMATE_LABEL}`;
  if (entry.officialSource.kind === "unofficial") return `📎 Source: ${unofficialLabel(entry.officialSource.url)}${onlyYouNote(entry)}`;
  const link = safeUrl(entry.officialSource.url);
  return `${link ? `📎 Source: ${link}` : "📎 Source: Official Source (link not shown)"}${onlyYouNote(entry)}`;
}

/** Whole grams, or one decimal for small amounts such as 0.4 g. */
function grams(amount: number): number {
  return Number(amount.toFixed(amount < 10 ? 1 : 0));
}

// Invite-only access

export const INVITE_ONLY = "🔒 This bot is invite-only. Ask the owner for an invite code.";
export const INVITE_REFUSED =
  "🎟️ That invite code didn't work.\n• It may be mistyped, already used or expired\n• Ask the owner for a new one";
export const WELCOME = `🎉 You're in!\n• ${COMMAND_HINT}`;

/** The owner's new invite code, and the Day (UTC) until which it works. */
export function inviteCreated(code: string, lastDay: string, validDays: number): string {
  return `🎟️ ${code}\n• Valid for ${validDays} days, until ${formatDay(lastDay)}\n• Works once, for one person\n• They send it to me, or /start ${code}`;
}

/** Every User's model calls are stopped because the day's total is used up. */
export function globalModelLimitReached(limit: number): string {
  if (limit === 0) return "AI requests are turned off, so I couldn't handle that message.";
  return "🚦 The bot has used all of today's AI requests across everyone, so I couldn't handle that message.\n• They reset at midnight UTC";
}

/** US dollars for a reply, from millionths: at least 2 decimals, more only where there is something to show ($0.10, $0.031). */
export function formatUsd(micros: number): string {
  const trimmed = (micros / 1_000_000).toFixed(6).replace(/0+$/, "");
  const [whole, decimals = ""] = trimmed.split(".");
  return `$${whole}.${decimals.padEnd(2, "0")}`;
}

/** Sent to a User, once a Day, when a search was skipped because the Anthropic budget is used up. */
export function searchBudgetUsedUp(scope: "user" | "total"): string {
  return scope === "user"
    ? "🔎 Search budget used up today, so this is an Estimate"
    : "🔎 The bot's search budget is used up for today, so this is an Estimate";
}

/** Sent to the owner, once a Day, when the global Anthropic budget is reached. */
export function anthropicBudgetReachedNotice(budgetMicros: number): string {
  return `💵 The global Anthropic budget of ${formatUsd(budgetMicros)} is used up for today.\n• Searches stop for every User until midnight UTC\n• Meals are still logged, with Estimates\n• Raise ANTHROPIC_USD_PER_DAY_TOTAL to allow more`;
}

/** Sent to the owner, once a Day, when the global cap is reached. */
export function globalCapReachedNotice(limit: number): string {
  return `🚦 The global cap of ${limit} AI requests is used up for today.\n• Every User is stopped until midnight UTC\n• Raise MODEL_CALLS_PER_DAY_TOTAL to allow more`;
}

/** Said when a model call failed and its Anthropic fallback was skipped, as the Anthropic budget is used up. */
export const MODEL_BUSY = "⏳ Gemini is busy right now, so I couldn't handle that message.\n• The backup can't take over at the moment\n• Please try again shortly";
