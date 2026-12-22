import type { Queryable } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { findRemovedSources, findSharedSources, findUnconfirmedSources, type OfficialSource, saveOfficialSource, shareSources, type StoredKind } from "./knowledge-store.ts";
import { claimOwnerNotice, releaseOwnerNotice } from "./model-usage-store.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import { formatDay } from "./replies.ts";
import { escapeHtml } from "./view-replies.ts";

/**
 * Guards the Official Sources that Users share (docs/security.md, #56). A label photo or a web search
 * result contributed by one User is used for other Users only if it is credible against the model's
 * Estimate, or a second User's contribution agrees with it, and never once it has been reported.
 */

/** Kinds a User contributes; a government database is not a contribution. */
const CONTRIBUTED_KINDS: readonly StoredKind[] = ["brand", "label_photo", "unofficial"];

/** Which kinds agree with each other: a third-party site's facts are confirmed by another such source, never by a brand's. */
function agreeingKinds(kind: StoredKind | undefined): readonly StoredKind[] {
  return kind === "unofficial" ? ["unofficial"] : ["brand", "label_photo"];
}

/** Two contributions agree when their Calories are within this share of each other, plus the slack. */
const AGREEMENT_TOLERANCE = 0.2;
const AGREEMENT_SLACK_KCAL = 10;
const AGREEMENT_SLACK_GRAMS = 2;

type Contribution = Parameters<typeof saveOfficialSource>[1];

/**
 * Stores a User's contribution. It is shared at once if `credible`, or if it agrees with another User's
 * source that was waiting for it (which is then shared too). Otherwise it is stored for its contributor alone.
 */
export async function contributeSource(
  db: Queryable,
  source: Omit<Contribution, "contributedBy" | "shared">,
  contributor: { userId: number; credible: boolean },
): Promise<OfficialSource | null> {
  // Facts the owner already removed don't come back as a new source.
  const removed = await findRemovedSources(db, source.foodName, agreeingKinds(source.kind));
  if (removed.some((other) => agree(other, source))) return null;
  // Sources waiting for a second User that this one agrees with are confirmed by it, credible or not.
  const waiting = (await findUnconfirmedSources(db, source.foodName, agreeingKinds(source.kind), contributor.userId)).filter((other) => agree(other, source));
  const saved = await saveOfficialSource(db, { ...source, contributedBy: contributor.userId, shared: contributor.credible || waiting.length > 0 });
  // Saved first, so a failed save never shares a source nothing confirmed.
  if (saved && waiting.length > 0) await shareSources(db, waiting.map((other) => other.id));
  return saved;
}

type Facts = Pick<OfficialSource, "calories" | "protein" | "carbohydrate" | "fat"> & { basis?: OfficialSource["basis"] };

/** The same kind of facts (per serving, or per 100 g) with Calories close to each other. */
function agree(a: Facts, b: Facts): boolean {
  if ((a.basis ?? "serving") !== (b.basis ?? "serving")) return false;
  const x = a.calories ?? caloriesFromMacros(a);
  const y = b.calories ?? caloriesFromMacros(b);
  const close = (p: number, q: number, slack: number) => Math.abs(p - q) <= AGREEMENT_TOLERANCE * Math.max(p, q) + slack;
  // Calories alone could be matched by wildly different Macros.
  return (
    close(x, y, AGREEMENT_SLACK_KCAL) &&
    close(a.protein, b.protein, AGREEMENT_SLACK_GRAMS) &&
    close(a.carbohydrate, b.carbohydrate, AGREEMENT_SLACK_GRAMS) &&
    close(a.fat, b.fat, AGREEMENT_SLACK_GRAMS)
  );
}

// Reporting

const REPORT_PREFIX = "rs:";

/** The "🚩 wrong" button for a Food Entry whose Official Source a User contributed; none for any other. */
export function reportButtons(source: { id: string; kind: StoredKind } | undefined): InlineButton[] {
  if (!source || !CONTRIBUTED_KINDS.includes(source.kind)) return [];
  return [{ text: "🚩 wrong", data: `${REPORT_PREFIX}${source.id}` }];
}

export function isReportButton(data: string): boolean {
  return /^rs:\d{1,18}$/.test(data);
}

/**
 * A User reports the Official Source behind one of their Food Entries as wrong: it stops being shared and is
 * used only by its contributor until the owner reviews it. The owner is told, once a Day.
 */
