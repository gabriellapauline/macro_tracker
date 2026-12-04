import { PGlite } from "@electric-sql/pglite";
import { onTestFinished } from "vitest";
import { createBotCore, type Incoming } from "../src/core/bot.ts";
import type { FoodEntryEstimate, MealImage, ModelPort } from "../src/core/model-port.ts";
import { fromPGlite } from "../src/db/db.ts";
import { migrate } from "../src/db/migrate.ts";

/**
 * A fake model port that answers from a script keyed by the message text (a
 * photo's caption, or "" for a photo without one). It records every Meal it
 * is asked to split in `calls`.
 */
export function scriptedModel(script: Record<string, FoodEntryEstimate[]>) {
  const calls: Parameters<ModelPort["splitMeal"]>[0][] = [];
  const model: ModelPort & { calls: typeof calls } = {
    calls,
    async splitMeal(input) {
      calls.push(input);
      const foodEntries = script[input.text];
      if (!foodEntries) throw new Error(`No scripted answer for: ${input.text}`);
      return foodEntries;
    },
  };
  return model;
}

/** A bot core backed by a fresh, real (in-process) Postgres and a scripted model. */
export async function createTestBot(script: Record<string, FoodEntryEstimate[]>, model: ModelPort = scriptedModel(script)) {
  const db = fromPGlite(new PGlite());
  onTestFinished(() => db.close());
  await migrate(db);
  return createBotCore({ db, model });
}

export function privateText(userId: number, text: string): Incoming {
  return { kind: "text", chat: { type: "private" }, from: { id: userId }, text };
}

/** A photo in a private chat. `loads` counts how often the bot core downloaded it. */
export function privatePhoto(
  userId: number,
  image: MealImage,
  caption?: string,
): Extract<Incoming, { kind: "photo" }> & { loads: () => number } {
  let loads = 0;
  return {
    kind: "photo",
    chat: { type: "private" },
    from: { id: userId },
    loadImage: async () => {
      loads++;
      return image;
    },
    ...(caption === undefined ? {} : { caption }),
    loads: () => loads,
  };
}
