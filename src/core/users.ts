import type { Queryable } from "../db/db.ts";
import { DEFAULT_TIME_ZONE } from "./days.ts";

export type User = { id: number; timeZone: string };

/** Loads the User, creating them on first contact. */
export async function ensureUser(db: Queryable, userId: number): Promise<User> {
  const { rows } = await db.query<{ time_zone: string | null }>(
    `INSERT INTO users (telegram_id) VALUES ($1)
     ON CONFLICT (telegram_id) DO UPDATE SET telegram_id = EXCLUDED.telegram_id
     RETURNING time_zone`,
    [userId],
  );
  return { id: userId, timeZone: rows[0]?.time_zone ?? DEFAULT_TIME_ZONE };
}

/** Stores the User's IANA time zone, creating the User on first contact. */
export async function setTimeZone(db: Queryable, userId: number, timeZone: string): Promise<void> {
  await db.query(
    `INSERT INTO users (telegram_id, time_zone) VALUES ($1, $2)
     ON CONFLICT (telegram_id) DO UPDATE SET time_zone = EXCLUDED.time_zone`,
    [userId, timeZone],
  );
}
