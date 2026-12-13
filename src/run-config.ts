import { type Prices, priceOverridesFromEnv, usdSetting } from "./core/model-pricing.ts";

/** Where Telegram sends updates in webhook mode, under the public WEBHOOK_URL. */
export const WEBHOOK_PATH = "/telegram";

export type Transport =
  | { kind: "polling" }
  | {
      kind: "webhook";
      /** The full URL registered with Telegram. */
      url: string;
      /** The path the HTTP server accepts updates on. */
      path: string;
      /** Telegram sends it in X-Telegram-Bot-Api-Secret-Token; requests without it are rejected. */
      secretToken: string;
      port: number;
    };

export interface RunConfig {
  telegramBotToken: string;
  /** Unset means a local PGlite database, which is only allowed for local development. */
  databaseUrl: string | undefined;
  transport: Transport;
  /** Model calls each User may make per Day; unset means the bot core's default. */
  modelCallsPerDay: number | undefined;
  /** Model calls all Users together may make per Day; unset means the bot core's default. */
  modelCallsPerDayTotal: number | undefined;
  /** What one User's Anthropic calls may cost per Day, in US dollars; unset means the bot core's default. */
  anthropicUsdPerUserPerDay: number | undefined;
  /** What all Users' Anthropic calls may cost per UTC Day, in US dollars; unset means the bot core's default. */
  anthropicUsdPerDayTotal: number | undefined;
  /** Anthropic price overrides from env; empty means the built-in list prices. */
  prices: Partial<Prices>;
  /** The owner's Telegram ID. Unset (local development only) means the bot is open to everyone. */
  ownerTelegramId: number | undefined;
}

/** Telegram's rule for setWebhook's secret_token. */
const SECRET_TOKEN = /^[A-Za-z0-9_-]{1,256}$/;
/** The ports setWebhook accepts besides the default 443. */
const TELEGRAM_WEBHOOK_PORTS = ["80", "88", "8443"];

/**
 * Reads how the bot runs from the environment. With WEBHOOK_URL set it
 * receives updates by webhook (a deployed host); without it, it long-polls
 * (local development). Throws on any setting that would run the bot unsafely.
 */
export function runConfigFromEnv(env: Record<string, string | undefined>): RunConfig {
  // .env.example leaves unused settings empty, so empty means unset.
  const get = (name: string) => env[name] || undefined;

  const telegramBotToken = get("TELEGRAM_BOT_TOKEN");
  if (!telegramBotToken) throw new Error("Set TELEGRAM_BOT_TOKEN");

  const databaseUrl = get("DATABASE_URL");
  const webhookUrl = get("WEBHOOK_URL");
  // Long polling deletes the registered webhook, so a deploy missing
  // WEBHOOK_URL would silence the instance that is still live.
  if (!webhookUrl && get("NODE_ENV") === "production") {
    throw new Error("Set WEBHOOK_URL: in production the bot receives updates by webhook, not long polling");
  }
  const transport: Transport = webhookUrl
    ? webhookTransport(webhookUrl, get("WEBHOOK_SECRET"), get("PORT"))
    : { kind: "polling" };

  // A deployed bot (webhook mode, which production requires) must never fall
  // back to a PGlite file on the host's disk, which a redeploy would wipe.
  if (!databaseUrl && transport.kind === "webhook") {
    throw new Error("Set DATABASE_URL: a deployed bot needs Postgres, not a local PGlite file");
  }

  return {
    telegramBotToken,
    databaseUrl,
    transport,
    modelCallsPerDay: wholeNumberSetting("MODEL_CALLS_PER_DAY", get("MODEL_CALLS_PER_DAY")),
    modelCallsPerDayTotal: wholeNumberSetting("MODEL_CALLS_PER_DAY_TOTAL", get("MODEL_CALLS_PER_DAY_TOTAL")),
    anthropicUsdPerUserPerDay: usdSetting("ANTHROPIC_USD_PER_USER_PER_DAY", get("ANTHROPIC_USD_PER_USER_PER_DAY")),
    anthropicUsdPerDayTotal: usdSetting("ANTHROPIC_USD_PER_DAY_TOTAL", get("ANTHROPIC_USD_PER_DAY_TOTAL")),
    prices: priceOverridesFromEnv({
      ANTHROPIC_INPUT_USD_PER_MTOK: get("ANTHROPIC_INPUT_USD_PER_MTOK"),
      ANTHROPIC_OUTPUT_USD_PER_MTOK: get("ANTHROPIC_OUTPUT_USD_PER_MTOK"),
      ANTHROPIC_LONG_INPUT_USD_PER_MTOK: get("ANTHROPIC_LONG_INPUT_USD_PER_MTOK"),
      ANTHROPIC_LONG_OUTPUT_USD_PER_MTOK: get("ANTHROPIC_LONG_OUTPUT_USD_PER_MTOK"),
      ANTHROPIC_WEB_SEARCH_USD_PER_1000: get("ANTHROPIC_WEB_SEARCH_USD_PER_1000"),
    }),
    ownerTelegramId: ownerTelegramId(get("OWNER_TELEGRAM_ID"), transport.kind === "webhook" || get("NODE_ENV") === "production"),
  };
}

