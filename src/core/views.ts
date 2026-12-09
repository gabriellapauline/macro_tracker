import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { addDays, dayOf } from "./days.ts";
import { dayTotal, mealsOn } from "./meal-store.ts";
import { formatDay } from "./replies.ts";
import { getSchedule, listPresets } from "./preset-store.ts";
import { targetOn, targetWithSourceOn } from "./target-store.ts";
import { ensureUser } from "./users.ts";
import { DAY_HOW_TO, dayView, MENU_BUTTONS, TARGETS_TAKES_NO_AMOUNTS, targetsView, weekView } from "./view-replies.ts";

/**
 * Text that stands for a view: the slash command, or the label of the matching
 * reply-keyboard button. Returns the command to run (/timezone is
 * handled by its own flow), or null if the text is neither.
 */
export function menuCommand(text: string): string | null {
  const trimmed = text.trim();
  return MENU_BUTTONS.find((b) => b.label === trimmed)?.command ?? null;
}

type View = "today" | "day" | "week" | "targets";

const COMMAND = /^\/(today|day|week|targets)(?:@\w+)?(?:\s+([\s\S]*))?$/i;

/** The view a message asks for, or null if it isn't /today, /day, /week or /targets. */
export function viewRequest(text: string): { view: View; argument: string } | null {
  const match = COMMAND.exec(text.trim());
  return match ? { view: match[1]!.toLowerCase() as View, argument: (match[2] ?? "").trim() } : null;
}

export async function showView(
  deps: { db: Db },
  request: { userId: number; view: View; argument: string; now: Date },
): Promise<Reply[]> {
  const user = await ensureUser(deps.db, request.userId);
  const today = dayOf(request.now, user.timeZone);
  if (request.view === "today") return [await showDay(deps.db, user, today, today, false)];
  if (request.view === "targets" && request.argument) return [{ text: TARGETS_TAKES_NO_AMOUNTS }];
  if (request.view === "targets") return [await showTargets(deps.db, user.id, today)];
  if (request.view === "week") return [await showWeek(deps.db, user.id, today)];
  const day = parseDay(request.argument, today);
  return [day ? await showDay(deps.db, user, day, today) : { text: DAY_HOW_TO }];
}

/** A tap on a ◀ ▶ button: the Day it names, replacing the message the button was on. */
export async function showDayFromButton(
  deps: { db: Db },
  tap: { userId: number; data: string; now: Date },
): Promise<Reply[] | null> {
  const match = /^day:(\d{4}-\d{2}-\d{2})$/.exec(tap.data);
  if (!match) return null;
  const user = await ensureUser(deps.db, tap.userId);
  const today = dayOf(tap.now, user.timeZone);
  const day = parseDay(match[1]!, today);
  if (!day) return [];
  return [{ ...(await showDay(deps.db, user, day, today)), replace: true }];
}

/** A Day from "2026-12-03", "yesterday" or "today"; null if unreadable or in the future. */
function parseDay(argument: string, today: string): string | null {
  const text = argument.toLowerCase();
  if (text === "today") return today;
  if (text === "yesterday") return addDays(today, -1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || addDays(text, 0) !== text) return null;
  return text > today ? null : text;
}

async function showDay(
  db: Db,
  user: { id: number; timeZone: string },
  day: string,
  today: string,
  navigate = true,
): Promise<Reply> {
  const [meals, total, target] = await Promise.all([
    mealsOn(db, user.id, day),
    dayTotal(db, user.id, day),
    targetOn(db, user.id, day),
  ]);
  const text = dayView({ day, isToday: day === today, meals, total, target, timeZone: user.timeZone });
  const move = [{ text: `◀ ${formatDay(addDays(day, -1))}`, data: `day:${addDays(day, -1)}` }];
  if (day < today) move.push({ text: `${formatDay(addDays(day, 1))} ▶`, data: `day:${addDays(day, 1)}` });
  return navigate ? { text, html: true, buttons: [move] } : { text, html: true };
}

async function showWeek(db: Db, userId: number, today: string): Promise<Reply> {
  const days = await Promise.all(
    Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map(async (day) => ({
      day,
      total: await dayTotal(db, userId, day),
      target: await targetOn(db, userId, day),
    })),
  );
  return { text: weekView(days), html: true };
}

async function showTargets(db: Db, userId: number, today: string): Promise<Reply> {
  const [current, schedule, presets] = await Promise.all([
    targetWithSourceOn(db, userId, today),
    getSchedule(db, userId),
    listPresets(db, userId),
  ]);
  return { text: targetsView({ today: current, schedule, presets }), html: true };
}
