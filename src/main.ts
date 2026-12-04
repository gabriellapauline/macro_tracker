import { mkdirSync } from "node:fs";
import pg from "pg";
import { createBotCore } from "./core/bot.ts";
import { type Db, fromPGlite, fromPool } from "./db/db.ts";
import { migrate } from "./db/migrate.ts";
import type { ModelPort } from "./core/model-port.ts";
import { createAnthropicModel } from "./model/anthropic-model.ts";
import { createGeminiModel } from "./model/gemini-model.ts";
import { runConfigFromEnv } from "./run-config.ts";
import { createTelegramBot } from "./telegram/adapter.ts";
import { startWebhookServer } from "./telegram/webhook-server.ts";

const config = runConfigFromEnv(process.env);

// DATABASE_URL points at Postgres in production. Without it, a local PGlite
// database in ./.data is used, which needs no install.
const db: Db = config.databaseUrl
  ? fromPool(new pg.Pool({ connectionString: config.databaseUrl }))
  : await localDb();

async function localDb(): Promise<Db> {
  // Imported only here: PGlite is a dev dependency, absent from the production image.
  const { PGlite } = await import("@electric-sql/pglite");
  mkdirSync("./.data", { recursive: true });
  return fromPGlite(new PGlite("./.data/pglite"));
}
// Runs on every start, so a deploy migrates before it takes updates; the lock
// makes two instances starting together safe.
await migrate(db);

const bot = createTelegramBot(config.telegramBotToken, createBotCore({ db, model: modelFromEnv() }));

/** MODEL_PROVIDER picks the model: "gemini" (default, free tier) or "anthropic". */
function modelFromEnv(): ModelPort {
  const provider = process.env.MODEL_PROVIDER || "gemini";
  if (provider === "anthropic") return createAnthropicModel();
  if (provider !== "gemini") throw new Error(`Unknown MODEL_PROVIDER: ${provider}`);
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("Set GEMINI_API_KEY (free at https://aistudio.google.com/apikey)");
  return createGeminiModel(apiKey);
}

if (config.transport.kind === "webhook") {
  const { url, path, secretToken, port } = config.transport;
  const server = await startWebhookServer(bot, { port, path, secretToken });
  console.log(`Listening on port ${port}`);

  // Finish the updates being handled before closing the database. The webhook
  // stays registered, so Telegram queues updates for the next instance.
  onStopSignal(async () => {
    await server.close();
    await db.close();
  });

  // Registered after the server is up, so the first update finds it listening.
  await bot.api.setWebhook(url, { secret_token: secretToken });
  console.log(`Receiving updates by webhook at ${url}`);
} else {
  // Stop cleanly so Telegram learns which updates were handled; otherwise it
  // sends them again on restart and Meals get logged twice.
  onStopSignal(async () => {
    await bot.stop();
    await db.close();
  });

  // Long polling for local runs. bot.start() removes any registered webhook,
  // so use a separate bot token from the deployed one.
  await bot.start({ onStart: (me) => console.log(`Running as @${me.username}`) });
}

/** Runs `stop` once, on the first SIGINT or SIGTERM: a second signal mustn't close the database twice. */
function onStopSignal(stop: () => Promise<void>) {
  let stopping: Promise<void> | undefined;
  const shutdown = () => {
    stopping ??= stop().catch((error: unknown) => {
      console.error("Error shutting down", error);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
