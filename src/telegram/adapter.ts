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
    const { message } = ctx;
    const { latitude, longitude } = message.location;
    // Venues and forwarded pins carry a location too; the bot core decides what counts.
    const shared = message.venue ? "venue" : message.forward_origin ? "forwarded" : message.location.live_period ? "live" : "once";
    const replies = await core.handle(
      { kind: "location", chat: { type: ctx.chat.type }, from: { id: ctx.from.id }, latitude, longitude, shared },
      new Date(message.date * 1000),
    );
    for (const reply of replies) await ctx.reply(reply.text);
  });

  bot.catch((err) => {
    console.error("Error handling update", err.error);
    void err.ctx.reply("Sorry, something went wrong. Please try again.").catch(() => {});
  });

  return bot;
}
