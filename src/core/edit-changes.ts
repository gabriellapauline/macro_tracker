import type { Db, Queryable } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import { budgetLines } from "./budget.ts";
import { dayOf } from "./days.ts";
import { entriesNamed, plain } from "./edit-replies.ts";
import type { StoredFoodEntry } from "./edit-store.ts";
import { dayTotal, type FoodEntry } from "./meal-store.ts";
import type { EditChange, FoodEntryEstimate } from "./model-port.ts";
import { DAY_TOTAL_RESERVE } from "./log-food-entries.ts";
import { dayTotalLine, editButtonLabel, editFailed, formatDay, TELEGRAM_MAX_MESSAGE_LENGTH } from "./replies.ts";
import { ensureUser } from "./users.ts";

/**
 * How the changes of one Edit are applied, whatever their kinds.
 *
 * 1. **Plan** (writes nothing): each change goes to the handler of its kind, in
 *    the fixed order below. A handler either refuses the change (with a reason)
 *    or returns a `Part`: its bullet, the Days it touches and how to write it.
 *    A refusal fails the whole Edit, so nothing is changed.
 * 2. **Write**: the caller runs every Part's `write` inside the one transaction
 *    that applies an Edit at most once. A write that can't happen throws
 *    `PartFailed`, which rolls the whole transaction back.
 * 3. **Reply**: one bullet per Part, then the total and Budget of every Day touched.
 *
 * To make a new kind of change work, add one handler (a file in
 * `edit-handlers/`) and register it in `edit-handlers/index.ts`. A kind with no
 * handler is "coming soon": the Edit applies nothing.
 */

/** Every kind of change that is applied as a Part. An ambiguous reading is a question, not a Part. */
export type PartKind = Exclude<EditChange["kind"], "ambiguous">;

/** A change that is applied as a Part. */
export type PartChange = Extract<EditChange, { kind: PartKind }>;

/**
 * The order changes are applied in, whatever order they were read in: the Food
 * comes first (the rest is about the corrected Food), adding comes before
 * deleting and moving (so a move can name a Food the same Edit adds), and
 * moving comes last (so every other change is made on the Day it was logged).
 */
export const APPLY_ORDER = ["food", "portion", "nutrition", "preparation", "note", "add", "delete", "move"] as const satisfies readonly PartKind[];
// Fails to compile when a kind of change has no place in the order.
const everyKindHasAPlace: Exclude<PartKind, (typeof APPLY_ORDER)[number]> extends never ? true : never = true;
void everyKindHasAPlace;

/** A Food Entry that gets an Edit button on the reply. */
export type EditableEntry = { id: string; name: string };

/** What a Part's write did, or false when it couldn't be done (a Food Entry or Meal it needs is gone). */
export type Written = false | { edit?: EditableEntry[]; gone?: string[] };

/** One change, planned. */
export type Part = {
  /** The reply's bullet for it, starting with its emoji. May span lines. */
  bullet: string;
  /** The Days whose total it changes, as YYYY-MM-DD. */
  days: string[];
  /**
   * Writes it. Runs inside the Edit's transaction, after the Parts before it.
   * `edit` lists the Food Entries to put an Edit button on, `gone` those it deleted.
   */
  write(tx: Queryable): Promise<Written>;
};

/** What a handler gives for a change: a Part, or the reason it can't be applied. */
export type Planned = Part | { refused: string };

