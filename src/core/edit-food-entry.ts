import type { PackagedFoodPort } from "./packaged-food-port.ts";
import type { Db, Queryable } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import {
  isCancel,
  isClearlyAnEdit,
  normalise,
  readDelete,
  readSimplePortion,
} from "./edit-replies.ts";
import {
  appliedReply,
  dayLines,
  editButton,
  mergeAdds,
  notBuilt,
  PartFailed,
  planChanges,
  writeParts,
  type EditContext,
  type PartChange,
  type PlannedPart,
} from "./edit-changes.ts";
import { HANDLERS } from "./edit-handlers/index.ts";
import {
  clearPendingEdit,
  findFoodEntry,
  findPendingEdit,
  findEditReply,
  latestEditReply,
  mealFoodEntries,
  recordEditReply,
  startPendingEdit,
  type StoredFoodEntry,
  takePendingEdit,
} from "./edit-store.ts";
import {
  askCorrectionChoice,
  clearCorrectionChoice,
  findCorrectionChoice,
  mergeFacts,
  takeCorrectionChoice,
} from "./nutrition-corrections.ts";
import { dayOf } from "./days.ts";
import { rescale } from "./edit-handlers/portion.ts";
import type { GovernmentDatabasePort } from "./government-database-port.ts";
import type { EditChange, EditReading, ModelPort } from "./model-port.ts";
import { isTargetRequest } from "./set-target.ts";
import { ensureUser } from "./users.ts";
import {
  CORRECTION_NOT_WAITING,
  CORRECTION_NUTRITION_BUTTON,
  CORRECTION_PORTION_BUTTON,
  editComingSoon,
  EDIT_ALREADY_MADE,
  EDIT_CANCELLED,
  EDIT_EXPIRED,
  editPrompt,
  FOOD_ENTRY_NOT_FOUND,
  foodNotUnderstood,
  nutritionNotUnderstood,
  portionNotUnderstood,
  TAP_EDIT_FIRST,
  whichCorrection,
} from "./replies.ts";

/**
 * Editing a logged Food Entry. Tapping Edit starts a pending edit; the User's
 * next text message is read as that edit: a Portion Correction, or deleting
 * the Food Entry or its whole Meal. Every change in the reply is applied together
 * or not at all (see edit-changes.ts).
 *
 * A pending edit is used up by the next text message, whatever it says, so an
 * edit that isn't understood never traps later Meals. It is cancelled by any
 * command or "cancel", replaced by tapping another Edit, and expires after
 * EDIT_WINDOW_MS, so a forgotten tap can't swallow a Meal sent later. A late
 * reply that can only be an edit ("half", "delete") gets told the edit expired
 * instead of being logged as a Meal. If applying the edit fails before anything
 * is written (the model or database is down), the edit stays pending so the
 * User can retry; once written, it can't be applied twice.
 *
 * The message that uses up a pending edit is recorded, so it is handled once
 * per Telegram message: if the same message reaches the bot again, it changes
 * nothing and isn't logged as a Meal. (#28 already skips an update Telegram
 * sends again; this also holds if the same message comes in another update.)
 * If the User sends the same reply again soon after it changed something, they
 * are told the change was already made, rather than it being logged as a Meal.
 */

/** How long after tapping Edit the next message still counts as the edit. */
export const EDIT_WINDOW_MS = 15 * 60_000;

/** How late a reply in the Food Entry's own unit ("2 plates") is still taken as a late edit, not a Meal. */
const LATE_REPLY_MS = 60 * 60_000;

type Deps = { db: Db; model: ModelPort; governmentDatabase?: GovernmentDatabasePort; packagedFoods?: PackagedFoodPort };

/** The User's message read as the edit. */
type EditMessage = { userId: number; messageId: number; text: string; now: Date };

export { editButton };

/** Handles a tap on an Edit button: checks the Food Entry is the User's and asks what to change. */
export async function startEdit(deps: Deps, tap: { userId: number; data: string; now: Date }): Promise<Reply[]> {
  // Ids are bigint; more than 18 digits can't be one of ours and would overflow the query.
  const match = /^edit:(\d{1,18})$/.exec(tap.data);
  const entry = match ? await findFoodEntry(deps.db, tap.userId, match[1]!) : null;
  if (!entry) return [{ text: FOOD_ENTRY_NOT_FOUND }];
  await startPendingEdit(deps.db, tap.userId, entry.id, tap.now);
  // A new Edit replaces any question about an earlier reply.
  await clearCorrectionChoice(deps.db, tap.userId);
  return [{ text: editPrompt(entry) }];
}

