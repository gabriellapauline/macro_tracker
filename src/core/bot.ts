import type { Db } from "../db/db.ts";
import { logMeal } from "./log-meal.ts";
import { createPhotoMealLogger } from "./log-photo-meal.ts";
import { createModelLimit } from "./model-limit.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";
import { isTargetRequest, setTarget } from "./set-target.ts";
import { setTimeZoneByLocation, setTimeZoneByName, timeZoneCommand } from "./set-time-zone.ts";

export type Incoming =
  | {
      kind: "text";
      chat: { type: "private" | "group" | "supergroup" | "channel" };
      from: { id: number };
      text: string;
    }
  | {
      /** A photo of food, with its optional caption. */
      kind: "photo";
      chat: { type: "private" | "group" | "supergroup" | "channel" };
      from: { id: number };
      /**
       * Downloads the photo. Called only once the bot core knows it needs it,
       * so skipped photos (e.g. the rest of an album) are never downloaded.
       */
      loadImage(): Promise<MealImage>;
      caption?: string;
      /** Set when the photo is one of an album (Telegram's media group). */
      albumId?: string;
    }
  | LocationShare;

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
export function createBotCore(deps: {
  db: Db;
  model: ModelPort;
  /** Model-port calls each User may make per Day; defaults to DEFAULT_MODEL_CALLS_PER_DAY. */
  modelCallsPerDay?: number;
}): BotCore {
  const modelLimit = createModelLimit(deps);
  // Remembers albums across messages; each message's model calls go through that message's counted port.
  const logPhotoMeal = createPhotoMealLogger();
  return {
    handle: (incoming, now) =>
      // Every model call a flow makes for this User counts against their daily limit.
      modelLimit.run({ userId: incoming.from.id, now }, (deps) => route(deps, incoming, now, logPhotoMeal)),
  };
}

async function route(
  deps: { db: Db; model: ModelPort },
  incoming: Incoming,
  now: Date,
  logPhotoMeal: ReturnType<typeof createPhotoMealLogger>,
): Promise<Reply[]> {
  if (incoming.chat.type !== "private") return [];
  if (incoming.kind === "photo") {
    const { caption, albumId, loadImage } = incoming;
    return logPhotoMeal(deps, { userId: incoming.from.id, loadImage, caption, albumId, now });
  }
  if (incoming.kind === "location") {
    const { latitude, longitude, shared } = incoming;
    return setTimeZoneByLocation(deps.db, { userId: incoming.from.id, latitude, longitude, shared, now });
  }
  const timeZoneQuery = timeZoneCommand(incoming.text);
  if (timeZoneQuery !== null) {
    return setTimeZoneByName(deps.db, { userId: incoming.from.id, query: timeZoneQuery, now });
  }
  const message = { userId: incoming.from.id, text: incoming.text, now };
  if (isTargetRequest(incoming.text)) return setTarget(deps, message);
  // Other commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
  if (incoming.text.trimStart().startsWith("/")) return [{ text: COMMAND_HINT }];
  return logMeal(deps, message);
}
