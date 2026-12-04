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

  bot.on("message:photo", async (ctx) => {
    // getFile picks the largest size Telegram has of the photo.
    const file = await ctx.getFile();
    if (!file.file_path) throw new Error("Telegram gave no file path for the photo");
    // This URL embeds the bot token: never log it or put it in an error.
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Downloading the photo failed with HTTP ${response.status}`);
    const replies = await core.handle(
      {
        kind: "photo",
        chat: { type: ctx.chat.type },
        from: { id: ctx.from.id },
        // Telegram re-encodes every photo (not a file sent as a document) as JPEG.
        image: { data: new Uint8Array(await response.arrayBuffer()), mimeType: "image/jpeg" },
        ...(ctx.message.caption === undefined ? {} : { caption: ctx.message.caption }),
      },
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
