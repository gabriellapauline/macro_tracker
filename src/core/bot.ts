import type { Db } from "../db/db.ts";
import { logTextMeal } from "./log-meal.ts";
import { createModelLimit } from "./model-limit.ts";
import type { ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";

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

/**
 * The bot core: routes each incoming message to the flow that handles it.
 * Flows live in their own modules; this file only decides who gets the message.
 */
export function createBotCore(deps: {
  db: Db;
  model: ModelPort;
  /** Model-port calls each User may make per Day; defaults to DEFAULT_MODEL_CALLS_PER_DAY. */
  modelCallsPerDay?: number;
}): BotCore {
  const modelLimit = createModelLimit(deps);
  return {
    handle: (incoming, now) =>
      // Every model call a flow makes for this User counts against their daily limit.
      modelLimit.run({ userId: incoming.from.id, now }, (deps) => route(deps, incoming, now)),
  };
}

async function route(deps: { db: Db; model: ModelPort }, incoming: Incoming, now: Date): Promise<Reply[]> {
  if (incoming.chat.type !== "private") return [];
  // Commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
  if (incoming.text.startsWith("/")) return [{ text: COMMAND_HINT }];
  return logTextMeal(deps, { userId: incoming.from.id, text: incoming.text, now });
}
