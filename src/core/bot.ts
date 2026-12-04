import type { Db } from "../db/db.ts";
import { continueEdit, startEdit } from "./edit-food-entry.ts";
import { logTextMeal } from "./log-meal.ts";
import type { ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";

type Chat = { type: "private" | "group" | "supergroup" | "channel" };

export type Incoming =
  | { kind: "text"; chat: Chat; from: { id: number }; text: string }
  /** A tap on an inline button; `data` is the button's callback data. */
  | { kind: "button"; chat: Chat; from: { id: number }; data: string };

/** An inline button. Telegram limits `data` to 64 bytes. */
export type InlineButton = { text: string; data: string };

/** A message to the User, optionally with rows of inline buttons. */
export type Reply = { text: string; buttons?: InlineButton[][] };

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
      if (incoming.kind === "button") return startEdit(deps, { userId: incoming.from.id, data: incoming.data, now });
      // After an Edit tap, the next message is the edit. A command cancels it and is handled below.
      const edited = await continueEdit(deps, { userId: incoming.from.id, text: incoming.text, now });
      if (edited) return edited;
      // Commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
      if (incoming.text.trimStart().startsWith("/")) return [{ text: COMMAND_HINT }];
      return logTextMeal(deps, { userId: incoming.from.id, text: incoming.text, now });
    },
  };
}
