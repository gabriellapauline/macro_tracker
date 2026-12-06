import { type Bot, BotError, Context } from "grammy";
import type { Update } from "grammy/types";

export interface UpdateQueue {
  /** Resolves once every taken update is finished, or after `limitMs`. */
  settled(limitMs: number): Promise<void>;
}

/** A Meal can take minutes: the model, plus up to 3 Official Source searches of up to 45s each. */
const DEFAULT_WARN_AFTER_MS = 180_000;

/**
 * Makes the bot take each update at once and handle it in the background:
 * one chat's updates strictly one at a time, in the order they arrived, and
 * different chats' updates at the same time, so one slow Meal never makes
 * other Users wait.
 *
 * - `bot.handleUpdate` resolves as soon as the update is claimed and queued,
 *   so a webhook is answered 200 at once and Telegram never times out and
 *   sends the update again.
 * - `claim` records the update_id and says whether it is new. An update sent
 *   again is skipped, so its Meal is never logged twice. Production claims in
 *   Postgres, so this holds across restarts and instances; the default only
 *   remembers within this process. If claiming fails, handleUpdate rejects
 *   (the webhook answers 500 and Telegram tries again later).
 * - Errors go to the bot's error handler (bot.catch), which grammY only calls
 *   when polling.
 * - An update running past `warnAfterMilliseconds` is logged; its chat's next
 *   update still waits for it.
 *
 * The cost: an update is taken before it is handled, so if the process dies
 * first, the update is lost. Shutdown waits for taken updates (`settled`).
 */
export function queueUpdatesPerChat(
  bot: Bot,
  options: { claim?: (updateId: number) => Promise<boolean>; warnAfterMilliseconds?: number } = {},
): UpdateQueue {
  const warnAfterMs = options.warnAfterMilliseconds ?? DEFAULT_WARN_AFTER_MS;
  const claim = options.claim ?? claimInMemory();
  const handleUpdate = bot.handleUpdate.bind(bot);
  /** The last queued turn of each chat. */
  const chats = new Map<string, Promise<void>>();
  /** Every update taken and not finished yet, queued or running. */
  const pending = new Set<Promise<void>>();

  bot.handleUpdate = async (update) => {
    const id = update?.update_id;
    if (typeof id === "number" && !(await claim(id))) return;

    const key = chatKey(update);
    const turn = (chats.get(key) ?? Promise.resolve()).then(() => handleWithWarning(update, id));
    chats.set(key, turn);
    pending.add(turn);
    void turn.finally(() => {
      pending.delete(turn);
      if (chats.get(key) === turn) chats.delete(key);
    });
  };

  function chatKey(update: Update): string {
    try {
      const ctx = new Context(update, bot.api, bot.botInfo);
      return String(ctx.chatId ?? ctx.from?.id ?? "other");
    } catch {
      return "other";
    }
  }

  // Never rejects, so one failed update doesn't stop its chat's queue.
  async function handleWithWarning(update: Update, id: number | undefined): Promise<void> {
    const timer = setTimeout(
      () => console.error(`Update ${id} still running after ${warnAfterMs}ms; its chat's next update waits for it`),
      warnAfterMs,
    );
    try {
      await handleUpdate(update);
    } catch (error) {
      await handleError(error);
    } finally {
      clearTimeout(timer);
    }
  }

  async function handleError(error: unknown): Promise<void> {
    try {
      if (error instanceof BotError) await bot.errorHandler(error);
      else console.error("Error handling update", error);
    } catch (handlerError) {
      console.error("Error in the bot's error handler", handlerError);
    }
  }

  return {
    async settled(limitMs) {
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)));
      await Promise.race([Promise.allSettled([...pending]), limit]).finally(() => clearTimeout(timer));
      if (pending.size > 0) console.error(`Stopping with ${pending.size} taken update(s) not handled`);
    },
  };
}

/** Remembers recent update_ids in this process only. */
function claimInMemory(): (updateId: number) => Promise<boolean> {
  const seen = new Set<number>();
  return async (updateId) => {
    if (seen.has(updateId)) return false;
    seen.add(updateId);
    // Sets iterate in insertion order, so this forgets the oldest.
    if (seen.size > 1000) seen.delete(seen.values().next().value!);
    return true;
  };
}
