import { PGlite } from "@electric-sql/pglite";
import { onTestFinished } from "vitest";
import { createBotCore, type Incoming } from "../src/core/bot.ts";
import type { FoodEntryEstimate, ModelPort, PortionReading } from "../src/core/model-port.ts";
import { fromPGlite } from "../src/db/db.ts";
import { migrate } from "../src/db/migrate.ts";

/**
 * A fake model port that answers from a script keyed by the message text.
 * `portions` scripts readings of replies to an Edit, keyed by the reply.
 */
export function scriptedModel(
  script: Record<string, FoodEntryEstimate[]>,
  portions: Record<string, PortionReading> = {},
): ModelPort {
  return {
    async splitMeal({ text }) {
      const foodEntries = script[text];
      if (!foodEntries) throw new Error(`No scripted answer for: ${text}`);
      return foodEntries;
    },
    async readPortion({ reply }) {
      const reading = portions[reply];
      if (!reading) throw new Error(`No scripted portion reading for: ${reply}`);
      return reading;
    },
  };
}

/** A bot core backed by a fresh, real (in-process) Postgres and a scripted model. */
export async function createTestBot(
  script: Record<string, FoodEntryEstimate[]>,
  portions: Record<string, PortionReading> = {},
) {
  const db = fromPGlite(new PGlite());
  onTestFinished(() => db.close());
  await migrate(db);
  return createBotCore({ db, model: scriptedModel(script, portions) });
}

export function privateText(userId: number, text: string): Incoming {
  return { kind: "text", chat: { type: "private" }, from: { id: userId }, text };
}

export function buttonTap(userId: number, data: string): Incoming {
  return { kind: "button", chat: { type: "private" }, from: { id: userId }, data };
}
