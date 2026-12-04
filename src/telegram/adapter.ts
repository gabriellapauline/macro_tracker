import { Bot } from "grammy";
import type { BotCore } from "../core/bot.ts";

/**
 * Thin translation layer: Telegram updates in, bot-core replies out.
 * No logic lives here.
 */
export function createTelegramBot(token: string, core: BotCore): Bot {
  const bot = new Bot(token);

  bot.on("message:text", async (ctx) => {
    const replies = await core.handle(
      {
        kind: "text",
        chat: { type: ctx.chat.type },
        from: { id: ctx.from.id },
        text: ctx.message.text,
      },
      new Date(),
    );
    for (const reply of replies) await ctx.reply(reply.text);
  });

  bot.catch((err) => {
    console.error("Error handling update", err.error);
    void err.ctx.reply("Sorry, something went wrong. Please try again.").catch(() => {});
  });

  return bot;
}
