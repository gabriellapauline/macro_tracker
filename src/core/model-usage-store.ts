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
