import { randomUUID } from "node:crypto";
import type { Queryable } from "../db/db.ts";
import type { Nutrition } from "./nutrition.ts";
import type { ParsedImport } from "./import-parsers.ts";
import { freezePastDays, saveDayTarget, savePreset, setSchedule, type Weekday } from "./preset-store.ts";

/** A Day an import would overwrite: how many Food Entries it holds, and whether its Day Target would change. */
export type Overlap = { day: string; foodEntries: number; target: boolean };

/** The Target Preset the latest imported Target becomes. */
export const IMPORTED_PRESET = "imported";

const EVERY_WEEKDAY: Weekday[] = [1, 2, 3, 4, 5, 6, 7];

/** Days of the import that already have Meals, with how many Food Entries each holds. */
export async function overlappingDays(
  db: Queryable,
  userId: number,
  days: string[],
): Promise<{ day: string; foodEntries: number }[]> {
  if (days.length === 0) return [];
  const { rows } = await db.query<{ day: string; food_entries: string }>(
    `SELECT m.day::text AS day, count(f.id)::text AS food_entries
       FROM meals m LEFT JOIN food_entries f ON f.meal_id = m.id
      WHERE m.user_id = $1 AND m.day = ANY($2::date[])
      GROUP BY m.day ORDER BY m.day`,
    [userId, days],
  );
  return rows.map((r) => ({ day: r.day, foodEntries: Number(r.food_entries) }));
}

/** How long a pending import can be confirmed: the Days it lists are out of date after that. */
export const PENDING_IMPORT_MINUTES = 10;

/** Days of the import whose frozen Day Target an imported Target would overwrite. */
export async function overlappingTargetDays(db: Queryable, userId: number, days: string[]): Promise<string[]> {
  if (days.length === 0) return [];
  const { rows } = await db.query<{ day: string }>(
    `SELECT day::text AS day FROM day_targets WHERE user_id = $1 AND day = ANY($2::date[]) ORDER BY day`,
    [userId, days],
  );
  return rows.map((r) => r.day);
}

