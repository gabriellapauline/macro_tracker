import type { Queryable } from "../db/db.ts";
import type { Nutrition } from "./nutrition.ts";

/** A Target Preset's name: lower case, so names are not case sensitive. */
export type PresetName = string;

export type Preset = { name: PresetName; target: Nutrition };

/** 1 = Monday ... 7 = Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

type TargetRow = Record<keyof Nutrition, string>;

function toTarget(row: TargetRow): Nutrition {
  return {
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: Number(row.calories),
  };
}

/** The weekday of a Day (YYYY-MM-DD). */
export function weekdayOf(day: string): Weekday {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() || 7) as Weekday;
}

/** Creates the User's preset, or changes it if one of that name exists. Past Days are not touched here: see `freezePastDays`. */
export async function savePreset(
  db: Queryable,
  preset: { userId: number; name: PresetName; target: Nutrition },
): Promise<{ created: boolean }> {
  const { userId, name, target } = preset;
  const { rows } = await db.query<{ inserted: boolean }>(
    `INSERT INTO target_presets (user_id, name, protein, carbohydrate, fat, calories)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, name) DO UPDATE
       SET protein = EXCLUDED.protein, carbohydrate = EXCLUDED.carbohydrate, fat = EXCLUDED.fat,
           calories = EXCLUDED.calories
     RETURNING (xmax = 0) AS inserted`,
    [userId, name, target.protein, target.carbohydrate, target.fat, target.calories],
  );
  return { created: rows[0]?.inserted ?? true };
}

/** The User's presets, by name. */
export async function listPresets(db: Queryable, userId: number): Promise<Preset[]> {
  const { rows } = await db.query<TargetRow & { name: string }>(
    `SELECT name, protein, carbohydrate, fat, calories FROM target_presets WHERE user_id = $1 ORDER BY name`,
    [userId],
  );
  return rows.map((row) => ({ name: row.name, target: toTarget(row) }));
}

export async function findPreset(db: Queryable, userId: number, name: PresetName): Promise<Preset | null> {
  const { rows } = await db.query<TargetRow>(
    `SELECT protein, carbohydrate, fat, calories FROM target_presets WHERE user_id = $1 AND name = $2`,
    [userId, name],
  );
  return rows[0] ? { name, target: toTarget(rows[0]) } : null;
}

/** Applies a preset to each of `weekdays` from `from` on. Earlier Days never use the new assignment. */
export async function setSchedule(
  db: Queryable,
  change: {
    userId: number;
    weekdays: Weekday[];
    presetName: PresetName;
    from: string;
  },
): Promise<void> {
  const { userId, weekdays, presetName, from } = change;
  await db.query(
    `INSERT INTO weekly_schedule (user_id, weekday, preset_name, effective_from)
     SELECT $1, w, $2, $3 FROM unnest($4::smallint[]) AS w
     ON CONFLICT (user_id, weekday) DO UPDATE
       SET preset_name = EXCLUDED.preset_name, effective_from = EXCLUDED.effective_from`,
    [userId, presetName, from, weekdays],
  );
}

/** The preset assigned to each weekday. */
export async function getSchedule(db: Queryable, userId: number): Promise<Map<Weekday, PresetName>> {
  const { rows } = await db.query<{ weekday: number; preset_name: string }>(
    `SELECT weekday, preset_name FROM weekly_schedule WHERE user_id = $1`,
    [userId],
  );
  return new Map(rows.map((row) => [row.weekday as Weekday, row.preset_name]));
}

/** Uses a preset for `day` only. */
export async function setDayOverride(
  db: Queryable,
  override: { userId: number; day: string; presetName: PresetName },
): Promise<void> {
  const { userId, day, presetName } = override;
  await db.query(
    `INSERT INTO day_overrides (user_id, day, preset_name) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, day) DO UPDATE SET preset_name = EXCLUDED.preset_name`,
    [userId, day, presetName],
  );
  // A frozen Day Target would hide the override.
  await db.query(`DELETE FROM day_targets WHERE user_id = $1 AND day = $2`, [userId, day]);
}

/** Removes the Day's Day Override. Returns whether it had one. */
export async function clearDayOverride(db: Queryable, userId: number, day: string): Promise<boolean> {
  const { rows } = await db.query(`DELETE FROM day_overrides WHERE user_id = $1 AND day = $2 RETURNING day`, [
    userId,
    day,
  ]);
  if (rows.length > 0) await db.query(`DELETE FROM day_targets WHERE user_id = $1 AND day = $2`, [userId, day]);
  return rows.length > 0;
}

