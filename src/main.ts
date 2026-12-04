import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { createBotCore } from "./core/bot.ts";
import { type Db, fromPGlite, fromPool } from "./db/db.ts";
import { migrate } from "./db/migrate.ts";
import { createAnthropicModel } from "./model/anthropic-model.ts";
import { createTelegramBot } from "./telegram/adapter.ts";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("Set TELEGRAM_BOT_TOKEN");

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

const bot = createTelegramBot(token, createBotCore({ db, model: createAnthropicModel() }));

// Long polling for local runs. Webhooks come with the deploy ticket.
await bot.start({ onStart: (me) => console.log(`Running as @${me.username}`) });
