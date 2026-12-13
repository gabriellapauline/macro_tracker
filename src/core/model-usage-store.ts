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

/**
 * Gives back a call counted by `claimModelCall` and `claimTotalModelCall`: the provider turned out to have
 * nothing to do (a paid search the budget skipped), so the User shouldn't pay for it in calls.
 */
export async function refundModelCall(db: Queryable, call: { userId: number; day: string; utcDay: string }): Promise<void> {
  await db.query(`UPDATE model_usage SET calls = calls - 1 WHERE user_id = $1 AND day = $2 AND calls > 0`, [call.userId, call.day]);
  await db.query(`UPDATE model_usage_total SET calls = calls - 1 WHERE day = $1 AND calls > 0`, [call.utcDay]);
}

/** One provider response (or a call that got none), as stored. Money is in millionths of a US dollar. */
export type ModelCallRecord = {
  userId: number;
  /** The User's Day, and the UTC one the global budget counts by. */
  day: string;
  utcDay: string;
  provider: string;
  model: string | null;
  kind: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  webSearches: number;
  costMicros: number;
};

export async function recordModelCall(db: Queryable, call: ModelCallRecord): Promise<void> {
  await db.query(
    `INSERT INTO model_calls (user_id, day, utc_day, provider, model, kind, input_tokens, output_tokens,
       cache_creation_tokens, cache_read_tokens, web_searches, cost_micros)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      call.userId, call.day, call.utcDay, call.provider, call.model, call.kind, call.inputTokens, call.outputTokens,
      call.cacheCreationTokens, call.cacheReadTokens, call.webSearches, call.costMicros,
    ],
  );
}

/** What one User has spent on the User's Day `day`. */
export async function userSpendMicros(db: Queryable, input: { userId: number; day: string }): Promise<number> {
  const { rows } = await db.query<{ micros: string }>(
    `SELECT COALESCE(SUM(cost_micros), 0) AS micros FROM model_calls WHERE user_id = $1 AND day = $2`,
    [input.userId, input.day],
  );
  return Number(rows[0]!.micros);
}

/** What all Users together have spent on the UTC Day `utcDay`. */
export async function totalSpendMicros(db: Queryable, utcDay: string): Promise<number> {
  const { rows } = await db.query<{ micros: string }>(
    `SELECT COALESCE(SUM(cost_micros), 0) AS micros FROM model_calls WHERE utc_day = $1`,
    [utcDay],
  );
  return Number(rows[0]!.micros);
}

/** The owner's overrides of one User's limits; null where the default applies. */
export type UserLimitOverrides = { callsLimit: number | null; usdLimitMicros: number | null };

export async function userLimitOverrides(db: Queryable, userId: number): Promise<UserLimitOverrides> {
  const { rows } = await db.query<{ calls_limit: number | null; anthropic_limit_micros: string | null }>(
    `SELECT calls_limit, anthropic_limit_micros FROM users WHERE telegram_id = $1`,
    [userId],
  );
  const row = rows[0];
  return {
    callsLimit: row?.calls_limit ?? null,
    usdLimitMicros: row?.anthropic_limit_micros == null ? null : Number(row.anthropic_limit_micros),
  };
}

/** Records that the User is about to be told `kind` on `day`. True only the first time, so it goes out once a Day. */
export async function claimUserNotice(db: Queryable, notice: { userId: number; day: string; kind: string }): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO user_notices (user_id, day, kind) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1`,
    [notice.userId, notice.day, notice.kind],
  );
  return rows.length > 0;
}