/** The Days the import would overwrite: those with Meals, and those whose Day Target it replaces. */
export async function findOverlap(
  db: Queryable,
  userId: number,
  parsed: ParsedImport,
): Promise<{ day: string; foodEntries: number; target: boolean }[]> {
  const meals = await overlappingDays(db, userId, [...new Set(parsed.foodEntries.map((e) => e.day))]);
  const targets = new Set(await overlappingTargetDays(db, userId, parsed.dayTargets.map((t) => t.day)));
  const byDay = new Map(meals.map((m) => [m.day, { ...m, target: targets.has(m.day) }]));
  for (const day of targets) if (!byDay.has(day)) byDay.set(day, { day, foodEntries: 0, target: true });
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Remembers an import awaiting confirmation, replacing any earlier one. `confirmed` are the Days (with what they held)
 * User was shown; the confirming tap may only replace those. Returns the token that its buttons carry.
 */
export async function savePendingImport(
  db: Queryable,
  userId: number,
  parsed: ParsedImport,
  confirmed: { day: string; foodEntries: number; target: boolean }[],
  now: Date,
): Promise<string> {
  const token = randomUUID().slice(0, 8);
  // Other Users' unconfirmed imports past their window are dead weight: clear them as we go.
  await db.query(`DELETE FROM pending_imports WHERE created_at < $1::timestamptz - interval '1 day'`, [now.toISOString()]);
  await db.query(
    `INSERT INTO pending_imports (user_id, parsed, token, created_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET parsed = EXCLUDED.parsed, token = EXCLUDED.token, created_at = EXCLUDED.created_at`,
    [userId, JSON.stringify({ ...parsed, confirmed }), token, now.toISOString()],
  );
  return token;
}

export type PendingImport = { parsed: ParsedImport; confirmed: Overlap[]; expired: boolean };

/**
 * Uses up the User's pending import, so each import is applied at most once. Null if there is none.
 * `"stale"` (and nothing used up) when `token` is not the one the pending import's buttons carry,
 * i.e. the tap is on the prompt of an older file.
 */
export async function takePendingImport(
  db: Queryable,
  userId: number,
  token: string,
  now: Date,
): Promise<PendingImport | "stale" | null> {
  // FOR UPDATE: two taps at once queue up, and only the first finds the import.
  const { rows } = await db.query<{ parsed: ParsedImport & { confirmed: Overlap[] }; token: string; created_at: string | Date }>(
    `SELECT parsed, token, created_at FROM pending_imports WHERE user_id = $1 FOR UPDATE`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  const createdAt = new Date(row.created_at).getTime();
  if (row.token !== token) return "stale";
  await db.query(`DELETE FROM pending_imports WHERE user_id = $1`, [userId]);
  const { confirmed, ...parsed } = row.parsed;
  return { parsed, confirmed, expired: (now.getTime() - createdAt) / 60_000 > PENDING_IMPORT_MINUTES };
}

export async function clearPendingImport(db: Queryable, userId: number): Promise<void> {
  await db.query(`DELETE FROM pending_imports WHERE user_id = $1`, [userId]);
}

/**
 * Removes the Meals (and so the Food Entries) the User logged on `days`.
 *
 * Replacing Days must delete nothing but Meals and Food Entries: Nutrition Corrections, Official
 * Sources, Targets and presets stay (a pending edit on a replaced Food Entry goes with it, since its entry is gone). Nutrition Corrections (ticket #14) belong to the Food, not to a
 * Food Entry; if that table ever references a Food Entry, detach or keep it here before the DELETE.
 */
async function deleteMealsOn(db: Queryable, userId: number, days: string[]): Promise<void> {
  await db.query(`DELETE FROM meals WHERE user_id = $1 AND day = ANY($2::date[])`, [userId, days]);
}

/**
 * Saves the import in the caller's transaction: replaces the Meals on its Days with one Imported Meal per Day,
 * freezes each imported Day's Target, and makes the latest one the "imported" preset on every weekday from `today`.
 */
export async function applyImport(
  tx: Queryable,
  userId: number,
  parsed: ParsedImport,
  today: string,
): Promise<{ days: number; foodEntries: number; targets: number; schedule: "applied" | "ask" | "none"; deferredPreset: Nutrition | null }> {
  const days = [...new Set(parsed.foodEntries.map((e) => e.day))].sort();
  if (days.length > 0) {
    await deleteMealsOn(tx, userId, days);
    // The Day was not eaten at a known time: noon UTC keeps `received_at` on the Day for nearly every time zone.
    const { rows: meals } = await tx.query<{ id: string; day: string }>(
      `INSERT INTO meals (user_id, day, received_at)
       SELECT $1, d, (d::text || 'T12:00:00Z')::timestamptz FROM unnest($2::date[]) AS d
       RETURNING id::text, day::text`,
      [userId, days],
    );
    const mealOf = new Map(meals.map((m) => [m.day, m.id]));
    const position = new Map<string, number>();
    const rows = parsed.foodEntries.map((e) => {
      const next = position.get(e.day) ?? 0;
      position.set(e.day, next + 1);
      return { ...e, mealId: mealOf.get(e.day)!, position: next };
    });
    // Imported rows are never stored as knowledge: they only ever live in food_entries.
    await tx.query(
      `INSERT INTO food_entries (meal_id, position, name, quantity, protein, carbohydrate, fat, calories, provenance)
       SELECT meal_id, position, name, quantity, protein, carbohydrate, fat, calories, 'imported'
         FROM unnest($1::bigint[], $2::int[], $3::text[], $4::text[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[])
           AS t(meal_id, position, name, quantity, protein, carbohydrate, fat, calories)`,
      [
        rows.map((r) => r.mealId),
        rows.map((r) => r.position),
        rows.map((r) => r.name),
        rows.map((r) => r.quantity),
        rows.map((r) => r.protein),
        rows.map((r) => r.carbohydrate),
        rows.map((r) => r.fat),
        rows.map((r) => r.calories),
      ],
    );
  }

  let schedule: "applied" | "ask" | "none" = "none";
  let deferredPreset: Nutrition | null = null;
  const latest = parsed.dayTargets.at(-1);
  if (latest) {
    // Asked before the "imported" preset exists, so a first import is told apart from a later one.
    const established = await hasPresetsOrSchedule(tx, userId);
    // Past Days that take their Target from a preset keep it, before the preset and schedule change.
    await freezePastDays(tx, userId, today);
    for (const { day, target } of parsed.dayTargets) await saveDayTarget(tx, { userId, day, target });
    // A User who has no presets and no schedule yet gets "imported" on every weekday. Anyone else is asked.
    // When their schedule already uses an "imported" preset, new numbers would change their Targets even if they
    // keep the schedule, so the preset is only updated once they choose to use it.
    if (established && (await importedPresetInUse(tx, userId))) {
      deferredPreset = latest.target;
    } else {
      await savePreset(tx, { userId, name: IMPORTED_PRESET, target: latest.target });
    }
    if (established) schedule = "ask";
    else {
      await setSchedule(tx, { userId, weekdays: EVERY_WEEKDAY, presetName: IMPORTED_PRESET, from: today });
      schedule = "applied";
    }
  }
  return { days: days.length, foodEntries: parsed.foodEntries.length, targets: parsed.dayTargets.length, schedule, deferredPreset };
}

/** Whether the Weekly Schedule or a Day Override points at the "imported" preset. */
async function importedPresetInUse(db: Queryable, userId: number): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM weekly_schedule WHERE user_id = $1 AND preset_name = $2
     UNION ALL SELECT 1 FROM day_overrides WHERE user_id = $1 AND preset_name = $2 LIMIT 1`,
    [userId, IMPORTED_PRESET],
  );
  return rows.length > 0;
}

async function hasPresetsOrSchedule(db: Queryable, userId: number): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM target_presets WHERE user_id = $1 UNION ALL SELECT 1 FROM weekly_schedule WHERE user_id = $1
     UNION ALL SELECT 1 FROM day_overrides WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  return rows.length > 0;
}

/** Remembers the schedule choice offered after an import, replacing any earlier one. Returns the token its buttons carry. */
export async function savePendingScheduleChoice(
  db: Queryable,
  userId: number,
  now: Date,
  deferredPreset: Nutrition | null,
): Promise<string> {
  const token = randomUUID().slice(0, 8);
  await db.query(`DELETE FROM pending_schedule_choices WHERE created_at < $1::timestamptz - interval '1 day'`, [now.toISOString()]);
  await db.query(
    `INSERT INTO pending_schedule_choices (user_id, token, deferred_preset, created_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE
       SET token = EXCLUDED.token, deferred_preset = EXCLUDED.deferred_preset, created_at = EXCLUDED.created_at`,
    [userId, token, deferredPreset ? JSON.stringify(deferredPreset) : null, now.toISOString()],
  );
  return token;
}

export async function clearPendingScheduleChoice(db: Queryable, userId: number): Promise<void> {
  await db.query(`DELETE FROM pending_schedule_choices WHERE user_id = $1`, [userId]);
}

/** Uses up the User's schedule choice. `"stale"` (nothing used up) for the buttons of an older import. */
export async function takePendingScheduleChoice(
  db: Queryable,
  userId: number,
  token: string,
  now: Date,
): Promise<{ expired: boolean; deferredPreset: Nutrition | null } | "stale" | null> {
  const { rows } = await db.query<{ token: string; deferred_preset: Nutrition | null; created_at: string | Date }>(
    `SELECT token, deferred_preset, created_at FROM pending_schedule_choices WHERE user_id = $1 FOR UPDATE`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.token !== token) return "stale";
  await db.query(`DELETE FROM pending_schedule_choices WHERE user_id = $1`, [userId]);
  return {
    expired: (now.getTime() - new Date(row.created_at).getTime()) / 60_000 > PENDING_IMPORT_MINUTES,
    deferredPreset: row.deferred_preset,
  };
}

/** Puts the "imported" preset on every weekday from `today`; earlier Days keep their Target. */
export async function useImportedForEveryDay(
  tx: Queryable,
  userId: number,
  today: string,
  deferredPreset: Nutrition | null,
): Promise<void> {
  await freezePastDays(tx, userId, today);
  if (deferredPreset) await savePreset(tx, { userId, name: IMPORTED_PRESET, target: deferredPreset });
  await setSchedule(tx, { userId, weekdays: EVERY_WEEKDAY, presetName: IMPORTED_PRESET, from: today });
}
