import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { tryLogMeal } from "./log-meal.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { ALBUM_FIRST_PHOTO_ONLY } from "./replies.ts";

/** Telegram delivers an album's photos within moments; after this we forget the album. */
const ALBUM_MEMORY_MS = 10 * 60 * 1000;

export type PhotoMeal = { userId: number; image: MealImage; caption?: string; albumId?: string; now: Date };

/**
 * Logs a Meal shown in a photo, using its caption too. Telegram sends each
 * photo of an album as its own message, so an album is logged once, from the
 * first of its photos that logs a Meal; the rest would count the same food again.
 */
export function createPhotoMealLogger(deps: { db: Db; model: ModelPort }) {
  /**
   * Album id → when it was claimed: by a photo being logged now, or one that
   * logged a Meal. In memory: a restart mid-album is rare and only risks a second log.
   */
  const albumsClaimed = new Map<string, number>();

  return async function logPhotoMeal(photo: PhotoMeal): Promise<Reply[]> {
    const meal = { userId: photo.userId, text: photo.caption ?? "", image: photo.image, now: photo.now };
    const { albumId } = photo;
    if (albumId === undefined) return (await tryLogMeal(deps, meal)).replies;

    forgetOldAlbums(albumsClaimed, photo.now);
    if (albumsClaimed.has(albumId)) return [];
    // Claimed before the model call, so a photo of the album arriving meanwhile is skipped too.
    albumsClaimed.set(albumId, photo.now.getTime());
    let outcome;
    try {
      outcome = await tryLogMeal(deps, meal);
    } finally {
      // Nothing logged (no food, or a failure): let the album's next photo try.
      if (!outcome?.logged) albumsClaimed.delete(albumId);
    }
    return outcome.logged ? [...outcome.replies, { text: ALBUM_FIRST_PHOTO_ONLY }] : outcome.replies;
  };
}

function forgetOldAlbums(albumsClaimed: Map<string, number>, now: Date): void {
  for (const [albumId, claimedAt] of albumsClaimed) {
    // abs: a backlog after downtime may arrive with older message dates.
    if (Math.abs(now.getTime() - claimedAt) > ALBUM_MEMORY_MS) albumsClaimed.delete(albumId);
  }
}
