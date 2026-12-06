import type { Update } from "grammy/types";
import type { BotCore } from "../src/core/bot.ts";
import { createTelegramBot } from "../src/telegram/adapter.ts";

// Only the fields grammY reads; the result is cast for the fake API anyway.
const ME = {
  id: 123,
  is_bot: true,
  first_name: "Test",
  username: "test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

export const APOLOGY = "Sorry, something went wrong. Please try again.";

/** The real grammY bot, with its Telegram API calls captured instead of sent. */
export function fakeTelegramBot(core: BotCore) {
  const bot = createTelegramBot("123:fake", core);
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: method === "getMe" ? ME : true } as never;
  });
  const sent = () => calls.filter((c) => c.method === "sendMessage").map((c) => c.payload);
  return { bot, calls, sent };
}

let nextUpdateId = 1;

export function textUpdate(text: string, chatId = 42, updateId = nextUpdateId++): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: chatId, type: "private", first_name: "U" },
      from: { id: chatId, is_bot: false, first_name: "U" },
      text,
    },
  };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `check` passes, failing after a second. */
export async function eventually(check: () => void): Promise<void> {
  const deadline = Date.now() + 1000;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(10);
    }
  }
}
