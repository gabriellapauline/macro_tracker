import { PGlite } from "@electric-sql/pglite";
import { onTestFinished } from "vitest";
import { createBotCore, type Incoming, type LocationShare } from "../src/core/bot.ts";
import type { FoodEntryEstimate, ModelPort } from "../src/core/model-port.ts";
import { fromPGlite } from "../src/db/db.ts";
import { migrate } from "../src/db/migrate.ts";

/** A fake model port that answers from a script keyed by the message text. */
export function scriptedModel(script: Record<string, FoodEntryEstimate[]>): ModelPort {
  return {
    async splitMeal({ text }) {
      const foodEntries = script[text];
      if (!foodEntries) throw new Error(`No scripted answer for: ${text}`);
      return foodEntries;
    },
  };
}

/** A bot core backed by a fresh, real (in-process) Postgres and a scripted model. */
export async function createTestBot(script: Record<string, FoodEntryEstimate[]>) {
  const db = fromPGlite(new PGlite());
  onTestFinished(() => db.close());
  await migrate(db);
  return createBotCore({ db, model: scriptedModel(script) });
}

export function privateText(userId: number, text: string): Incoming {
  return { kind: "text", chat: { type: "private" }, from: { id: userId }, text };
}

export function privateLocation(
  userId: number,
  latitude: number,
  longitude: number,
  shared: LocationShare["shared"] = "once",
): Incoming {
  return { kind: "location", chat: { type: "private" }, from: { id: userId }, latitude, longitude, shared };
}
