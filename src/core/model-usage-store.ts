import type { Queryable } from "../db/db.ts";

/**
 * Counts one model call for the User on `day`, unless they have already made
 * `limit` calls that Day. Returns whether the call may go ahead.
 *
 * One statement, so it is atomic: concurrent messages from the same User take
 * the row lock in turn, and only `limit` of them can ever succeed.
 */
export async function claimModelCall(
  db: Queryable,
  call: { userId: number; day: string; limit: number },
): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO model_usage (user_id, day, calls)
     SELECT $1, $2, 1 WHERE $3::int > 0
     ON CONFLICT (user_id, day) DO UPDATE SET calls = model_usage.calls + 1
       WHERE model_usage.calls < $3::int
     RETURNING calls`,
    [call.userId, call.day, call.limit],
  );
  return rows.length > 0;
}

/**
 * Counts one model call across all Users on `day`, unless `limit` calls were
 * already made that Day. Returns whether the call may go ahead. One statement,
 * so atomic like `claimModelCall`.
 */
export async function claimTotalModelCall(db: Queryable, call: { day: string; limit: number }): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO model_usage_total (day, calls)
     SELECT $1, 1 WHERE $2::int > 0
     ON CONFLICT (day) DO UPDATE SET calls = model_usage_total.calls + 1
       WHERE model_usage_total.calls < $2::int
     RETURNING calls`,
    [call.day, call.limit],
  );
  return rows.length > 0;
}

/**
 * Records that the owner is about to be told `kind` on `day`. True only the
 * first time, so each kind of notice goes out once a Day. Later tickets reuse
 * it with their own `kind` (e.g. a global spend cap).
 */
export async function claimOwnerNotice(db: Queryable, notice: { day: string; kind: string }): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO owner_notices (day, kind) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1`,
    [notice.day, notice.kind],
  );
  return rows.length > 0;
}

/** Gives back a notice claimed by `claimOwnerNotice` that couldn't be sent, so the next attempt that Day tries again. */
export async function releaseOwnerNotice(db: Queryable, notice: { day: string; kind: string }): Promise<void> {
  await db.query(`DELETE FROM owner_notices WHERE day = $1 AND kind = $2`, [notice.day, notice.kind]);
}