/** Everything a handler may need. Single-use: handlers change it as they plan, so make a new one to plan again. */
export type EditContext = {
  db: Db;
  userId: number;
  now: Date;
  /** The Food Entry whose Edit button was tapped. */
  tappedId: string;
  /** Its Meal and that Meal's Day, which hold even after the Edit deletes the tapped Food Entry. */
  mealId: string;
  day: string;
  /**
   * The Food Entries of its Meal as the Edit leaves them so far. Handlers update
   * it as they plan (see setEntry), so each change is planned on top of the ones before it.
   */
  meal: StoredFoodEntry[];
  /** Food Entries this Edit makes a Nutrition Correction for. */
  corrected: Set<string>;
  /** Whether this Edit deletes the whole Meal. */
  mealDeleted: boolean;
  /**
   * Looks Foods up as a new Meal's are: the User's Nutrition Corrections, label
   * photos, brand searches (capped per call) and the government databases.
   * Writes nothing to the User's log, so a handler may call it while planning;
   * it only stores the Official Sources it finds, a cache shared by every User.
   */
  resolveFoods(estimates: FoodEntryEstimate[]): Promise<FoodEntry[]>;
  /**
   * Ids of the Food Entries in `meal` that this Edit adds. They sit in `meal` under
   * placeholder ids until the add is written, which then gives the very same
   * entry objects their real ids; so a later change that keeps the entry it planned
   * with (a move, a delete) reads the real id when it writes. Never read an id at plan time to write with.
   */
  added: Set<string>;
};

/**
 * The Food Entries of the Meal that a name in the Edit means. When a Food this
 * same Edit adds has the same name as one already logged ("also had a coke zero"
 * in a Meal with a Coke Zero), the added one is meant: it is what the User has
 * just been talking about. Only for the same name: a partial match ("rice" for
 * "Chicken rice" and an added "Fried rice") stays ambiguous, so a swap never
 * removes the Food it just added. Ties between several added ones stay ambiguous.
 *
 * `prefer` is the side the User means: a move means what was just added ("also
 * had a coke yesterday"), a delete means what was already logged ("replace the
 * coke with a bigger coke" must not remove the new one).
 */
export function entriesNamedInEdit(ctx: EditContext, name: string, prefer: "added" | "logged" = "added"): StoredFoodEntry[] {
  const matches = entriesNamed(ctx.meal, name);
  const sameName = matches.every((e) => plain(e.name) === plain(name));
  const preferred = matches.filter((e) => ctx.added.has(e.id) === (prefer === "added"));
  return sameName && preferred.length > 0 ? preferred : matches;
}

/** The tapped Food Entry as the Edit leaves it so far. */
export function tappedEntry(ctx: EditContext): StoredFoodEntry {
  return ctx.meal.find((e) => e.id === ctx.tappedId)!;
}

/** Replaces a Food Entry of the working Meal, so later changes are planned against it. */
export function setEntry(ctx: EditContext, entry: StoredFoodEntry): void {
  ctx.meal = ctx.meal.map((e) => (e.id === entry.id ? entry : e));
}

/** The handler of one kind of change. */
export type Handler<C extends PartChange> = {
  /** Names the change when it fails, e.g. "🗑️ remove coke". */
  label(change: C, ctx: EditContext): string;
  plan(change: C, ctx: EditContext): Promise<Planned>;
};

export type Handlers = { [K in PartKind]?: Handler<Extract<PartChange, { kind: K }>> };

/** A change planned, with the name it is told to the User by. */
export type PlannedPart = Part & { label: string };

export type Plan = { parts: PlannedPart[] } | { failure: string };

/** The kinds of change that have no handler yet. */
export function notBuilt(handlers: Handlers, changes: EditChange[]): PartKind[] {
  return changes.flatMap((c) => (c.kind !== "ambiguous" && !handlers[c.kind] ? [c.kind] : []));
}

/** Plans the changes in the fixed order. The first one that can't be applied fails the whole Edit. */
export async function planChanges(handlers: Handlers, ctx: EditContext, changes: PartChange[]): Promise<Plan> {
  const ordered = [...changes].sort((a, b) => APPLY_ORDER.indexOf(a.kind) - APPLY_ORDER.indexOf(b.kind));
  const parts: PlannedPart[] = [];
  for (const change of ordered) {
    const handler = handlers[change.kind] as Handler<typeof change> | undefined;
    if (!handler) throw new Error(`No handler for ${change.kind}: the caller must answer "coming soon" first`);
    const label = handler.label(change, ctx);
    const planned = await handler.plan(change, ctx);
    if ("refused" in planned) return { failure: editFailed(label, planned.refused) };
    parts.push({ ...planned, label });
  }
  // The one reply must fit Telegram's limit with the Day totals after it; found out now, as a reply refused after writing leaves the User unconfirmed.
  // Each Day touched gets a total and Budget lines, longer when the Day is named.
  const days = new Set(parts.flatMap((p) => p.days)).size;
  if (parts.map((p) => p.bullet).join("\n").length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE * Math.max(days, 1) * (days > 1 ? 2 : 1)) {
    return { failure: editFailed("the reply", TOO_MANY_FOODS_REASON) };
  }
  return { parts };
}

