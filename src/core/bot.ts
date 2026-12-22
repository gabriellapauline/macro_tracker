import type { PackagedFoodPort } from "./packaged-food-port.ts";
import type { Db } from "../db/db.ts";
import { chooseCorrection, continueCorrectionChoice, continueEdit, isCorrectionButton, startEdit } from "./edit-food-entry.ts";
import { continueLabel, isLabelButton, skipLabelName } from "./label-photo.ts";
import { clearPendingLabel } from "./label-store.ts";
import { handleImportButton, handleScheduleChoice, importDocument, importHowTo, isImportCommand, type ImportDocument } from "./import-flow.ts";
import { isImportButton, isScheduleChoiceButton } from "./import-replies.ts";
import type { GovernmentDatabasePort } from "./government-database-port.ts";
import { handlePresetButton, handlePresetMessage } from "./target-presets.ts";
import { logMeal } from "./log-meal.ts";
import { logAnswer } from "./nutrition-question.ts";
import { createPhotoMealLogger } from "./log-photo-meal.ts";
import { untrustedModel } from "./untrusted-model.ts";
import { gateByInvite } from "./invites.ts";
import { createModelLimit, type UsageLimits, usageLimitsFrom } from "./model-limit.ts";
import type { Prices } from "./model-pricing.ts";
import { handleUsageCommand } from "./usage-commands.ts";
import { isReportButton, ownerSources, reportSource } from "./shared-sources.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { COMMAND_HINT } from "./replies.ts";
import { isTargetRequest, setTarget } from "./set-target.ts";
import { setTimeZoneByLocation, setTimeZoneByName, timeZoneCommand } from "./set-time-zone.ts";
import { menuCommand, showDayFromButton, showView, viewRequest } from "./views.ts";

/** Who sent a message. The name and @username are Telegram's, so untrusted text (docs/security.md). */
export type Sender = { id: number; firstName?: string; username?: string };

type Chat = { type: "private" | "group" | "supergroup" | "channel" };

export type Incoming =
  | {
      kind: "text";
      chat: Chat;
      from: Sender;
      /** Telegram's id for the message, unique within its chat. */
      messageId: number;
      text: string;
    }
  | {
      /** A photo of food, with its optional caption. */
      kind: "photo";
      chat: Chat;
      from: Sender;
      /**
       * Downloads the photo. Called only once the bot core knows it needs it,
       * so skipped photos (e.g. the rest of an album) are never downloaded.
       */
      loadImage(): Promise<MealImage>;
      caption?: string;
      /** Set when the photo is one of an album (Telegram's media group). */
      albumId?: string;
    }
  | LocationShare
  | ({
      /** A file sent to the bot, e.g. a CSV export to import. */
      kind: "document";
      chat: Chat;
      from: Sender;
    } & ImportDocument)
  /** A tap on an inline button; `data` is the button's callback data. */
  | { kind: "button"; chat: Chat; from: Sender; data: string };

/** A one-time location share, used to set the User's time zone. */
export type LocationShare = {
  kind: "location";
  chat: Chat;
  from: Sender;
  latitude: number;
  longitude: number;
  /** Only a one-time share says where the User is; a live location, venue or forwarded pin may not. */
  shared: "once" | "live" | "venue" | "forwarded";
};

/** An inline button. Telegram limits `data` to 64 bytes. */
export type InlineButton = { text: string; data: string };

/** A message to the User, optionally with rows of inline buttons. */
export type Reply = {
  text: string;
  buttons?: InlineButton[][];
  /** `text` is Telegram HTML (already escaped); plain text is sent unformatted. */
  html?: boolean;
  /** Replaces the message a tapped button was on, instead of sending a new one. */
  replace?: boolean;
};

export interface BotCore {
  handle(incoming: Incoming, now: Date): Promise<Reply[]>;
}

/**
 * The bot core: routes each incoming message to the flow that handles it.
 * Flows live in their own modules; this file only decides who gets the message.
 */
export function createBotCore(deps: {
  db: Db;
  model: ModelPort;
  /** Model-port calls each User may make per Day; defaults to DEFAULT_MODEL_CALLS_PER_DAY. */
  modelCallsPerDay?: number;
  /** HPB and USDA lookups for generic Foods; without it they stay Estimates. */
  governmentDatabase?: GovernmentDatabasePort;
  /** Open Food Facts lookups for packaged Foods (Unofficial Sources); without it they go straight to a web search. */
  packagedFoods?: PackagedFoodPort;
  /** Model-port calls all Users together may make per UTC Day; defaults to DEFAULT_MODEL_CALLS_PER_DAY_TOTAL. */
  modelCallsPerDayTotal?: number;
  /**
   * The owner's Telegram ID. Set, the bot is invite-only: only the owner and Users
   * they invited may use it. Unset, everyone may (local development only).
   */
  ownerTelegramId?: number;
  /** What one User's Anthropic calls may cost per Day, in US dollars; defaults to DEFAULT_ANTHROPIC_USD_PER_USER_PER_DAY. */
  anthropicUsdPerUserPerDay?: number;
  /** What all Users' Anthropic calls may cost per UTC Day, in US dollars; defaults to DEFAULT_ANTHROPIC_USD_PER_DAY_TOTAL. */
  anthropicUsdPerDayTotal?: number;
  /** Overrides of Anthropic's default prices, so a price change needs no deploy. */
  prices?: Partial<Prices>;
  /** Sends the owner a message of the bot's own, e.g. that the global cap was reached. */
  notifyOwner?: (text: string) => Promise<void>;
}): BotCore {
  // Everything the model returns is untrusted text (docs/security.md).
  const modelLimit = createModelLimit({ ...deps, model: untrustedModel(deps.model) });
  const usageLimits = usageLimitsFrom(deps);
  // Remembers albums across messages; each message's model calls go through that message's counted port.
  const logPhotoMeal = createPhotoMealLogger();
  return {
    async handle(incoming, now) {
      // Groups and channels are ignored: the bot is for private chats only.
      if (incoming.chat.type !== "private") return [];
      // Before anything costly: an uninvited User never reaches a model call, a photo download or a lookup.
      if (deps.ownerTelegramId !== undefined) {
        const gated = await gateByInvite({ db: deps.db, ownerTelegramId: deps.ownerTelegramId }, incoming, now);
        if (gated) return gated;
      }
      // Shared Official Sources (#56): a User's report, and the owner's review. Neither calls a model.
      if (incoming.kind === "button" && isReportButton(incoming.data)) {
        return reportSource({ db: deps.db, notifyOwner: deps.notifyOwner }, { userId: incoming.from.id, data: incoming.data, now });
      }
      if (incoming.kind === "text" && incoming.from.id === deps.ownerTelegramId) {
        const sources = await ownerSources(deps.db, incoming.text);
        if (sources) return [sources];
      }
      // Every model call a flow makes for this User counts against their daily limit.
      return modelLimit.run({ userId: incoming.from.id, now }, (counted) =>
        route({ ...counted, governmentDatabase: deps.governmentDatabase, packagedFoods: deps.packagedFoods }, incoming, now, logPhotoMeal, {
          ownerTelegramId: deps.ownerTelegramId,
          limits: usageLimits,
        }),
      );
    },
  };
}

