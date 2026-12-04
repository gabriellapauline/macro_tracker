import type { Db } from "../db/db.ts";
import { logTextMeal } from "./log-meal.ts";
import type { ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";
import { isTargetRequest, setTarget } from "./set-target.ts";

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
export function createBotCore(deps: { db: Db; model: ModelPort }): BotCore {
  return {
    async handle(incoming, now) {
      if (incoming.chat.type !== "private") return [];
      const message = { userId: incoming.from.id, text: incoming.text, now };
      if (isTargetRequest(incoming.text)) return setTarget(deps, message);
      // Other commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
      if (incoming.text.trimStart().startsWith("/")) return [{ text: COMMAND_HINT }];
      return logTextMeal(deps, message);
    },
  };
}
