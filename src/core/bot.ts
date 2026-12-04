import type { Db } from "../db/db.ts";
import type { FoodEntryEstimate, ModelPort } from "./model-port.ts";
import { caloriesFromMacros, type Macros, type Nutrition } from "./nutrition.ts";

/** Until a User sets a time zone, Days are UTC+8. */
const DEFAULT_TIME_ZONE = "Asia/Singapore";

/** Telegram rejects messages longer than this. */
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
/** Room kept for the Day total line, which is only known after saving. */
const DAY_TOTAL_RESERVE = 100;

export type Incoming = {
  kind: "text";
  chat: { type: "private" | "group" | "supergroup" | "channel" };
  from: { id: number };
  text: string;
};

export type Reply = { text: string };

export interface BotCore {
  handle(incoming: Incoming, now: Date): Promise<Reply[]>;
}

type FoodEntry = Nutrition & { name: string; quantity: string };

export function createBotCore(deps: { db: Db; model: ModelPort }): BotCore {
  const { db, model } = deps;

  return {
    async handle(incoming, now) {
      if (incoming.chat.type !== "private") return [];
      // Commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
      if (incoming.text.startsWith("/")) {
        return [{ text: 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.' }];
      }
      const userId = incoming.from.id;
      const estimates = await model.splitMeal({ text: incoming.text });
      if (estimates.length === 0) {
        return [{ text: 'I couldn\'t find any food in that. Tell me what you ate, e.g. "2 eggs and toast".' }];
      }

      if (!estimates.every(isPlausible)) {
        return [
          { text: "I couldn't work out the nutrition for that, so I didn't log it. Please try describing it differently." },
        ];
      }
      const foodEntries = estimates.map(toFoodEntry);
      const logged = [
        "Logged:",
        ...foodEntries.map((entry) => `• ${entry.name} (${entry.quantity}): ${formatNutrition(entry)} (estimate)`),
      ].join("\n");
      if (logged.length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE) {
        return [
          { text: "That's too many foods for one message, so I didn't log it. Please send it as a few smaller messages." },
        ];
      }

      const timeZone = await ensureUser(db, userId);
      const day = localDate(now, timeZone);
      await saveMeal(db, userId, day, now, foodEntries);
      const total = await dayTotal(db, userId, day);

      return [{ text: `${logged}\n\nDay total: ${formatNutrition(total)}` }];
    },
  };
}

/** Rejects impossible model output: Macros and Calories can't be negative. */
function isPlausible(estimate: FoodEntryEstimate): boolean {
  const values = [estimate.protein, estimate.carbohydrate, estimate.fat, estimate.calories ?? 0];
  return values.every((v) => Number.isFinite(v) && v >= 0);
}

function toFoodEntry(estimate: FoodEntryEstimate): FoodEntry {
  return { ...estimate, calories: estimate.calories ?? caloriesFromMacros(estimate) };
}

async function ensureUser(db: Db, userId: number): Promise<string> {
  const { rows } = await db.query<{ time_zone: string | null }>(
    `INSERT INTO users (telegram_id) VALUES ($1)
     ON CONFLICT (telegram_id) DO UPDATE SET telegram_id = EXCLUDED.telegram_id
     RETURNING time_zone`,
    [userId],
  );
  return rows[0]?.time_zone ?? DEFAULT_TIME_ZONE;
}

async function saveMeal(db: Db, userId: number, day: string, receivedAt: Date, foodEntries: FoodEntry[]): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO meals (user_id, day, received_at) VALUES ($1, $2, $3) RETURNING id`,
      [userId, day, receivedAt.toISOString()],
    );
    const mealId = rows[0]!.id;
    for (const [position, entry] of foodEntries.entries()) {
      await tx.query(
        `INSERT INTO food_entries
           (meal_id, position, name, quantity, protein, carbohydrate, fat, calories, provenance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'estimate')`,
        [mealId, position, entry.name, entry.quantity, entry.protein, entry.carbohydrate, entry.fat, entry.calories],
      );
    }
  });
}

async function dayTotal(db: Db, userId: number, day: string): Promise<Nutrition> {
  const { rows } = await db.query<Record<keyof Nutrition, string>>(
    `SELECT coalesce(sum(f.protein), 0)      AS protein,
            coalesce(sum(f.carbohydrate), 0) AS carbohydrate,
            coalesce(sum(f.fat), 0)          AS fat,
            coalesce(sum(f.calories), 0)     AS calories
       FROM food_entries f JOIN meals m ON m.id = f.meal_id
      WHERE m.user_id = $1 AND m.day = $2`,
    [userId, day],
  );
  const sums = rows[0]!;
  return {
    protein: Number(sums.protein),
    carbohydrate: Number(sums.carbohydrate),
    fat: Number(sums.fat),
    calories: Number(sums.calories),
  };
}

/** The calendar date (YYYY-MM-DD) of `instant` in `timeZone`. */
function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    instant,
  );
}

/** e.g. "30p 80c 20f · 620 kcal" */
function formatNutrition(n: Nutrition): string {
  return `${formatMacros(n)} · ${Math.round(n.calories)} kcal`;
}

function formatMacros(m: Macros): string {
  return `${Math.round(m.protein)}p ${Math.round(m.carbohydrate)}c ${Math.round(m.fat)}f`;
}