/**
 * Applies the User's message as the edit they started, if one is pending.
 * Returns null when there is none, so the message is handled as usual.
 */
export async function continueEdit(deps: Deps, message: EditMessage): Promise<Reply[] | null> {
  const { db } = deps;
  const { userId } = message;
  const text = message.text.trim();
  // The same message again: it was handled when it first came, and must not use up a newer tap.
  const earlier = await findEditReply(db, userId, message.messageId);
  if (earlier) return alreadyHandled(earlier);
  const pending = await findPendingEdit(db, userId);
  // Commands and Target requests aren't edits: they cancel a pending one and are handled as usual.
  if (text.startsWith("/") || isTargetRequest(text)) {
    if (pending) await clearPendingEdit(db, userId);
    return null;
  }
  if (!pending) {
    if (await isResentEdit(db, message)) return [{ text: EDIT_ALREADY_MADE }];
    // "half" or "remove the coke" without a tap is still an edit; never log it as a Meal.
    return isClearlyAnEdit(text) ? [{ text: TAP_EDIT_FIRST }] : null;
  }

  // Taps carry the server's time and messages Telegram's send time, so after
  // downtime a reply can look older than its tap. Either way round, a big gap
  // means the message isn't a fresh reply to the edit prompt.
  const elapsed = Math.abs(message.now.getTime() - pending.startedAt.getTime());
  const entry = await findFoodEntry(db, userId, pending.foodEntryId);
  if (!entry || elapsed > EDIT_WINDOW_MS) {
    // A late "half", "delete" or "2 plates" is still meant as the edit, so don't log it as a Meal.
    // Past LATE_REPLY_MS, "2 plates" is more likely a new Meal.
    const meantAsEdit =
      isClearlyAnEdit(text) ||
      (entry !== null && elapsed <= LATE_REPLY_MS && readSimplePortion(entry.quantity, text) !== null);
    const replies = isCancel(text) ? [{ text: EDIT_CANCELLED }] : meantAsEdit ? [{ text: EDIT_EXPIRED }] : null;
    await db.transaction(async (tx) => {
      await clearPendingEdit(tx, userId);
      // Logged as a Meal otherwise: that message didn't use the edit.
      if (replies) await recordEditReply(tx, userId, editReply(message, false));
    });
    return replies;
  }

  // An edit that changes something uses up the pending edit in its own transaction
  // (see writeOnce). Any other outcome uses it up here. If the model or database
  // fails first, the edit stays pending, so the User's retry is still the edit.
  const replies = isCancel(text) ? [{ text: EDIT_CANCELLED }] : await applyEdit(deps, message, entry);
  // Only this Food Entry's edit: a newer tap made meanwhile must survive.
  await db.transaction(async (tx) => {
    if (await takePendingEdit(tx, userId, entry.id)) await recordEditReply(tx, userId, editReply(message, false));
  });
  return replies;
}

/** The answer to a message that already used up an edit. A change is confirmed, in case its first reply never arrived. */
function alreadyHandled(earlier: { applied: boolean }): Reply[] {
  return earlier.applied ? [{ text: EDIT_ALREADY_MADE }] : [];
}

function editReply(message: EditMessage, applied: boolean) {
  return { messageId: message.messageId, reply: normalise(message.text), applied, receivedAt: message.now };
}

/**
 * Whether the User sent the reply that last changed something again, soon
 * after: most likely because the bot seemed slow, not as a new Meal.
 */
async function isResentEdit(db: Db, message: EditMessage): Promise<boolean> {
  const last = await latestEditReply(db, message.userId);
  if (!last?.applied || last.reply !== normalise(message.text)) return false;
  return Math.abs(message.now.getTime() - last.receivedAt.getTime()) <= EDIT_WINDOW_MS;
}

/**
 * Reads the Edit with one model call, then applies every change it asks for,
 * together or not at all. A kind of change that isn't built yet, anywhere in the
 * reading, means "coming soon" and nothing is applied.
 */
