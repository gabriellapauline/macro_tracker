import type { Db } from "../db/db.ts";
import { logTextMeal } from "./log-meal.ts";
import type { ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";
import { setTimeZoneByLocation, setTimeZoneByName, timeZoneCommand } from "./set-time-zone.ts";

export type Incoming = {
  kind: "text";
  chat: { type: "private" | "group" | "supergroup" | "channel" };
  from: { id: number };
  text: string;
} | LocationShare;

/** A one-time location share, used to set the User's time zone. */
export type LocationShare = {
  kind: "location";
  chat: { type: "private" | "group" | "supergroup" | "channel" };
  from: { id: number };
  latitude: number;
  longitude: number;
  /** Only a one-time share says where the User is; a live location, venue or forwarded pin may not. */
  shared: "once" | "live" | "venue" | "forwarded";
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
      if (incoming.kind === "location") {
        const { latitude, longitude, shared } = incoming;
        return setTimeZoneByLocation(deps.db, { userId: incoming.from.id, latitude, longitude, shared, now });
      }
      const timeZoneQuery = timeZoneCommand(incoming.text);
      if (timeZoneQuery !== null) {
        return setTimeZoneByName(deps.db, { userId: incoming.from.id, query: timeZoneQuery, now });
      }
      // Commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
      if (incoming.text.startsWith("/")) return [{ text: COMMAND_HINT }];
      return logTextMeal(deps, { userId: incoming.from.id, text: incoming.text, now });
    },
  };
}
