import type { PackagedFoodPort } from "./packaged-food-port.ts";
import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import type { GovernmentDatabasePort } from "./government-database-port.ts";
import { pendingEditEntry } from "./edit-food-entry.ts";
import { logLabelPhoto } from "./label-photo.ts";
import { clearPendingLabel } from "./label-store.ts";
import { logMeal } from "./log-meal.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { ALBUM_FIRST_PHOTO_ONLY, COMMAND_HINT } from "./replies.ts";

/** Telegram delivers an album's photos within moments; after this we forget the album. */
const ALBUM_MEMORY_MS = 10 * 60 * 1000;

export type PhotoMeal = {
  userId: number;
  loadImage: () => Promise<MealImage>;
  caption?: string;
  albumId?: string;
  now: Date;
};

/**
 * Logs a photo: a nutrition label becomes an Official Source (see logLabelPhoto),
 * otherwise it is a Meal shown in the photo, using its caption too.
 *
 * Telegram sends each photo of an album as its own message, with the caption
 * on the first. Only an album's first photo is handled, whatever comes of it
 * (logged, no food, a command, or a failed download or model call, which
 * tells the User to try again);
 * the rest of the album is skipped, so the same food is never counted twice.
 */
export function createPhotoMealLogger() {
  /** Album id → when its first photo arrived. In memory: a restart mid-album is rare and only risks a second log. */
  const albumsSeen = new Map<string, number>();

  return async function logPhotoMeal(
    deps: { db: Db; model: ModelPort; governmentDatabase?: GovernmentDatabasePort; packagedFoods?: PackagedFoodPort },
    photo: PhotoMeal,
  ): Promise<Reply[]> {
    const caption = photo.caption?.trim() ?? "";
    if (photo.albumId !== undefined) {
      forgetOldAlbums(albumsSeen, photo.now);
      if (albumsSeen.has(photo.albumId)) return [];
      albumsSeen.set(photo.albumId, photo.now.getTime());
    }
    // Commands arrive with their own tickets; never log them as a Meal.
    if (caption.startsWith("/")) return [{ text: COMMAND_HINT }];

    // Downloaded only now, after the album is claimed: a failed download skips the album too.
    const image = await photo.loadImage();
    // A photo of a nutrition label is stored as an Official Source; anything else is a photo of food.
    // Sent while an Edit waits, it is a correction: the label fixes that Food Entry.
    const correcting = (await pendingEditEntry(deps.db, photo.userId, photo.now)) ?? undefined;
    const labelReplies = await logLabelPhoto(deps, { userId: photo.userId, image, caption, now: photo.now, correcting });
    const replies =
      labelReplies ??
      (await logMeal(deps, { userId: photo.userId, text: caption, image, now: photo.now }));
    // A photo of food answers no question about an earlier label. Cleared after the Meal is logged,
    // so a model call that hit the daily limit leaves the question waiting.
    if (!labelReplies) await clearPendingLabel(deps.db, photo.userId);
    return photo.albumId === undefined ? replies : [...replies, { text: ALBUM_FIRST_PHOTO_ONLY }];
  };
}

function forgetOldAlbums(albumsSeen: Map<string, number>, now: Date): void {
  for (const [albumId, seenAt] of albumsSeen) {
    // abs: a backlog after downtime may arrive with older message dates.
    if (Math.abs(now.getTime() - seenAt) > ALBUM_MEMORY_MS) albumsSeen.delete(albumId);
  }
}
