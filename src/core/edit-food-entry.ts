import type { Db, Queryable } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import {
  entriesNamed,
  isCancel,
  isClearlyAnEdit,
  normalise,
  readDelete,
  readSimplePortion,
} from "./edit-replies.ts";
import {
  clearPendingEdit,
  deleteFoodEntry,
  deleteMeal,
  findFoodEntry,
  findPendingEdit,
  findEditReply,
  latestEditReply,
  mealFoodEntries,
  recordEditReply,
  startPendingEdit,
  type StoredFoodEntry,
  takePendingEdit,
  updateNutrition,
  updatePortion,
} from "./edit-store.ts";
import {
  askCorrectionChoice,
  clearCorrectionChoice,
  correctionKey,
  findCorrectionChoice,
  mergeFacts,
  saveNutritionCorrection,
  takeCorrectionChoice,
} from "./nutrition-corrections.ts";
import { budgetLines } from "./budget.ts";
import { dayOf } from "./days.ts";
import { dayTotal } from "./meal-store.ts";
import type { EditChange, EditReading, EditTarget, ModelPort, NutritionFix } from "./model-port.ts";
import type { Nutrition } from "./nutrition.ts";
import { isTargetRequest } from "./set-target.ts";
import { ensureUser } from "./users.ts";
import {
  CORRECTION_NOT_WAITING,
  CORRECTION_NUTRITION_BUTTON,
  CORRECTION_PORTION_BUTTON,
  dayTotalLine,
  COMING_SOON_KINDS,
  editComingSoon,
  EDIT_ALREADY_MADE,
  EDIT_CANCELLED,
  EDIT_EXPIRED,
  EDIT_ONE_CHANGE_AT_A_TIME,
  editButtonLabel,
  editPrompt,
  FOOD_ENTRY_NOT_FOUND,
  foodEntryDeleted,
  foodNotInMeal,
  mealDeleted,
  nutritionCorrected,
  nutritionNotUnderstood,
  portionNotUnderstood,
  portionUpdated,
  severalFoodsMatch,
  TAP_EDIT_FIRST,
  whichCorrection,
} from "./replies.ts";

/**
 * Editing a logged Food Entry. Tapping Edit starts a pending edit; the User's
 * next text message is read as that edit: a Portion Correction, or deleting
 * the Food Entry or its whole Meal.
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

/** Longest quantity accepted from the model, so a runaway answer can't flood the reply. */
const MAX_QUANTITY_LENGTH = 60;

/**
 * Plausible range for a Portion Correction's scale. Outside it the reading is
 * almost certainly wrong (e.g. the model returning 300 for "300g" after
 * "1 plate"), and a wrong Day total is worse than asking again.
 */
const MIN_SCALE = 0.01;
const MAX_SCALE = 50;

type Deps = { db: Db; model: ModelPort };

/** The User's message read as the edit. */
type EditMessage = { userId: number; messageId: number; text: string; now: Date };

/** The Edit button for a Food Entry. Its data stays well under Telegram's 64-byte limit. */
export function editButton(entry: { id: string; name: string }): InlineButton {
  return { text: editButtonLabel(entry.name), data: `edit:${entry.id}` };
}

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

/** Kinds of change that are recognised but not applied yet. */
const NOT_BUILT = new Set<EditChange["kind"]>(["food", "preparation", "note", "add", "move"]);

/**
 * Reads the Edit with one model call, then applies what it asks for. Only one
 * change is applied for now; kinds not built yet change nothing.
 */
async function applyEdit(deps: Deps, message: EditMessage, entry: StoredFoodEntry): Promise<Reply[]> {
  const reading = await readEdit(deps, message, entry);
  if (reading.kind === "unclear") return [{ text: portionNotUnderstood(entry.name) }];

  const { changes } = reading;
  const notBuilt = changes.flatMap((c) => (c.kind in COMING_SOON_KINDS ? [c.kind as keyof typeof COMING_SOON_KINDS] : []));
  if (notBuilt.length > 0) return [{ text: editComingSoon(notBuilt) }];
  if (changes.length > 1) return [{ text: EDIT_ONE_CHANGE_AT_A_TIME }];
  return applyChange(deps, message, entry, changes[0]!);
}

