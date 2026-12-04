import type { Db } from "../db/db.ts";
import type { LocationShare, Reply } from "./bot.ts";
import {
  currentTimeZone,
  LOCATION_NOT_SHARED_ONCE,
  LOCATION_WITHOUT_TIME_ZONE,
  timeZoneSet,
  unknownTimeZone,
} from "./replies.ts";
import { resolveTimeZone, timeZoneAt } from "./time-zones.ts";
import { ensureUser, setTimeZone } from "./users.ts";

/**
 * The argument of a /timezone command ("" when there is none), or null if the
 * text isn't that command. Telegram may append the bot's username: "/timezone@MyBot London".
 */
export function timeZoneCommand(text: string): string | null {
  const match = /^\/timezone(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? (match[1] ?? "").trim() : null;
}

/** /timezone <city or IANA name>: sets the User's time zone, or shows it when no city is given. */
export async function setTimeZoneByName(
  db: Db,
  command: { userId: number; query: string; now: Date },
): Promise<Reply[]> {
  if (!command.query) {
    const user = await ensureUser(db, command.userId);
    return [{ text: currentTimeZone(user.timeZone, command.now) }];
  }
  const timeZone = resolveTimeZone(command.query);
  if (!timeZone) return [{ text: unknownTimeZone(command.query) }];
  await setTimeZone(db, command.userId, timeZone);
  return [{ text: timeZoneSet(timeZone, command.now) }];
}

/** A one-time location share: sets the User's time zone from where they are. */
export async function setTimeZoneByLocation(
  db: Db,
  share: { userId: number; latitude: number; longitude: number; shared: LocationShare["shared"]; now: Date },
): Promise<Reply[]> {
  if (share.shared !== "once") return [{ text: LOCATION_NOT_SHARED_ONCE }];
  const timeZone = timeZoneAt(share.latitude, share.longitude);
  if (!timeZone) return [{ text: LOCATION_WITHOUT_TIME_ZONE }];
  await setTimeZone(db, share.userId, timeZone);
  return [{ text: timeZoneSet(timeZone, share.now) }];
}
