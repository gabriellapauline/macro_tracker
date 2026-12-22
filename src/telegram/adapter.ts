import { type Api, Bot, type Context } from "grammy";
import type { PhotoSize } from "grammy/types";
import type { BotCore, Reply, Sender } from "../core/bot.ts";
import type { MealImage } from "../core/model-port.ts";
import { ModelBusyError } from "../core/model-usage-report.ts";
import { MODEL_BUSY } from "../core/replies.ts";
import { MENU_BUTTONS } from "../core/view-replies.ts";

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
        from: senderOf(ctx.from),
        messageId: ctx.message.message_id,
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
      { kind: "button", chat: { type: ctx.chat.type }, from: senderOf(ctx.from), data: ctx.callbackQuery.data },
      // A tap carries no timestamp of its own.
      new Date(),
    );
    for (const reply of replies) await send(ctx, reply);
  });

  // Private chats only, like photos: the core ignores the rest anyway.
  bot.chatType("private").on("message:location", async (ctx) => {
    const { message } = ctx;
    const { latitude, longitude } = message.location;
    // Venues and forwarded pins carry a location too; the bot core decides what counts.
    const shared = message.venue ? "venue" : message.forward_origin ? "forwarded" : message.location.live_period ? "live" : "once";
    const replies = await core.handle(
      { kind: "location", chat: { type: ctx.chat.type }, from: senderOf(ctx.from), latitude, longitude, shared },
      new Date(message.date * 1000),
    );
    for (const reply of replies) await send(ctx, reply);
  });

  // Private chats only: the core ignores the rest anyway.
  bot.chatType("private").on("message:photo", async (ctx) => {
    const size = largestPhotoSize(ctx.message.photo);
    const replies = await core.handle(
      {
        kind: "photo",
        chat: { type: ctx.chat.type },
        from: senderOf(ctx.from),
        loadImage: () => downloadPhoto(ctx.api, token, size),
        ...(ctx.message.caption === undefined ? {} : { caption: ctx.message.caption }),
        ...(ctx.message.media_group_id === undefined ? {} : { albumId: ctx.message.media_group_id }),
      },
      new Date(ctx.message.date * 1000),
    );
    for (const reply of replies) await send(ctx, reply);
  });

  // Private chats only: the core ignores the rest anyway. The file is downloaded only if the core wants it.
  bot.chatType("private").on("message:document", async (ctx) => {
    const { document } = ctx.message;
    const replies = await core.handle(
      {
        kind: "document",
        chat: { type: ctx.chat.type },
        from: senderOf(ctx.from),
        fileName: document.file_name ?? "",
        ...(document.mime_type === undefined ? {} : { mimeType: document.mime_type }),
        ...(document.file_size === undefined ? {} : { size: document.file_size }),
        loadFile: () => downloadFile(ctx.api, token, document.file_id),
      },
      new Date(ctx.message.date * 1000),
    );
    for (const reply of replies) await send(ctx, reply);
  });

  bot.catch((err) => {
    console.error("Error handling update", err.error);
    const text = err.error instanceof ModelBusyError ? MODEL_BUSY : "Sorry, something went wrong. Please try again.";
    void err.ctx.reply(text).catch(() => {});
  });

  return bot;
}

/** Who sent it, with the name and @username Telegram gives (either may be missing). */
function senderOf(from: { id: number; first_name?: string; username?: string }): Sender {
  return {
    id: from.id,
    ...(from.first_name ? { firstName: from.first_name } : {}),
    ...(from.username ? { username: from.username } : {}),
  };
}

/** The persistent reply keyboard. Telegram keeps showing it until it is replaced. */
const MENU_KEYBOARD = {
  keyboard: [MENU_BUTTONS.map((b) => ({ text: b.label }))],
  resize_keyboard: true,
  is_persistent: true,
};

function send(ctx: Context, reply: Reply) {
  const inline = reply.buttons && {
    inline_keyboard: reply.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))),
  };
  const options = { ...(reply.html ? { parse_mode: "HTML" as const } : {}) };
  // A tapped ◀ ▶ button edits its message in place.
  if (reply.replace && ctx.callbackQuery?.message) {
    return ctx
      .editMessageText(reply.text, { ...options, ...(inline ? { reply_markup: inline } : {}) })
      .catch((error: unknown) => {
        // Tapping the Day already shown changes nothing, which Telegram reports as an error.
        const description = String((error as { description?: string }).description);
        if (description.includes("message is not modified")) return;
        // Only a message that can no longer be edited (e.g. over 48 hours old) gets the Day as a new one;
        // other failures may have been applied already, so they are not sent twice.
        if (!/can't be edited|message to edit not found|MESSAGE_ID_INVALID/i.test(description)) throw error;
        return ctx.reply(reply.text, { ...options, ...(inline ? { reply_markup: inline } : {}) });
      });
  }
  // A message carries one keyboard: plain replies bring the persistent menu, those with buttons keep what is on screen.
  return ctx.reply(reply.text, { ...options, reply_markup: inline ?? MENU_KEYBOARD });
}

/** Downloads one size of a photo through the Bot API file URL. */
async function downloadPhoto(api: Api, token: string, size: PhotoSize): Promise<MealImage> {
  // grammY types its signal with an AbortSignal polyfill; Node's own works at runtime.
  const getFileSignal = AbortSignal.timeout(30_000) as unknown as Parameters<Api["getFile"]>[1];
  const file = await api.getFile(size.file_id, getFileSignal);
  if (!file.file_path) throw new Error("Telegram gave no file path for the photo");
  // This URL embeds the bot token: never log it or put it in an error.
  const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Downloading the photo failed with HTTP ${response.status}`);
  }
  // Telegram re-encodes every photo (not a file sent as a document) as JPEG.
  return { data: new Uint8Array(await response.arrayBuffer()), mimeType: "image/jpeg" };
}

/** Downloads a file (document) through the Bot API file URL. */
async function downloadFile(api: Api, token: string, fileId: string): Promise<Uint8Array> {
  const getFileSignal = AbortSignal.timeout(30_000) as unknown as Parameters<Api["getFile"]>[1];
  const file = await api.getFile(fileId, getFileSignal);
  if (!file.file_path) throw new Error("Telegram gave no file path for the document");
  // This URL embeds the bot token: never log it or put it in an error.
  const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Downloading the document failed with HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** Anthropic rejects images over 5 MB once base64-encoded (4/3 larger), so stay under 3.5 MB of bytes. */
const MAX_PHOTO_BYTES = 3_500_000;

/** Telegram's largest photo size is 2560 px a side, a JPEG far under MAX_PHOTO_BYTES. */
const MAX_PHOTO_SIDE = 2560;

/**
 * The largest size of the photo that a model accepts. Telegram lists sizes
 * smallest first; its photos are rarely near the limit, so this is a safeguard.
 */
function largestPhotoSize(sizes: PhotoSize[]): PhotoSize {
  const fits = (s: PhotoSize) =>
    s.file_size !== undefined
      ? s.file_size <= MAX_PHOTO_BYTES
      : s.width <= MAX_PHOTO_SIDE && s.height <= MAX_PHOTO_SIDE; // file_size is optional in the Bot API
  return sizes.filter(fits).at(-1) ?? sizes[0]!;
}