export async function reportSource(
  deps: { db: Queryable; notifyOwner?: (text: string) => Promise<void> },
  report: { userId: number; data: string; now: Date },
): Promise<Reply[]> {
  const { db } = deps;
  const id = report.data.slice(REPORT_PREFIX.length);
  // Only a User who logged a Food Entry with the source can report it.
  const { rows } = await db.query<{ review: OfficialSource["review"] }>(
    `SELECT s.review FROM official_sources s
      WHERE s.id = $1::bigint AND s.kind IN ('brand', 'label_photo', 'unofficial')
        AND EXISTS (SELECT 1 FROM food_entries e JOIN meals m ON m.id = e.meal_id WHERE e.official_source_id = s.id AND m.user_id = $2)`,
    [id, report.userId],
  );
  const review = rows[0]?.review;
  if (review === undefined) return [{ text: "🤷 I can't find that source on your log." }];
  if (review === "removed") return [{ text: "✅ The owner already removed that source, so no one uses it." }];
  if (review === "kept") return [{ text: "🧑‍⚖️ The owner reviewed that source and kept it.\n• Tap Edit on the Food Entry to correct your own numbers" }];
  // The state is checked again here, so an owner's decision made meanwhile is never overwritten.
  const updated = await db.query<{ contributed_by: string | null }>(
    `UPDATE official_sources
        SET shared = false, review = 'reported',
            reported_by = COALESCE(reported_by, $2), reported_at = COALESCE(reported_at, $3)
      WHERE id = $1::bigint AND review IN ('none', 'reported')
      RETURNING contributed_by`,
    [id, report.userId, report.now],
  );
  if (updated.rows.length === 0) return [{ text: "🧑‍⚖️ The owner just reviewed that source, so nothing changed." }];
  await reportTwins(db, id, report);
  await tellOwner(deps, dayOf(report.now, "UTC"));
  // A source from before contributors were recorded has no one to keep using it.
  const who = updated.rows[0]!.contributed_by === null ? "No one uses it" : "Only the User who added it keeps using it";
  return [{ text: `🚩 Thanks, reported.\n• It stops being shared now\n• ${who}, until the owner reviews it` }];
}

/**
 * Sources that were confirmed by agreeing with the reported one say the same, so they are held back too.
 * The owner reviews each, with /sources reported.
 */
async function reportTwins(db: Queryable, id: string, report: { userId: number; now: Date }): Promise<void> {
  const { rows } = await db.query<{ food_name: string; kind: StoredKind; basis: OfficialSource["basis"]; calories: string | null; protein: string; carbohydrate: string; fat: string }>(
    `SELECT food_name, kind, basis, calories, protein, carbohydrate, fat FROM official_sources WHERE id = $1::bigint`,
    [id],
  );
  const row = rows[0];
  if (!row) return;
  const facts = { basis: row.basis, calories: row.calories === null ? null : Number(row.calories), protein: Number(row.protein), carbohydrate: Number(row.carbohydrate), fat: Number(row.fat) };
  const twins = (await findSharedSources(db, row.food_name, agreeingKinds(row.kind))).filter((other) => other.id !== id && agree(other, facts));
  if (twins.length === 0) return;
  await db.query(
    `UPDATE official_sources SET shared = false, review = 'reported', reported_by = $2, reported_at = $3
      WHERE id = ANY($1::bigint[]) AND review = 'none'`,
    [twins.map((twin) => twin.id), report.userId, report.now],
  );
}

async function tellOwner(deps: { db: Queryable; notifyOwner?: (text: string) => Promise<void> }, day: string): Promise<void> {
  if (!deps.notifyOwner) return;
  const notice = { day, kind: "source_reported" };
  try {
    if (!(await claimOwnerNotice(deps.db, notice))) return;
  } catch (error) {
    console.error("Couldn't record the reported-source notice", error);
    return;
  }
  try {
    await deps.notifyOwner("🚩 A shared Official Source was reported.\n• /sources reported lists them");
  } catch (error) {
    console.error("Couldn't tell the owner about a reported source", error);
    await releaseOwnerNotice(deps.db, notice).catch(() => {});
  }
}

// The owner's /sources

/** At most this many reported sources are listed at once. */
const LIST_LIMIT = 15;

const SOURCES_COMMAND = /^\/sources(?:@\w+)?(?:\s+(.*))?$/is;