async function applyChange(deps: Deps, message: EditMessage, entry: StoredFoodEntry, change: EditChange): Promise<Reply[]> {
  switch (change.kind) {
    case "delete":
      return deleteFor(deps.db, message, entry, change);
    case "portion": {
      const corrected = rescale(entry, change);
      return corrected ? correctPortionTo(deps, message, entry, corrected) : [{ text: portionNotUnderstood(entry.name) }];
    }
    case "nutrition":
      return correctNutrition(deps, message, entry, change.facts);
    case "ambiguous":
      return askWhichCorrection(deps, message, entry, change);
    default:
      // The kinds that aren't built yet were answered before this.
      return [{ text: editComingSoon([change.kind as keyof typeof COMING_SOON_KINDS]) }];
  }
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
        source: entry.provenance,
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
 * Runs `write` in one transaction with using up the pending edit of `tapped`,
 * so the edit is applied at most once, even if the reply arrives twice.
 * "used" means it was applied already or replaced by a newer tap; "missing"
 * that the Food Entry is gone.
 */
async function writeOnce(
  db: Db,
  message: EditMessage,
  tapped: StoredFoodEntry,
  write: (tx: Queryable) => Promise<boolean>,
): Promise<"written" | "used" | "missing"> {
  return db.transaction(async (tx) => {
    if (!(await takePendingEdit(tx, message.userId, tapped.id))) return "used";
    const written = await write(tx);
    await recordEditReply(tx, message.userId, editReply(message, written));
    return written ? "written" : "missing";
  });
}

/**
 * The reply when writeOnce didn't write, so the User is never left without an
 * answer. "used" by this same message, handled twice at once, isn't expired.
 */
async function unwritten(db: Db, message: EditMessage, outcome: "used" | "missing"): Promise<Reply[]> {
  if (outcome === "missing") return [{ text: FOOD_ENTRY_NOT_FOUND }];
  const earlier = await findEditReply(db, message.userId, message.messageId);
  return earlier ? alreadyHandled(earlier) : [{ text: EDIT_EXPIRED }];
}

async function deleteFor(
  db: Db,
  message: EditMessage,
  tapped: StoredFoodEntry,
  request: EditTarget,
): Promise<Reply[]> {
  const { userId } = message;
  if (request.target === "meal") {
    const entries = await mealFoodEntries(db, userId, tapped.mealId);
    const outcome = await writeOnce(db, message, tapped, (tx) => deleteMeal(tx, userId, tapped.mealId));
    if (outcome !== "written") return unwritten(db, message, outcome);
    return withDayTotal(db, message, tapped.day, mealDeleted(entries.map((e) => e.name)));
  }

  let target = tapped;
  if (request.target === "named") {
    const matches = entriesNamed(await mealFoodEntries(db, userId, tapped.mealId), request.name);
    if (matches.length === 0) return [{ text: foodNotInMeal(request.name) }];
    if (matches.length > 1) return [{ text: severalFoodsMatch(request.name) }];
    target = matches[0]!;
  }
  const outcome = await writeOnce(db, message, tapped, (tx) => deleteFoodEntry(tx, userId, target.id));
  if (outcome !== "written") return unwritten(db, message, outcome);
  return withDayTotal(db, message, tapped.day, foodEntryDeleted(target));
}

async function correctPortionTo(
  deps: Deps,
  message: EditMessage,
  entry: StoredFoodEntry,
  corrected: Nutrition & { quantity: string },
): Promise<Reply[]> {
  const outcome = await writeOnce(deps.db, message, entry, (tx) => updatePortion(tx, message.userId, entry.id, corrected));
  if (outcome !== "written") return unwritten(deps.db, message, outcome);
  return portionReply(deps.db, message, entry, corrected);
}

async function portionReply(
  db: Db,
  message: { userId: number; now: Date },
  entry: StoredFoodEntry,
  corrected: Nutrition & { quantity: string },
): Promise<Reply[]> {
  const [updated] = await withDayTotal(db, message, entry.day, portionUpdated({ name: entry.name, ...corrected }));
  return [{ ...updated!, buttons: [[editButton(entry)]] }];
}

/**
 * A Nutrition Correction: fixes the Food Entry and stores the fix for that User's
 * future Food Entries of the Food (see nutrition-corrections.ts), in one transaction.
 */
async function correctNutrition(deps: Deps, message: EditMessage, entry: StoredFoodEntry, facts: NutritionFix): Promise<Reply[]> {
  const corrected = mergeFacts(entry, facts);
  if (!corrected) return [{ text: nutritionNotUnderstood(entry.name) }];
  const outcome = await writeOnce(deps.db, message, entry, (tx) => writeNutrition(tx, message, entry, corrected));
  if (outcome !== "written") return unwritten(deps.db, message, outcome);
  return nutritionReply(deps.db, message, entry, corrected);
}

async function writeNutrition(tx: Queryable, message: { userId: number; now: Date }, entry: StoredFoodEntry, corrected: Nutrition) {
  if (!(await updateNutrition(tx, message.userId, entry.id, corrected))) return false;
  await saveNutritionCorrection(tx, message.userId, { name: entry.name, quantity: entry.quantity, ...corrected }, message.now);
  return true;
}

async function nutritionReply(
  db: Db,
  message: { userId: number; now: Date },
  entry: StoredFoodEntry,
  corrected: Nutrition,
): Promise<Reply[]> {
  const [updated] = await withDayTotal(db, message, entry.day, nutritionCorrected({ name: entry.name, quantity: entry.quantity, ...corrected }, correctionKey(entry.name) !== ""));
  return [{ ...updated!, buttons: [[editButton(entry)]] }];
}

/**
 * The reply reads as a new portion and as new nutrition: asks which was meant and
 * changes nothing until the User answers (see chooseCorrection). If either reading
 * is unusable the question makes no sense, so nothing changes and the User is asked to try again.
 */
async function askWhichCorrection(
  deps: Deps,
  message: EditMessage,
  entry: StoredFoodEntry,
  reading: Extract<EditChange, { kind: "ambiguous" }>,
): Promise<Reply[]> {
  const portion = rescale(entry, reading.portion);
  const nutrition = mergeFacts(entry, reading.facts);
  if (!portion && !nutrition) return [{ text: portionNotUnderstood(entry.name) }];
  // The model wasn't sure, so a reading that stands alone isn't applied: least of all a stored Nutrition Correction.
  if (!portion || !nutrition) return [{ text: portionNotUnderstood(entry.name) }];
  await askCorrectionChoice(deps.db, message.userId, {
    foodEntryId: entry.id,
    portion: reading.portion,
    facts: reading.facts,
    askedAt: message.now,
  });
  return [
    {
      text: whichCorrection(entry, portion, reading.facts),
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
  const portion = choice === "portion" ? rescale(entry, pending.portion) : null;
  const nutrition = choice === "nutrition" ? mergeFacts(entry, pending.facts) : null;
  if (!portion && !nutrition) {
    await clearCorrectionChoice(db, userId);
    return unchanged(choice === "portion" ? portionNotUnderstood(entry.name) : nutritionNotUnderstood(entry.name));
  }
  // Taking the question and writing happen together, so a doubled tap changes the Food Entry once.
  const outcome = await db.transaction(async (tx) => {
    if (!(await takeCorrectionChoice(tx, userId, pending))) return "used";
    const written = portion
      ? await updatePortion(tx, userId, entry.id, portion)
      : await writeNutrition(tx, request, entry, nutrition!);
    return written ? "written" : "missing";
  });
  if (outcome === "used") return unchanged(CORRECTION_NOT_WAITING);
  if (outcome === "missing") return unchanged(FOOD_ENTRY_NOT_FOUND);
  const replies = portion ? await portionReply(db, request, entry, portion) : await nutritionReply(db, request, entry, nutrition!);
  return { replies, applied: true };
}

/** The Food Entry the User's pending, unexpired Edit is for, if any; the entry a label photo sent now would fix. */
export async function pendingEditEntry(db: Db, userId: number, now: Date): Promise<StoredFoodEntry | null> {
  const pending = await findPendingEdit(db, userId);
  if (!pending || isLate(pending.startedAt, now)) return null;
  return findFoodEntry(db, userId, pending.foodEntryId);
}

/** The Food Entry at its new portion, or null if the portion makes no sense. */
function rescale(entry: Nutrition, portion: { quantity: string; scale: number }): (Nutrition & { quantity: string }) | null {
  const quantity = portion.quantity.trim();
  if (!quantity || quantity.length > MAX_QUANTITY_LENGTH) return null;
  const { scale } = portion;
  if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) return null;
  const nutrition = {
    protein: entry.protein * scale,
    carbohydrate: entry.carbohydrate * scale,
    fat: entry.fat * scale,
    calories: entry.calories * scale,
  };
  if (!Object.values(nutrition).every(Number.isFinite)) return null;
  return { quantity, ...nutrition };
}

/** A reply that says what changed, followed by the Day's updated total and Budget, as in a Meal reply. */
export async function withDayTotal(db: Db, message: { userId: number; now: Date }, day: string, changed: string): Promise<Reply[]> {
  const { userId } = message;
  const total = await dayTotal(db, userId, day);
  const budget = await budgetLines(db, userId, day, total);
  // Named, as in the Meal reply, when the Food Entry isn't on the User's today.
  const today = dayOf(message.now, (await ensureUser(db, userId)).timeZone);
  const daysAgo = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
  const pastDay = daysAgo > 0 ? { day, daysAgo } : undefined;
  return [{ text: [`${changed}\n\n${dayTotalLine(total, pastDay)}`, ...budget].join("\n") }];
}