async function applyEdit(deps: Deps, message: EditMessage, entry: StoredFoodEntry): Promise<Reply[]> {
  const reading = await readEdit(deps, message, entry);
  if (reading.kind === "unclear") return [{ text: portionNotUnderstood(entry.name) }];

  const { changes } = reading;
  const unbuilt = notBuilt(HANDLERS, changes);
  if (unbuilt.length > 0) return [{ text: editComingSoon(unbuilt) }];

  const ambiguous = changes.filter((c): c is Extract<EditChange, { kind: "ambiguous" }> => c.kind === "ambiguous");
  const others = mergeAdds(changes.filter((c): c is PartChange => c.kind !== "ambiguous"));
  // Two questions at once can't be asked.
  if (ambiguous.length > 1) return [{ text: portionNotUnderstood(entry.name) }];
  // Two portions (or two nutrition fixes) would be applied one on top of the other: more likely misread than meant.
  const count = (kind: EditChange["kind"]) => changes.filter((c) => c.kind === kind).length;
  if (count("portion") > 1 || count("nutrition") > 1) return [{ text: portionNotUnderstood(entry.name) }];
  // Likewise two Food Corrections, and a delete of the Food Entry being renamed, and a Preparation, portion or nutrition fix for several new Foods, which would change only the first.
  const foods = changes.filter((c): c is Extract<EditChange, { kind: "food" }> => c.kind === "food");
  const deletesTappedOrMeal = changes.some((c) => c.kind === "delete" && c.target !== "named");
  if (foods.length > 1 || (foods[0] && deletesTappedOrMeal) || (foods[0] && foods[0].foods.length > 1 && (count("portion") > 0 || count("nutrition") > 0 || count("preparation") > 0))) {
    return [{ text: foodNotUnderstood(entry.name) }];
  }
  // The question previews the answer on the Food Entry as logged, which another portion or nutrition change would make untrue.
  // Nor does it make sense to ask about a Food Entry the same reply deletes.
  const deletesTapped = (c: PartChange) => c.kind === "delete" && c.target !== "named";
  if (ambiguous.length === 1 && others.some((c) => c.kind === "portion" || c.kind === "nutrition" || c.kind === "food" || deletesTapped(c))) {
    return [{ text: portionNotUnderstood(entry.name) }];
  }

  const ctx = await editContext(deps, message, entry);
  const plan = await planChanges(HANDLERS, ctx, others);
  if ("failure" in plan) return [{ text: plan.failure }];
  if (ambiguous[0]) return askWhichCorrection(deps, message, entry, ambiguous[0], others, plan.parts);

  const { replies } = await commit(deps, message, plan.parts, {
    once: (tx) => takePendingEdit(tx, message.userId, entry.id),
    record: (tx) => recordEditReply(tx, message.userId, editReply(message, true)),
    whenUsed: () => unwritten(deps.db, message),
  });
  return replies;
}

/** The state handlers plan against: the tapped Food Entry's Meal as it is now. */
async function editContext(deps: Deps, message: { userId: number; now: Date }, entry: StoredFoodEntry): Promise<EditContext> {
  const { db, model, governmentDatabase, packagedFoods } = deps;
  return { db, model, governmentDatabase, packagedFoods, userId: message.userId, now: message.now, tappedId: entry.id, mealId: entry.mealId, day: entry.day, corrected: new Set(), created: new Map(), mealDeleted: false, added: new Set(), meal: await mealFoodEntries(db, message.userId, entry.mealId) };
}

/**
 * Writes the planned parts in one transaction with `once`, which uses up what
 * lets the Edit apply (its pending edit, or the question it asked), so the
 * Edit is applied at most once, even if the reply arrives twice. If any part
 * can't be written the transaction rolls back and the reply names that part.
 * `applied` is whether anything changed.
 */
async function commit(
  deps: Deps,
  message: { userId: number; now: Date },
  parts: PlannedPart[],
  how: {
    once: (tx: Queryable) => Promise<boolean>;
    /** Run in the same transaction once everything is written. */
    record?: (tx: Queryable) => Promise<void>;
    /** The reply when `once` found the Edit already used up. */
    whenUsed: () => Promise<Reply[]>;
  },
): Promise<{ replies: Reply[]; applied: boolean }> {
  let outcome;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      if (!(await how.once(tx))) return null;
      const written = await writeParts(tx, parts);
      await how.record?.(tx);
      return written;
    });
  } catch (error) {
    if (error instanceof PartFailed) return { replies: [{ text: error.failure }], applied: false };
    throw error;
  }
  if (!outcome) return { replies: await how.whenUsed(), applied: false };
  return { replies: [await appliedReply(deps.db, message, parts, outcome)], applied: true };
}