async function route(
  deps: { db: Db; model: ModelPort; governmentDatabase?: GovernmentDatabasePort; packagedFoods?: PackagedFoodPort },
  incoming: Incoming,
  now: Date,
  logPhotoMeal: ReturnType<typeof createPhotoMealLogger>,
  usage: { ownerTelegramId?: number; limits: UsageLimits },
): Promise<Reply[]> {
  if (incoming.kind === "button" && isLabelButton(incoming.data)) {
    return skipLabelName(deps, { userId: incoming.from.id, now });
  }
  if (incoming.kind === "button" && isImportButton(incoming.data)) {
    return handleImportButton(deps, { userId: incoming.from.id, data: incoming.data, now });
  }
  if (incoming.kind === "button" && isScheduleChoiceButton(incoming.data)) {
    return handleScheduleChoice(deps, { userId: incoming.from.id, data: incoming.data, now });
  }
  if (incoming.kind === "document") {
    const { fileName, mimeType, size, loadFile } = incoming;
    return importDocument(deps, { userId: incoming.from.id, document: { fileName, mimeType, size, loadFile }, now });
  }
  if (incoming.kind === "button" && incoming.data.startsWith("tp:")) {
    return handlePresetButton(deps, { userId: incoming.from.id, data: incoming.data, now });
  }
  if (incoming.kind === "button" && isCorrectionButton(incoming.data)) {
    return chooseCorrection(deps, { userId: incoming.from.id, data: incoming.data, now });
  }
  if (incoming.kind === "button") {
    const day = await showDayFromButton(deps, { userId: incoming.from.id, data: incoming.data, now });
    if (day) return day;
    const logged = await logAnswer(deps, { userId: incoming.from.id, data: incoming.data, now });
    if (logged) return logged;
    // Tapping Edit leaves a label waiting for a name behind, so the User's next message is the edit.
    await clearPendingLabel(deps.db, incoming.from.id);
    return startEdit(deps, { userId: incoming.from.id, data: incoming.data, now });
  }
  if (incoming.kind === "photo") {
    const { caption, albumId, loadImage } = incoming;
    return logPhotoMeal(deps, { userId: incoming.from.id, loadImage, caption, albumId, now });
  }
  if (incoming.kind === "location") {
    const { latitude, longitude, shared } = incoming;
    return setTimeZoneByLocation(deps.db, { userId: incoming.from.id, latitude, longitude, shared, now });
  }
  // After an Edit tap, the next text message is the edit. A command cancels it and is handled below.
  // The reply-keyboard buttons stand for their commands, and are routed before any model path.
  const { messageId } = incoming;
  const text = menuCommand(incoming.text) ?? incoming.text;
  // After a label photo without a name, the next text message is the name.
  const labelled = await continueLabel(deps, { userId: incoming.from.id, text, now });
  if (labelled) return labelled;
  // After a reply to Edit that could be a portion or nutrition, "portion" or "nutrition" answers the question.
  const chosen = await continueCorrectionChoice(deps, { userId: incoming.from.id, messageId, text, now });
  if (chosen) return chosen;
  const edited = await continueEdit(deps, { userId: incoming.from.id, messageId, text, now });
  if (edited) return edited;
  // /usage and the owner's /limits make no model call. Here, after the continuations above, they cancel a pending Edit like any command.
  const usageReplies = await handleUsageCommand({ db: deps.db, ...usage }, incoming, now);
  if (usageReplies) return usageReplies;
  const timeZoneQuery = timeZoneCommand(text);
  if (timeZoneQuery !== null) {
    return setTimeZoneByName(deps.db, { userId: incoming.from.id, query: timeZoneQuery, now });
  }
  if (isImportCommand(text)) return importHowTo();
  const view = viewRequest(text);
  if (view) return showView(deps, { userId: incoming.from.id, ...view, now });
  const message = { userId: incoming.from.id, text, now };
  if (isTargetRequest(text)) return setTarget(deps, message);
  const preset = await handlePresetMessage(deps, message);
  if (preset) return preset;
  // Other commands arrive with their own tickets (e.g. /start with onboarding); never log them as a Meal.
  if (text.trimStart().startsWith("/")) return [{ text: COMMAND_HINT }];
  return logMeal(deps, message);
}
