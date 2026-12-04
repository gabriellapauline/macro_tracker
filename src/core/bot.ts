import type { Db } from "../db/db.ts";
import { logMeal } from "./log-meal.ts";
import { createPhotoMealLogger } from "./log-photo-meal.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";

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
  const logPhotoMeal = createPhotoMealLogger(deps);
  return {
    async handle(incoming, now) {
      if (incoming.chat.type !== "private") return [];
      if (incoming.kind === "photo") {
        const { caption, albumId, loadImage } = incoming;
        return logPhotoMeal({ userId: incoming.from.id, loadImage, caption, albumId, now });
      }
      // Commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
      if (incoming.text.startsWith("/")) return [{ text: COMMAND_HINT }];
      return logMeal(deps, { userId: incoming.from.id, text: incoming.text, now });
    },
  };
}
