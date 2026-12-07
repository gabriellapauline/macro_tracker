import type { Db } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import { addDays, dayOf } from "./days.ts";
import { isPlausible, logFoodEntries } from "./log-food-entries.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort } from "./model-port.ts";
import { resolveFoodEntries } from "./official-sources.ts";
import {
  ANSWER_EXPIRED,
  ALREADY_LOGGED,
  answerToQuestion,
  ASK_ABOUT_FEWER_FOODS,
  IMPLAUSIBLE_NUTRITION,
  LOG_THIS_LABEL,
  TELEGRAM_MAX_MESSAGE_LENGTH,
} from "./replies.ts";
import { ensureUser } from "./users.ts";

/** A question is answered from one message, so it can only be about a few Foods. */
const MAX_FOODS_PER_ANSWER = 10;

type Deps = { db: Db; model: ModelPort };

/**
 * Answers a nutrition question about some Foods, citing an Official Source
 * where one backs a Food (the same lookups and searches a Meal uses), and logs
 * nothing. The answer's "Log this" button logs the Foods as a Meal if the User
 * did eat them.
 */
export async function answerQuestion(
  deps: Deps,
  question: { userId: number; estimates: FoodEntryEstimate[]; now: Date; daysAgo: number },
): Promise<Reply[]> {
  if (question.estimates.length > MAX_FOODS_PER_ANSWER) return [{ text: ASK_ABOUT_FEWER_FOODS }];
  // A question states no assumptions; the Foods are whatever the User asked about.
  const foodEntries = await resolveFoodEntries(
    deps,
    question.estimates.map((e) => ({ ...e, assumption: null })),
  );
  if (!foodEntries.every(isPlausible)) return [{ text: IMPLAUSIBLE_NUTRITION }];
  const user = await ensureUser(deps.db, question.userId);
  const { daysAgo } = question;
  const pastDay = daysAgo > 0 ? { day: addDays(dayOf(question.now, user.timeZone), -daysAgo), daysAgo } : undefined;
  const text = answerToQuestion(foodEntries, pastDay);
  if (text.length > TELEGRAM_MAX_MESSAGE_LENGTH) return [{ text: ASK_ABOUT_FEWER_FOODS }];

  const id = await saveAnswer(deps.db, user.id, foodEntries, question);
  return [{ text, buttons: [[logThisButton(id)]] }];
}

/** Handles a tap on "Log this": logs the answered Foods as a Meal, once. Null when the tap isn't one. */
export async function logAnswer(deps: Deps, tap: { userId: number; data: string; now: Date }): Promise<Reply[] | null> {
  // Ids are bigint; more than 18 digits can't be one of ours and would overflow the query.
  const match = /^log:(\d{1,18})$/.exec(tap.data);
  if (!match) return null;
  const { db } = deps;
  const claimed = await claimAnswer(db, tap.userId, match[1]!, tap.now);
  if (claimed === "logged") return [{ text: ALREADY_LOGGED }];
  if (claimed === "missing") return [{ text: ANSWER_EXPIRED }];
  let result: Awaited<ReturnType<typeof logFoodEntries>>;
  let saved = false;
  try {
    // A past Day is the one the answer promised, counted from when it was asked.
    result = await logFoodEntries(deps, {
      userId: tap.userId,
      foodEntries: claimed.foodEntries,
      daysAgo: claimed.daysAgo,
      now: tap.now,
      dayFrom: claimed.daysAgo > 0 ? claimed.answeredAt : undefined,
      onSaved: () => (saved = true),
    });
  } catch (error) {
    // If nothing was logged the button must work again; a Meal that was saved must not be logged twice.
    if (!saved) await release(db, match[1]!);
    throw error;
  }
  // Refused (nothing saved): the button must work again too.
  if (!result.saved) await release(db, match[1]!);
  return result.replies;
}

/** Makes the answer loggable again. If that fails too (the database is likely down), the original outcome still stands. */
async function release(db: Db, answerId: string): Promise<void> {
  try {
    await db.query(`UPDATE answered_questions SET logged_at = NULL WHERE id = $1`, [answerId]);
  } catch (error) {
    console.error(`Releasing answer ${answerId} failed`, error);
  }
}

function logThisButton(answerId: string): InlineButton {
  return { text: LOG_THIS_LABEL, data: `log:${answerId}` };
}

async function saveAnswer(
  db: Db,
  userId: number,
  foodEntries: FoodEntry[],
  question: { now: Date; daysAgo: number },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO answered_questions (user_id, food_entries, answered_at, days_ago) VALUES ($1, $2, $3, $4) RETURNING id::text`,
    [userId, JSON.stringify(foodEntries), question.now.toISOString(), question.daysAgo],
  );
  return rows[0]!.id;
}

/** Marks the User's answer as logged and returns its Foods; only the first tap gets them. */
async function claimAnswer(
  db: Db,
  userId: number,
  answerId: string,
  now: Date,
): Promise<{ foodEntries: FoodEntry[]; daysAgo: number; answeredAt: Date } | "logged" | "missing"> {
  const claimed = await db.query<{ food_entries: FoodEntry[]; days_ago: number; answered_at: Date }>(
    `UPDATE answered_questions SET logged_at = $3
      WHERE id = $1 AND user_id = $2 AND logged_at IS NULL
      RETURNING food_entries, days_ago, answered_at`,
    [answerId, userId, now.toISOString()],
  );
  if (claimed.rows[0]) return { foodEntries: claimed.rows[0].food_entries, daysAgo: claimed.rows[0].days_ago, answeredAt: new Date(claimed.rows[0].answered_at) };
  const existing = await db.query(`SELECT 1 FROM answered_questions WHERE id = $1 AND user_id = $2`, [answerId, userId]);
  return existing.rows.length > 0 ? "logged" : "missing";
}
