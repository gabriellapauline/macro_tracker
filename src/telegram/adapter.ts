import { Bot } from "grammy";
import type { PhotoSize } from "grammy/types";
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

  // Private chats only: the core ignores the rest anyway, so don't download them.
  bot.chatType("private").on("message:photo", async (ctx) => {
    const size = largestPhotoSize(ctx.message.photo);
    // grammY types its signal with an AbortSignal polyfill; Node's own works at runtime.
    const getFileSignal = AbortSignal.timeout(30_000) as unknown as Parameters<typeof ctx.api.getFile>[1];
    const file = await ctx.api.getFile(size.file_id, getFileSignal);
    if (!file.file_path) throw new Error("Telegram gave no file path for the photo");
    // This URL embeds the bot token: never log it or put it in an error.
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Downloading the photo failed with HTTP ${response.status}`);
    }
    const replies = await core.handle(
      {
        kind: "photo",
        chat: { type: ctx.chat.type },
        from: { id: ctx.from.id },
        // Telegram re-encodes every photo (not a file sent as a document) as JPEG.
        image: { data: new Uint8Array(await response.arrayBuffer()), mimeType: "image/jpeg" },
        ...(ctx.message.caption === undefined ? {} : { caption: ctx.message.caption }),
        ...(ctx.message.media_group_id === undefined ? {} : { albumId: ctx.message.media_group_id }),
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

/** Anthropic rejects images over 5 MB once base64-encoded (4/3 larger), so stay under 3.5 MB of bytes. */
const MAX_PHOTO_BYTES = 3_500_000;

/**
 * The largest size of the photo that a model accepts. Telegram lists sizes
 * smallest first; its photos are rarely near the limit, so this is a safeguard.
 */
function largestPhotoSize(sizes: PhotoSize[]): PhotoSize {
  // A size of unknown file size might be too big; the smallest is always small enough.
  const fitting = sizes.filter((s) => s.file_size !== undefined && s.file_size <= MAX_PHOTO_BYTES);
  return fitting.at(-1) ?? sizes[0]!;
}
