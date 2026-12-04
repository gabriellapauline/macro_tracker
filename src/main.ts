import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { createBotCore } from "./core/bot.ts";
import { type Db, fromPGlite, fromPool } from "./db/db.ts";
import { migrate } from "./db/migrate.ts";
import type { ModelPort } from "./core/model-port.ts";
import { createAnthropicModel } from "./model/anthropic-model.ts";
import { createGeminiModel } from "./model/gemini-model.ts";
import { createTelegramBot } from "./telegram/adapter.ts";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("Set TELEGRAM_BOT_TOKEN");
// Checked before touching the database, so a typo fails startup before migrations run.
const modelCallsPerDay = modelCallsPerDayFromEnv();

// DATABASE_URL points at Postgres in production. Without it, a local PGlite
// database in ./.data is used, which needs no install.
const db: Db = process.env.DATABASE_URL
  ? fromPool(new pg.Pool({ connectionString: process.env.DATABASE_URL }))
  : localDb();

function localDb(): Db {
  mkdirSync("./.data", { recursive: true });
  return fromPGlite(new PGlite("./.data/pglite"));
}
await migrate(db);

const bot = createTelegramBot(
  token,
  createBotCore({ db, model: modelFromEnv(), modelCallsPerDay }),
);

/** MODEL_CALLS_PER_DAY caps each User's model calls per Day; unset means the default (50). */
function modelCallsPerDayFromEnv(): number | undefined {
  const value = process.env.MODEL_CALLS_PER_DAY?.trim();
  if (!value) return undefined;
  if (!/^\d+$/.test(value) || Number(value) > 2_147_483_647) {
    throw new Error(`MODEL_CALLS_PER_DAY must be a whole number of 0 or more, got: ${value}`);
  }
  return Number(value);
}

/** MODEL_PROVIDER picks the model: "gemini" (default, free tier) or "anthropic". */
function modelFromEnv(): ModelPort {
  const provider = process.env.MODEL_PROVIDER || "gemini";
  if (provider === "anthropic") return createAnthropicModel();
  if (provider !== "gemini") throw new Error(`Unknown MODEL_PROVIDER: ${provider}`);
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("Set GEMINI_API_KEY (free at https://aistudio.google.com/apikey)");
  return createGeminiModel(apiKey);
}

// Stop cleanly so Telegram learns which updates were handled; otherwise it
// sends them again on restart and Meals get logged twice.
async function shutdown() {
  await bot.stop();
  await db.close();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

// Long polling for local runs. Webhooks come with the deploy ticket.
await bot.start({ onStart: (me) => console.log(`Running as @${me.username}`) });