export const TOO_MANY_FOODS_REASON = "it would be too long to send, so send fewer changes at once";

/** One add change for all the Foods the changes add, so they share a lookup (and its search cap). */
export function mergeAdds<C extends EditChange>(changes: C[]): C[] {
  const adds = changes.filter((c): c is Extract<C, { kind: "add" }> => c.kind === "add");
  if (adds.length < 2) return changes;
  const merged = { kind: "add", foodEntries: adds.flatMap((a) => a.foodEntries) } as unknown as C;
  return [...changes.filter((c) => c.kind !== "add"), merged];
}

/** A write that couldn't be done. Thrown inside the Edit's transaction, so it rolls back. */
export class PartFailed extends Error {
  /** The reply that names the part. */
  readonly failure: string;
  constructor(failure: string) {
    super(failure);
    this.failure = failure;
  }
}

/** What the parts' writes did, together. */
export type EditOutcome = { edit: EditableEntry[]; gone: Set<string> };

/** Writes every part in order. Throws PartFailed, naming the part, when one can't be written. */
export async function writeParts(tx: Queryable, parts: PlannedPart[]): Promise<EditOutcome> {
  const outcome: EditOutcome = { edit: [], gone: new Set() };
  for (const part of parts) {
    const written = await part.write(tx);
    if (!written) throw new PartFailed(editFailed(part.label, "it is no longer there (it may have been deleted already)"));
    outcome.edit.push(...(written.edit ?? []));
    for (const id of written.gone ?? []) outcome.gone.add(id);
  }
  return outcome;
}

/**
 * The one reply to an applied Edit: a bullet per part, then the total and
 * Budget of each Day touched, with an Edit button for each Food Entry left to edit.
 */
export async function appliedReply(
  db: Queryable,
  message: { userId: number; now: Date },
  parts: PlannedPart[],
  outcome: EditOutcome,
): Promise<Reply> {
  const days = [...new Set(parts.flatMap((p) => p.days))].sort();
  const text = [parts.map((p) => p.bullet).filter(Boolean).join("\n"), "", ...(await dayLines(db, message, days))].join("\n");
  // One button per Food Entry, in the order first listed, with the latest name (a Food Correction renames it).
  const byId = new Map<string, EditableEntry>();
  for (const entry of outcome.edit) if (!outcome.gone.has(entry.id)) byId.set(entry.id, entry);
  const buttons: InlineButton[][] = [...byId.values()].map((entry) => [editButton(entry)]);
  return buttons.length > 0 ? { text, buttons } : { text };
}

/** The Edit button for a Food Entry. Its data stays well under Telegram's 64-byte limit. */
export function editButton(entry: { id: string; name: string }): InlineButton {
  return { text: editButtonLabel(entry.name), data: `edit:${entry.id}` };
}

/**
 * The total and Budget lines of each Day, as in a Meal reply. A Day other than
 * the User's today is named; with several Days, every one is.
 */
export async function dayLines(db: Queryable, message: { userId: number; now: Date }, days: string[]): Promise<string[]> {
  const { userId } = message;
  const today = dayOf(message.now, (await ensureUser(db, userId)).timeZone);
  const lines: string[] = [];
  for (const day of days) {
    const total = await dayTotal(db, userId, day);
    const daysAgo = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
    const named = days.length > 1 || daysAgo > 0;
    lines.push(dayTotalLine(total, named ? { day, daysAgo } : undefined));
    for (const budget of await budgetLines(db, userId, day, total)) {
      lines.push(named ? budget.replace(/^Budget/, `Budget (${formatDay(day)})`) : budget);
    }
  }
  return lines;
}