/**
 * The model reads every Edit, in one call. Only when it can't be called (the
 * daily limit is reached, or the call fails) do the local readers stand in,
 * for the replies they can read; otherwise the failure goes on as before, with
 * the Edit still pending.
 */
async function readEdit(deps: Deps, message: EditMessage, entry: StoredFoodEntry): Promise<EditReading> {
  const text = message.text.trim();
  const others = (await mealFoodEntries(deps.db, message.userId, entry.mealId)).filter((e) => e.id !== entry.id);
  const timeZone = (await ensureUser(deps.db, message.userId)).timeZone;
  try {
    return await deps.model.readEdit({
      foodEntry: {
        name: entry.name,
        quantity: entry.quantity,
        protein: entry.protein,
        carbohydrate: entry.carbohydrate,
        fat: entry.fat,
        calories: entry.calories,
        source: entry.provenance === "official" && entry.sourceKind === "unofficial" ? "unofficial" : entry.provenance,
      },
      otherFoodEntries: others.map((e) => e.name),
      mealDay: entry.day,
      today: dayOf(message.now, timeZone),
      text,
    });
  } catch (error) {
    const local = readLocally(entry, text);
    if (local) return local;
    throw error;
  }
}

/** The reply read without the model: a deletion or a simple portion, the only things it can read. */
function readLocally(entry: StoredFoodEntry, text: string): EditReading | null {
  const deletion = readDelete(text);
  if (deletion) return { kind: "changes", changes: [{ kind: "delete", ...deletion }] };
  const portion = readSimplePortion(entry.quantity, text);
  return portion ? { kind: "changes", changes: [{ kind: "portion", ...portion }] } : null;
}

/**
 * The reply when nothing was written because the Edit was used up already, so
 * the User is never left without an answer. Used up by this same message,
 * handled twice at once, it isn't expired.
 */
async function unwritten(db: Db, message: { userId: number; messageId?: number }): Promise<Reply[]> {
  const earlier = message.messageId === undefined ? null : await findEditReply(db, message.userId, message.messageId);
  return earlier ? alreadyHandled(earlier) : [{ text: EDIT_EXPIRED }];
}

/**
 * The reply reads as a new portion and as new nutrition: asks which was meant and
 * changes nothing until the User answers (see chooseCorrection). The Edit's other
 * changes, already checked, wait with the question and are applied with the answer.
 * If either reading is unusable the question makes no sense, so nothing changes and
 * the User is asked to try again.
 */
async function askWhichCorrection(
  deps: Deps,
  message: EditMessage,
  entry: StoredFoodEntry,
  reading: Extract<EditChange, { kind: "ambiguous" }>,
  others: PartChange[],
  otherParts: PlannedPart[],
): Promise<Reply[]> {
  const portion = rescale(entry, reading.portion);
  const nutrition = mergeFacts(entry, reading.facts);
  // The model wasn't sure, so a reading that stands alone isn't applied: least of all a stored Nutrition Correction.
  if (!portion || !nutrition) return [{ text: portionNotUnderstood(entry.name) }];
  await askCorrectionChoice(deps.db, message.userId, {
    foodEntryId: entry.id,
    portion: reading.portion,
    facts: reading.facts,
    others,
    askedAt: message.now,
  });
  return [
    {
      text: whichCorrection(entry, portion, reading.facts, otherParts.map((p) => p.label)),
      buttons: [[CORRECTION_PORTION_BUTTON, CORRECTION_NUTRITION_BUTTON]],
    },
  ];
}

/** Whether a button tap answers the question "portion or nutrition?". */
export function isCorrectionButton(data: string): boolean {
  return data === CORRECTION_PORTION_BUTTON.data || data === CORRECTION_NUTRITION_BUTTON.data;
}

/** The User's tap on "Portion" or "Nutrition". */
export function chooseCorrection(deps: Deps, tap: { userId: number; data: string; now: Date }): Promise<Reply[]> {
  return applyChoice(deps, tap, tap.data === CORRECTION_PORTION_BUTTON.data ? "portion" : "nutrition").then((r) => r.replies);
}

