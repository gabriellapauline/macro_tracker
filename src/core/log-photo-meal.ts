import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { logMeal } from "./log-meal.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { ALBUM_FIRST_PHOTO_ONLY } from "./replies.ts";

/** Telegram delivers an album's photos within moments; after this we forget the album. */
const ALBUM_MEMORY_MS = 10 * 60 * 1000;

export type PhotoMeal = { userId: number; image: MealImage; caption?: string; albumId?: string; now: Date };

/**
 * Logs a Meal shown in a photo, using its caption too. Telegram sends each
 * photo of an album as its own message, so only an album's first photo is
 * logged; the rest would count the same food again.
 */
export function createPhotoMealLogger(deps: { db: Db; model: ModelPort }) {
  /** Album id → when its first photo arrived. In memory: a restart mid-album is rare and only risks a second log. */
  const albumsSeen = new Map<string, number>();

  return async function logPhotoMeal(photo: PhotoMeal): Promise<Reply[]> {
    if (photo.albumId !== undefined) {
      forgetOldAlbums(albumsSeen, photo.now);
      if (albumsSeen.has(photo.albumId)) return [];
      albumsSeen.set(photo.albumId, photo.now.getTime());
    }
    const replies = await logMeal(deps, { userId: photo.userId, text: photo.caption ?? "", image: photo.image, now: photo.now });
    return photo.albumId === undefined ? replies : [...replies, { text: ALBUM_FIRST_PHOTO_ONLY }];
  };
}

function forgetOldAlbums(albumsSeen: Map<string, number>, now: Date): void {
  for (const [albumId, seenAt] of albumsSeen) {
    if (now.getTime() - seenAt > ALBUM_MEMORY_MS) albumsSeen.delete(albumId);
  }
}
