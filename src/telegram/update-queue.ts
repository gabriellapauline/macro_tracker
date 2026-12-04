import { type Bot, BotError, Context } from "grammy";
import type { Update } from "grammy/types";

export interface UpdateQueue {
  /** Resolves once every queued update is finished, or after `limitMs`. */
  settled(limitMs: number): Promise<void>;
}

/** A Meal can take minutes: the model, plus up to 3 Official Source searches of up to 45s each. */
const DEFAULT_TIMEOUT_MS = 180_000;
/** Enough to recognise any update Telegram could still send again. */
const REMEMBERED_UPDATES = 1000;

/**
 * Makes the bot take each update at once and handle it in the background:
 * one chat's updates one at a time, in the order they arrived, and different
 * chats' updates at the same time, so one slow Meal never makes other Users wait.
 *
 * - `bot.handleUpdate` resolves straight away, so a webhook is answered 200 at
 *   once and Telegram never times out and sends the update again.
 * - An update_id seen before is dropped, so a resent update is never handled
 *   (and its Meal never logged) twice.
 * - Errors go to the bot's error handler (bot.catch), which grammY only calls
 *   when polling.
 * - An update running past `timeoutMilliseconds` stops holding up its chat's
 *   next update, but goes on running.
 *
 * The cost: an update is taken before it is handled, so if the process dies
 * first, the update is lost. Shutdown waits for queued updates (`settled`).
 */
export function queueUpdatesPerChat(bot: Bot, options: { timeoutMilliseconds?: number } = {}): UpdateQueue {
  const timeoutMs = options.timeoutMilliseconds ?? DEFAULT_TIMEOUT_MS;
  const handleUpdate = bot.handleUpdate.bind(bot);
  /** The last queued turn of each chat. */
  const chats = new Map<string, Promise<void>>();
  /** Every update not finished yet, including ones past the time limit. */
  const running = new Set<Promise<void>>();
  const seen = new Set<number>();

  bot.handleUpdate = async (update) => {
    const id = update?.update_id;
    if (typeof id === "number") {
      if (seen.has(id)) return;
      seen.add(id);
      // Sets iterate in insertion order, so this forgets the oldest.
      if (seen.size > REMEMBERED_UPDATES) seen.delete(seen.values().next().value!);
    }

    const key = chatKey(update);
    const turn = (chats.get(key) ?? Promise.resolve()).then(() => {
      const handling = handleUpdate(update).catch(handleError);
      running.add(handling);
      void handling.finally(() => running.delete(handling));
      return withTimeLimit(handling, id);
    });
    chats.set(key, turn);
    void turn.finally(() => {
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

  async function handleError(error: unknown): Promise<void> {
    try {
      if (error instanceof BotError) await bot.errorHandler(error);
      else console.error("Error handling update", error);
    } catch (handlerError) {
      console.error("Error in the bot's error handler", handlerError);
    }
  }

  function withTimeLimit(handling: Promise<void>, id: number | undefined): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeLimit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.error(`Update ${id} still running after ${timeoutMs}ms; handling its chat's next one`);
        resolve();
      }, timeoutMs);
    });
    return Promise.race([handling, timeLimit]).finally(() => clearTimeout(timer));
  }

  return {
    async settled(limitMs) {
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)));
      // Queued turns become running updates as they start, so wait for both.
      const all = (async () => {
        while (chats.size > 0 || running.size > 0) await Promise.allSettled([...chats.values(), ...running]);
      })();
      await Promise.race([all, limit]).finally(() => clearTimeout(timer));
      if (running.size > 0) console.error(`Stopping with ${running.size} update(s) still running`);
    },
  };
}