/**
 * The User's next message while the question "portion or nutrition?" waits: "portion" or
 * "nutrition" answers it. Anything else (a command, a Meal) drops the question and is
 * handled as usual, so null; so does an expired question.
 */
export async function continueCorrectionChoice(
  deps: Deps,
  message: { userId: number; messageId: number; text: string; now: Date },
): Promise<Reply[] | null> {
  // The same answer delivered again: it was applied when it first came.
  const earlier = await findEditReply(deps.db, message.userId, message.messageId);
  if (earlier) return alreadyHandled(earlier);
  const pending = await findCorrectionChoice(deps.db, message.userId);
  if (!pending) return null;
  const text = message.text.trim();
  if (isCancel(text)) {
    await clearCorrectionChoice(deps.db, message.userId);
    return [{ text: EDIT_CANCELLED }];
  }
  const answer = /^(?:the )?(portion|nutrition)(?: correction)?$/.exec(normalise(text))?.[1];
  if (!answer || text.startsWith("/")) {
    await clearCorrectionChoice(deps.db, message.userId);
    return null;
  }
  const { replies, applied } = await applyChoice(deps, message, answer as "portion" | "nutrition");
  await recordEditReply(deps.db, message.userId, editReply(message, applied));
  return replies;
}

function isLate(startedAt: Date, now: Date): boolean {
  return Math.abs(now.getTime() - startedAt.getTime()) > EDIT_WINDOW_MS;
}

/** Applies the answer; `applied` is whether the Food Entry changed. */
async function applyChoice(
  deps: Deps,
  request: { userId: number; now: Date },
  choice: "portion" | "nutrition",
): Promise<{ replies: Reply[]; applied: boolean }> {
  const { db } = deps;
  const { userId } = request;
  const unchanged = (text: string) => ({ replies: [{ text }], applied: false });
  const pending = await findCorrectionChoice(db, userId);
  if (!pending) return unchanged(CORRECTION_NOT_WAITING);
  if (isLate(pending.askedAt, request.now)) {
    await clearCorrectionChoice(db, userId);
    return unchanged(EDIT_EXPIRED);
  }
  const entry = await findFoodEntry(db, userId, pending.foodEntryId);
  if (!entry) {
    await clearCorrectionChoice(db, userId);
    return unchanged(FOOD_ENTRY_NOT_FOUND);
  }
  // The answer joins the Edit's other changes, and all are applied together.
  const chosen: PartChange =
    choice === "portion" ? { kind: "portion", ...pending.portion } : { kind: "nutrition", facts: pending.facts };
  const others = pending.others.filter((c): c is PartChange => c.kind !== "ambiguous");
  const unbuilt = notBuilt(HANDLERS, others);
  if (unbuilt.length > 0) {
    await clearCorrectionChoice(db, userId);
    return unchanged(editComingSoon(unbuilt));
  }
  const plan = await planChanges(HANDLERS, await editContext(deps, request, entry), [chosen, ...others]);
  if ("failure" in plan) {
    await clearCorrectionChoice(db, userId);
    return unchanged(plan.failure);
  }
  // Taking the question and writing happen together, so a doubled tap changes the Food Entry once.
  return commit(deps, request, plan.parts, {
    once: async (tx) => (await takeCorrectionChoice(tx, userId, pending)) !== null,
    whenUsed: async () => [{ text: CORRECTION_NOT_WAITING }],
  });
}

/** The Food Entry the User's pending, unexpired Edit is for, if any; the entry a label photo sent now would fix. */
export async function pendingEditEntry(db: Db, userId: number, now: Date): Promise<StoredFoodEntry | null> {
  const pending = await findPendingEdit(db, userId);
  if (!pending || isLate(pending.startedAt, now)) return null;
  return findFoodEntry(db, userId, pending.foodEntryId);
}

/** A reply that says what changed, followed by the Day's updated total and Budget, as in a Meal reply. */
export async function withDayTotal(db: Db, message: { userId: number; now: Date }, day: string, changed: string): Promise<Reply[]> {
  return [{ text: [changed, "", ...(await dayLines(db, message, [day]))].join("\n") }];
}