/**
 * OWNER_TELEGRAM_ID is who may invite others. Without one the bot would be open
 * to anyone who finds it, so a deployed bot refuses to start without it.
 */
function ownerTelegramId(value: string | undefined, deployed: boolean): number | undefined {
  if (value === undefined) {
    if (deployed) throw new Error("Set OWNER_TELEGRAM_ID: a deployed bot is invite-only, and only the owner can invite");
    return undefined;
  }
  if (!(/^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)))) {
    throw new Error(`OWNER_TELEGRAM_ID must be a Telegram user ID (digits only), got: ${value}`);
  }
  return Number(value);
}

/** A per-Day call cap: MODEL_CALLS_PER_DAY for each User (resets at their midnight), or the _TOTAL one for all Users (UTC midnight). */
function wholeNumberSetting(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) > 2_147_483_647) {
    throw new Error(`${name} must be a whole number of 0 or more, got: ${value}`);
  }
  return Number(value);
}

function webhookTransport(webhookUrl: string, secretToken: string | undefined, portSetting: string | undefined): Transport {
  let base: URL;
  try {
    base = new URL(webhookUrl);
  } catch {
    throw new Error(`WEBHOOK_URL must be a URL like https://your-app.up.railway.app, not ${webhookUrl}`);
  }
  if (base.protocol !== "https:") throw new Error("WEBHOOK_URL must use https: Telegram only sends webhooks over https");
  // 443 is the default, so URL leaves it out of base.port.
  if (base.port && !TELEGRAM_WEBHOOK_PORTS.includes(base.port)) {
    throw new Error(`WEBHOOK_URL must use port 443, 80, 88 or 8443, the only ones Telegram sends webhooks to`);
  }
  if (base.pathname !== "/" || base.search || base.hash) {
    throw new Error(`WEBHOOK_URL must be the bare public URL, with no path: the bot adds ${WEBHOOK_PATH} itself`);
  }

  if (!secretToken) throw new Error("Set WEBHOOK_SECRET so only Telegram can post updates to the webhook");
  if (!SECRET_TOKEN.test(secretToken)) {
    throw new Error("WEBHOOK_SECRET must be 1-256 characters of A-Z, a-z, 0-9, _ and -");
  }

  const port = portSetting === undefined ? 8080 : Number(portSetting);
  if ((portSetting !== undefined && !/^\d+$/.test(portSetting)) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a port number from 1 to 65535, not ${portSetting}`);
  }

  return { kind: "webhook", url: `${base.origin}${WEBHOOK_PATH}`, path: WEBHOOK_PATH, secretToken, port };
}
