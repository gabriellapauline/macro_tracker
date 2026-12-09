import type { Queryable } from "../db/db.ts";
import type { LabelReading } from "./model-port.ts";

/** A label photo the bot has read but the User hasn't yet named the product of. */
export type PendingLabel = {
  reading: LabelReading;
  daysAgo: number;
  receivedAt: Date;
  /** Set when the photo was sent as a correction: the Food Entry the label fixes. */
  foodEntryId?: string;
};

/** Remembers the label the bot asked the User to name, replacing any earlier one. */
export async function startPendingLabel(db: Queryable, userId: number, label: PendingLabel): Promise<void> {
  await db.query(
    `INSERT INTO pending_labels (user_id, reading, days_ago, received_at, food_entry_id) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE
       SET reading = EXCLUDED.reading, days_ago = EXCLUDED.days_ago, received_at = EXCLUDED.received_at,
           food_entry_id = EXCLUDED.food_entry_id`,
    [userId, JSON.stringify(label.reading), label.daysAgo, label.receivedAt.toISOString(), label.foodEntryId ?? null],
  );
}

type Row = { reading: LabelReading; days_ago: number; received_at: string | Date; food_entry_id: string | null };

function toPendingLabel(row: Row): PendingLabel {
  return {
    reading: row.reading,
    daysAgo: row.days_ago,
    receivedAt: new Date(row.received_at),
    ...(row.food_entry_id === null ? {} : { foodEntryId: row.food_entry_id }),
  };
}

/** The User's label waiting for a name, if any, left in place. */
export async function findPendingLabel(db: Queryable, userId: number): Promise<PendingLabel | null> {
  const { rows } = await db.query<Row>(
    `SELECT reading, days_ago, received_at, food_entry_id::text FROM pending_labels WHERE user_id = $1`,
    [userId],
  );
  return rows[0] ? toPendingLabel(rows[0]) : null;
}

/**
 * Uses up the User's label waiting for a name; null if there is none, e.g.
 * because the same answer arrived twice. Each label is handled at most once.
 */
export async function takePendingLabel(db: Queryable, userId: number): Promise<PendingLabel | null> {
  const { rows } = await db.query<Row>(
    `DELETE FROM pending_labels WHERE user_id = $1 RETURNING reading, days_ago, received_at, food_entry_id::text`,
    [userId],
  );
  return rows[0] ? toPendingLabel(rows[0]) : null;
}

export async function clearPendingLabel(db: Queryable, userId: number): Promise<void> {
  await db.query(`DELETE FROM pending_labels WHERE user_id = $1`, [userId]);
}