/** The name of the preset that a Day Override puts on `day`, if it has one. */
export async function dayOverrideOn(db: Queryable, userId: number, day: string): Promise<PresetName | null> {
  const { rows } = await db.query<{ preset_name: string }>(
    `SELECT preset_name FROM day_overrides WHERE user_id = $1 AND day = $2`,
    [userId, day],
  );
  return rows[0]?.preset_name ?? null;
}

/** Freezes `day`'s Target as given. A frozen Day keeps it whatever happens to presets, schedule or overrides. */
export async function saveDayTarget(
  db: Queryable,
  day: { userId: number; day: string; target: Nutrition },
): Promise<void> {
  const { userId, target } = day;
  await db.query(
    `INSERT INTO day_targets (user_id, day, protein, carbohydrate, fat, calories)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, day) DO UPDATE
       SET protein = EXCLUDED.protein, carbohydrate = EXCLUDED.carbohydrate, fat = EXCLUDED.fat,
           calories = EXCLUDED.calories`,
    [userId, day.day, target.protein, target.carbohydrate, target.fat, target.calories],
  );
}

/**
 * Freezes the Target of every Day before `today` that gets it from a preset
 * (through the Weekly Schedule or a Day Override) and isn't frozen yet. Call it
 * before anything that changes a preset, the schedule or an override, so past
 * Days keep the Target they had.
 */
export async function freezePastDays(db: Queryable, userId: number, today: string): Promise<void> {
  await db.query(
    `WITH first_day AS (
       SELECT LEAST(
         (SELECT min(effective_from) FROM weekly_schedule WHERE user_id = $1),
         (SELECT min(day) FROM day_overrides WHERE user_id = $1)
       ) AS day
     ),
     past AS (
       SELECT g::date AS day
         FROM first_day, generate_series(first_day.day::timestamp, ($2::date - 1)::timestamp, interval '1 day') AS g
     )
     INSERT INTO day_targets (user_id, day, protein, carbohydrate, fat, calories)
     SELECT $1, past.day, p.protein, p.carbohydrate, p.fat, p.calories
       FROM past
       LEFT JOIN day_overrides o ON o.user_id = $1 AND o.day = past.day
       LEFT JOIN weekly_schedule s
         ON s.user_id = $1 AND s.weekday = extract(isodow FROM past.day) AND s.effective_from <= past.day
       JOIN target_presets p ON p.user_id = $1 AND p.name = COALESCE(o.preset_name, s.preset_name)
     ON CONFLICT (user_id, day) DO NOTHING`,
    [userId, today],
  );
}

/** Where a preset-system Target comes from: a frozen Day Target, a Day Override or the Weekly Schedule. */
export type PresetTargetSource = { kind: "day_target" } | { kind: "override" | "schedule"; presetName: PresetName };

/**
 * The Target a Day gets from the preset system: its frozen Day Target, else its
 * Day Override's preset, else its weekday's preset in the Weekly Schedule.
 * Null when none of those apply.
 */
export async function presetTargetOn(db: Queryable, userId: number, day: string): Promise<Nutrition | null> {
  return (await presetTargetWithSourceOn(db, userId, day))?.target ?? null;
}

/** `presetTargetOn`, with where the Target comes from. */
export async function presetTargetWithSourceOn(
  db: Queryable,
  userId: number,
  day: string,
): Promise<{ target: Nutrition; source: PresetTargetSource } | null> {
  const { rows } = await db.query<TargetRow & { rank: number; preset_name: string | null }>(
    `SELECT rank, preset_name, protein, carbohydrate, fat, calories FROM (
       SELECT 1 AS rank, NULL::text AS preset_name, protein, carbohydrate, fat, calories
         FROM day_targets WHERE user_id = $1 AND day = $2
       UNION ALL
       SELECT 2, o.preset_name, p.protein, p.carbohydrate, p.fat, p.calories
         FROM day_overrides o JOIN target_presets p ON p.user_id = o.user_id AND p.name = o.preset_name
        WHERE o.user_id = $1 AND o.day = $2
       UNION ALL
       SELECT 3, s.preset_name, p.protein, p.carbohydrate, p.fat, p.calories
         FROM weekly_schedule s JOIN target_presets p ON p.user_id = s.user_id AND p.name = s.preset_name
        WHERE s.user_id = $1 AND s.weekday = $3 AND s.effective_from <= $2
     ) AS candidates
     ORDER BY rank
     LIMIT 1`,
    [userId, day, weekdayOf(day)],
  );
  const row = rows[0];
  if (!row) return null;
  const source: PresetTargetSource =
    row.rank === 1 ? { kind: "day_target" } : { kind: row.rank === 2 ? "override" : "schedule", presetName: row.preset_name! };
  return { target: toTarget(row), source };
}
