import { Bot, type Context } from "grammy";
import type { BotCore, Reply } from "../core/bot.ts";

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
    for (const reply of replies) await send(ctx, reply);
  });

  bot.on("callback_query:data", async (ctx) => {
    // Answer straight away so Telegram stops showing the button as loading. Best effort:
    // Telegram rejects answers to taps that waited too long (e.g. while the bot was down),
    // and the tap should still be handled.
    await ctx.answerCallbackQuery().catch(() => {});
    // Buttons on inline-mode messages have no chat; the bot never sends those.
    if (!ctx.chat) return;
    const replies = await core.handle(
      { kind: "button", chat: { type: ctx.chat.type }, from: { id: ctx.from.id }, data: ctx.callbackQuery.data },
      // A tap carries no timestamp of its own.
      new Date(),
    );
    for (const reply of replies) await send(ctx, reply);
  });

  bot.catch((err) => {
    console.error("Error handling update", err.error);
    void err.ctx.reply("Sorry, something went wrong. Please try again.").catch(() => {});
  });

  return bot;
}

function send(ctx: Context, reply: Reply) {
  return ctx.reply(
    reply.text,
    reply.buttons && {
      reply_markup: {
        inline_keyboard: reply.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))),
      },
    },
  );
}
