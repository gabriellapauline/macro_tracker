import type { Queryable } from "../db/db.ts";

/**
 * Records that this update is being taken. Resolves false if any instance,
 * this one or an earlier one, already took it.
 */
export async function claimUpdate(db: Queryable, updateId: number): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO telegram_updates (update_id) VALUES ($1) ON CONFLICT (update_id) DO NOTHING RETURNING 1`,
    [updateId],
  );
  return rows.length > 0;
}

/** Telegram keeps an update for at most 24 hours, so older claims can go. */
export async function forgetOldUpdates(db: Queryable): Promise<void> {
  await db.query(`DELETE FROM telegram_updates WHERE received_at < now() - interval '2 days'`);
}