type ReportedRow = {
  id: string;
  kind: StoredKind;
  site: string | null;
  food_name: string;
  calories: string | null;
  protein: string;
  carbohydrate: string;
  fat: string;
  retrieved_at: Date | string;
  contributed_by: string | null;
  first_name: string | null;
  username: string | null;
  reported_by: string | null;
};

const SOURCES_HELP =
  "📚 Shared Official Sources\n• /sources reported lists reported ones\n• /sources keep &lt;id&gt; shares one again\n• /sources remove &lt;id&gt; stops anyone using it";

/** The owner's `/sources reported`, `/sources keep <id>` and `/sources remove <id>`. Null for any other message. */
export async function ownerSources(db: Queryable, text: string): Promise<Reply | null> {
  const match = SOURCES_COMMAND.exec(text.trim());
  if (!match) return null;
  const args = (match[1] ?? "").trim().split(/\s+/).filter(Boolean);
  const [verb, id] = [args[0]?.toLowerCase(), args[1]];
  if (verb === "reported" && args.length === 1) return listReported(db);
  if ((verb === "keep" || verb === "remove") && args.length === 2 && /^#?\d{1,18}$/.test(id!)) {
    return review(db, verb, id!.replace("#", ""));
  }
  return { text: SOURCES_HELP, html: true };
}

async function listReported(db: Queryable): Promise<Reply> {
  const { rows } = await db.query<ReportedRow>(
    `SELECT s.id, s.kind, s.site, s.food_name, s.calories, s.protein, s.carbohydrate, s.fat, s.retrieved_at, s.contributed_by,
            u.first_name, u.username, s.reported_by
       FROM official_sources s LEFT JOIN users u ON u.telegram_id = s.contributed_by
      WHERE s.review = 'reported'
      ORDER BY s.reported_at, s.id
      LIMIT ${LIST_LIMIT + 1}`,
  );
  if (rows.length === 0) return { text: "✅ No reported sources.", html: true };
  // A reply must fit in one Telegram message, so only the oldest are listed.
  const more = rows.length > LIST_LIMIT;
  const lines = rows.slice(0, LIST_LIMIT).map((row) => {
    const calories = Math.round(row.calories === null ? caloriesFromMacros({ protein: Number(row.protein), carbohydrate: Number(row.carbohydrate), fat: Number(row.fat) }) : Number(row.calories));
    const via = row.kind === "label_photo" ? "🏷️ label photo" : row.kind === "unofficial" ? `🌐 unofficial${row.site ? ` (${escapeHtml(row.site)})` : ""}` : "🔎 web search";
    return `• #${row.id} · ${escapeHtml(row.food_name)} · ${calories} kcal · ${via} by ${contributor(row)} on ${formatDay(dayOf(new Date(row.retrieved_at), "UTC")).replace(/^\w+ /, "")}${row.reported_by ? ` · reported by ${row.reported_by}` : ""}`;
  });
  return {
    text: [`🚩 ${more ? `${LIST_LIMIT}+` : rows.length} reported${more ? ", oldest first" : ""}:`, ...lines, "• /sources keep &lt;id&gt; shares one again", "• /sources remove &lt;id&gt; stops anyone using it"].join("\n"),
    html: true,
  };
}

function contributor(row: ReportedRow): string {
  if (row.contributed_by === null) return "no User";
  const name = row.first_name ? escapeHtml(row.first_name) : "(no name)";
  return `${name}${row.username ? ` (@${escapeHtml(row.username)})` : ""} · ${row.contributed_by}`;
}

/** Keeping shares the source again; removing means no one uses it. Food Entries already logged with it keep it. */
async function review(db: Queryable, verb: "keep" | "remove", id: string): Promise<Reply> {
  const { rows } = await db.query<{ food_name: string }>(
    verb === "keep"
      ? `UPDATE official_sources SET shared = true, review = 'kept' WHERE id = $1::bigint AND review = 'reported' RETURNING food_name`
      : `UPDATE official_sources SET shared = false, review = 'removed' WHERE id = $1::bigint AND review = 'reported' RETURNING food_name`,
    [id],
  );
  if (rows.length === 0) return { text: `🤷 #${id} isn't a reported source. /sources reported lists them.` };
  const name = escapeHtml(rows[0]!.food_name);
  return {
    text:
      verb === "keep"
        ? `✅ Kept #${id} · ${name}\n• Shared with everyone again`
        : `🗑️ Removed #${id} · ${name}\n• No one uses it for new Food Entries\n• Food Entries already logged with it are unchanged`,
    html: true,
  };
}
