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
      // When the User sent it, not when we got to it: a backlog after downtime
      // must still land on the Day it was sent.
      new Date(ctx.message.date * 1000),
    );
    for (const reply of replies) await ctx.reply(reply.text);
  });

  bot.on("message:location", async (ctx) => {
    // Only a one-time share of where the User is. Venues and forwarded pins carry
    // a location too, and a live location is usually shared to show someone else.
    if (ctx.message.venue || ctx.message.forward_origin || ctx.message.location.live_period) return;
    const { latitude, longitude } = ctx.message.location;
    const replies = await core.handle(
      { kind: "location", chat: { type: ctx.chat.type }, from: { id: ctx.from.id }, latitude, longitude },
      new Date(ctx.message.date * 1000),
    );
    for (const reply of replies) await ctx.reply(reply.text);
  });

  bot.catch((err) => {
    console.error("Error handling update", err.error);
    void err.ctx.reply("Sorry, something went wrong. Please try again.").catch(() => {});
  });

  return bot;
}
