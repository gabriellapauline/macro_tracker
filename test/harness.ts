import { PGlite } from "@electric-sql/pglite";
import { onTestFinished } from "vitest";
import { createBotCore, type Incoming } from "../src/core/bot.ts";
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
  return (await createRecordingTestBot(script)).bot;
}

/**
 * Like `createTestBot`, but also returns every call the scripted model received
 * (method name and arguments), and can set the daily model-call limit.
 */
export async function createRecordingTestBot(
  script: Record<string, FoodEntryEstimate[]>,
  options: { modelCallsPerDay?: number } = {},
) {
  const db = fromPGlite(new PGlite());
  onTestFinished(() => db.close());
  await migrate(db);
  const modelCalls: { method: string; args: unknown[] }[] = [];
  const model = recording(scriptedModel(script), modelCalls);
  return { bot: createBotCore({ db, model, ...options }), modelCalls };
}

/** Records every method call on `model`, whatever methods the port grows. */
function recording(model: ModelPort, calls: { method: string; args: unknown[] }[]): ModelPort {
  // An empty target, so a frozen model still works (a Proxy must return read-only properties unchanged).
  return new Proxy({} as ModelPort, {
    has: (_, property) => property in model,
    get(_, property) {
      const value: unknown = Reflect.get(model, property, model);
      // Like the bot's counting, plain-object methods (toString, ...) aren't model calls.
      if (typeof value !== "function" || property in Object.prototype) return value;
      return (...args: unknown[]) => {
        calls.push({ method: String(property), args });
        return value.apply(model, args);
      };
    },
  });
}

export function privateText(userId: number, text: string): Incoming {
  return { kind: "text", chat: { type: "private" }, from: { id: userId }, text };
}
