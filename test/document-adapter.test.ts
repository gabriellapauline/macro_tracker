import type { Update } from "grammy/types";
import { describe, expect, it } from "vitest";
import type { BotCore, Incoming } from "../src/core/bot.ts";
import { eventually, fakeTelegramBot } from "./fake-telegram.ts";

function documentUpdate(chatType: "private" | "group"): Update {
  return {
    update_id: 900,
    message: {
      message_id: 900,
      date: 1_700_000_000,
      chat: { id: 42, type: chatType, first_name: "U" } as never,
      from: { id: 42, is_bot: false, first_name: "U" },
      document: { file_id: "F1", file_unique_id: "U1", file_name: "servings.csv", mime_type: "text/csv", file_size: 1234 },
    },
  };
}

describe("Telegram documents", () => {
  it("reach the bot core as a document, without being downloaded", async () => {
    const seen: Incoming[] = [];
    const core: BotCore = {
      handle: async (incoming) => {
        seen.push(incoming);
        return [{ text: "ok" }];
      },
    };
    const { bot, calls, sent } = fakeTelegramBot(core);
    await bot.init();

    await bot.handleUpdate(documentUpdate("private"));

    await eventually(() => expect(sent()).toHaveLength(1));
    expect(seen[0]).toMatchObject({ kind: "document", fileName: "servings.csv", mimeType: "text/csv", size: 1234 });
    expect(calls.some((c) => c.method === "getFile")).toBe(false);
  });

  it("are ignored outside private chats", async () => {
    const seen: Incoming[] = [];
    const { bot } = fakeTelegramBot({ handle: async (i) => (seen.push(i), []) });
    await bot.init();

    await bot.handleUpdate(documentUpdate("group"));

    expect(seen).toEqual([]);
  });
});
