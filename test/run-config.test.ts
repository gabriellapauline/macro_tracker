import { describe, expect, it } from "vitest";
import { runConfigFromEnv } from "../src/run-config.ts";

const token = "123:fake";
const webhookEnv = {
  TELEGRAM_BOT_TOKEN: token,
  DATABASE_URL: "postgres://u:p@db.internal:5432/app",
  WEBHOOK_URL: "https://bot.example.com",
  WEBHOOK_SECRET: "s3cret_token-ABC",
  OWNER_TELEGRAM_ID: "42",
};

describe("runConfigFromEnv", () => {
  it("long-polls when WEBHOOK_URL is not set", () => {
    const config = runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token });
    expect(config).toEqual({
      telegramBotToken: token,
      databaseUrl: undefined,
      transport: { kind: "polling" },
      modelCallsPerDay: undefined,
      modelCallsPerDayTotal: undefined,
      anthropicUsdPerUserPerDay: undefined,
      anthropicUsdPerDayTotal: undefined,
      prices: {},
      ownerTelegramId: undefined,
    });
  });

  it("treats empty values (as copied from .env.example) as unset", () => {
    const config = runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, WEBHOOK_URL: "", DATABASE_URL: "" });
    expect(config.transport).toEqual({ kind: "polling" });
    expect(config.databaseUrl).toBeUndefined();
  });

  it("receives updates by webhook when WEBHOOK_URL is set", () => {
    const config = runConfigFromEnv({ ...webhookEnv, PORT: "3000" });
    expect(config).toEqual({
      telegramBotToken: token,
      databaseUrl: webhookEnv.DATABASE_URL,
      transport: {
        kind: "webhook",
        url: "https://bot.example.com/telegram",
        path: "/telegram",
        secretToken: webhookEnv.WEBHOOK_SECRET,
        port: 3000,
      },
      modelCallsPerDay: undefined,
      modelCallsPerDayTotal: undefined,
      anthropicUsdPerUserPerDay: undefined,
      anthropicUsdPerDayTotal: undefined,
      prices: {},
      ownerTelegramId: 42,
    });
  });

  it("accepts a trailing slash on WEBHOOK_URL and defaults PORT to 8080", () => {
    const config = runConfigFromEnv({ ...webhookEnv, WEBHOOK_URL: "https://bot.example.com/" });
    expect(config.transport).toMatchObject({ url: "https://bot.example.com/telegram", port: 8080 });
  });

  it("requires TELEGRAM_BOT_TOKEN", () => {
    expect(() => runConfigFromEnv({})).toThrow(/TELEGRAM_BOT_TOKEN/);
  });

  it("requires WEBHOOK_SECRET in webhook mode, so the endpoint is never open", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_SECRET: undefined })).toThrow(/WEBHOOK_SECRET/);
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_SECRET: "" })).toThrow(/WEBHOOK_SECRET/);
  });

  it("rejects a WEBHOOK_SECRET Telegram would refuse", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_SECRET: "has spaces" })).toThrow(/WEBHOOK_SECRET/);
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_SECRET: "a".repeat(257) })).toThrow(/WEBHOOK_SECRET/);
  });

  it("requires DATABASE_URL in webhook mode, so a host never falls back to a local PGlite file", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  it("requires DATABASE_URL when NODE_ENV is production", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, NODE_ENV: "production", DATABASE_URL: undefined })).toThrow(
      /DATABASE_URL/,
    );
  });

  it("refuses to long-poll when NODE_ENV is production, since polling deletes the live webhook", () => {
    const env = { TELEGRAM_BOT_TOKEN: token, DATABASE_URL: webhookEnv.DATABASE_URL, NODE_ENV: "production" };
    expect(() => runConfigFromEnv(env)).toThrow(/WEBHOOK_URL/);
    expect(runConfigFromEnv({ ...webhookEnv, NODE_ENV: "production" }).transport.kind).toBe("webhook");
  });

  it("requires OWNER_TELEGRAM_ID in production and in webhook mode, so a deployed bot is never open to everyone", () => {
    const production = { NODE_ENV: "production", ...webhookEnv, OWNER_TELEGRAM_ID: undefined };
    expect(() => runConfigFromEnv(production)).toThrow(/OWNER_TELEGRAM_ID/);
    expect(() => runConfigFromEnv({ ...production, OWNER_TELEGRAM_ID: "" })).toThrow(/OWNER_TELEGRAM_ID/);
    expect(() => runConfigFromEnv({ ...webhookEnv, OWNER_TELEGRAM_ID: undefined })).toThrow(/OWNER_TELEGRAM_ID/);
    expect(runConfigFromEnv({ ...production, OWNER_TELEGRAM_ID: "42" }).ownerTelegramId).toBe(42);
  });

  it("accepts a 16-digit OWNER_TELEGRAM_ID", () => {
    expect(runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, OWNER_TELEGRAM_ID: "4503599627370495" }).ownerTelegramId).toBe(
      4503599627370495,
    );
  });

  it("rejects an OWNER_TELEGRAM_ID that isn't a Telegram user ID", () => {
    for (const value of ["@me", "-100123", "12.5", "0", "1e3", "12345678901234567", "9007199254740993"]) {
      expect(() => runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, OWNER_TELEGRAM_ID: value })).toThrow(/OWNER_TELEGRAM_ID/);
    }
  });

  it("reads MODEL_CALLS_PER_DAY_TOTAL like MODEL_CALLS_PER_DAY", () => {
    expect(runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY_TOTAL: "300" }).modelCallsPerDayTotal).toBe(300);
    expect(runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY_TOTAL: "" }).modelCallsPerDayTotal).toBeUndefined();
    expect(() => runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY_TOTAL: "-1" })).toThrow(
      /MODEL_CALLS_PER_DAY_TOTAL/,
    );
  });

  it("only accepts the WEBHOOK_URL ports Telegram sends webhooks to", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_URL: "https://bot.example.com:3000" })).toThrow(
      /WEBHOOK_URL/,
    );
    expect(runConfigFromEnv({ ...webhookEnv, WEBHOOK_URL: "https://bot.example.com:8443" }).transport).toMatchObject({
      url: "https://bot.example.com:8443/telegram",
    });
  });

  it("requires an https WEBHOOK_URL with no path", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_URL: "http://bot.example.com" })).toThrow(/https/);
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_URL: "bot.example.com" })).toThrow(/WEBHOOK_URL/);
    expect(() => runConfigFromEnv({ ...webhookEnv, WEBHOOK_URL: "https://bot.example.com/hook" })).toThrow(
      /WEBHOOK_URL/,
    );
  });

  it("rejects a PORT that isn't a port number", () => {
    expect(() => runConfigFromEnv({ ...webhookEnv, PORT: "http" })).toThrow(/PORT/);
    expect(() => runConfigFromEnv({ ...webhookEnv, PORT: "70000" })).toThrow(/PORT/);
    expect(() => runConfigFromEnv({ ...webhookEnv, PORT: "0" })).toThrow(/PORT/);
    expect(() => runConfigFromEnv({ ...webhookEnv, PORT: "0x1F90" })).toThrow(/PORT/);
  });

  it("reads MODEL_CALLS_PER_DAY, leaving it unset when empty", () => {
    expect(runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY: "20" }).modelCallsPerDay).toBe(20);
    expect(runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY: "0" }).modelCallsPerDay).toBe(0);
    expect(runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY: "" }).modelCallsPerDay).toBeUndefined();
  });

  it("rejects a MODEL_CALLS_PER_DAY that isn't a whole number from 0 to 2^31-1", () => {
    for (const value of ["-1", "2.5", "1e3", "ten", " 5", "2147483648"]) {
      expect(() => runConfigFromEnv({ TELEGRAM_BOT_TOKEN: token, MODEL_CALLS_PER_DAY: value })).toThrow(/MODEL_CALLS_PER_DAY/);
    }
  });
});
