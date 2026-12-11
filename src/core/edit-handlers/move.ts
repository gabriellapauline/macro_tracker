import { addDays, dayOf } from "../days.ts";
import { type EditContext, type Handler } from "../edit-changes.ts";
import { entriesNamed } from "../edit-replies.ts";
import { moveFoodEntry, moveMeal, type StoredFoodEntry } from "../edit-store.ts";
import type { EditTarget } from "../model-port.ts";
import { formatDay, shorten } from "../replies.ts";
import { ensureUser } from "../users.ts";

/** Whether the model's Day is a real calendar date, as YYYY-MM-DD. */
function isRealDay(day: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && addDays(day, 0) === day;
}

/** The earliest Day a move may go to: an earlier one is almost certainly a misread year. */
const EARLIEST_DAY = "2000-01-01";

/** The Food Entry a named move means. One this Edit adds wins over a same-named one already logged. */
function namedEntry(ctx: EditContext, name: string): StoredFoodEntry | { refused: string } {
  const matches = entriesNamed(ctx.meal, name);
  const added = matches.filter((e) => ctx.added.has(e.id));
  const candidates = added.length > 0 ? added : matches;
  if (candidates.length === 0) return { refused: `I couldn't find "${shorten(name, 30)}" in that meal` };
  if (candidates.length > 1) return { refused: `More than one food in that meal matches "${shorten(name, 30)}"` };
  return candidates[0]!;
}

/** 📅 Move: the whole Meal, the tapped Food Entry or a named one, to today or a past Day. */
export const moveHandler: Handler<{ kind: "move"; day: string } & EditTarget> = {
  label: (change) => `📅 move to ${isRealDay(change.day) ? formatDay(change.day) : "that day"}`,
  async plan(change, ctx) {
    const { day } = change;
    if (!isRealDay(day)) return { refused: "that isn't a real date" };
    if (day < EARLIEST_DAY) return { refused: "that day is too long ago" };
    const today = dayOf(ctx.now, (await ensureUser(ctx.db, ctx.userId)).timeZone);
    if (day > today) return { refused: "I can't log food for a future day, only today or a past one" };

    if (ctx.mealDeleted || ctx.meal.length === 0) return { refused: "nothing is left of that meal to move" };
    let entry: StoredFoodEntry | undefined;
    if (change.target === "foodEntry") {
      entry = ctx.meal.find((e) => e.id === ctx.tappedId);
      if (!entry) return { refused: "it was already removed or moved by another part of this Edit" };
    } else if (change.target === "named") {
      const found = namedEntry(ctx, change.name);
      if ("refused" in found) return found;
      entry = found;
    }

    if (ctx.day === day) return { bullet: `📅 already on ${formatDay(day)}`, days: [day], write: async () => ({}) };
    const bullet = `📅 moved to ${formatDay(day)}`;
    const days = [ctx.day, day];

    // A Food Entry that is all that is left of its Meal moves as the Meal, so no empty Meal is left behind.
    if (!entry || ctx.meal.length === 1) {
      const { mealId } = ctx;
      const entries = ctx.meal;
      ctx.meal = [];
      return { bullet, days, write: async (tx) => (await moveMeal(tx, ctx.userId, mealId, day)) && { edit: entries.map((e) => ({ ...e, id: ctx.created.get(e.id) ?? e.id })) } };
    }
    const moved = entry;
    ctx.meal = ctx.meal.filter((e) => e.id !== moved.id);
    return {
      bullet,
      days,
      write: async (tx) => {
        const id = ctx.created.get(moved.id) ?? moved.id;
        return (await moveFoodEntry(tx, ctx.userId, id, day)) && { edit: [{ ...moved, id }] };
      },
    };
  },
};
