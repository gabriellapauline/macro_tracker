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
import { registerWebhook, startWebhookServer } from "./telegram/webhook-server.ts";

const config = runConfigFromEnv(process.env);

// Handlers go in first: in a container, node runs as PID 1, which ignores a
// SIGTERM nothing handles. Until the bot is running a stop signal just exits,
// which is safe because each migration runs in its own transaction. After
// that, `stop` runs once, however many signals arrive.
let stop: (() => Promise<void>) | undefined;
let stopping: Promise<void> | undefined;
function onStopSignal() {
  if (!stop) process.exit(0);
  stopping ??= stop().catch((error: unknown) => {
    console.error("Error shutting down", error);
    process.exitCode = 1;
  });
}
process.on("SIGINT", onStopSignal);
process.on("SIGTERM", onStopSignal);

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
  stop = async () => {
    await server.close();
    await db.close();
  };

  // Registered after the server is up, so the first update finds it listening.
  await registerWebhook(bot, { url, secretToken });
  console.log(`Receiving updates by webhook at ${url}`);
} else {
  // Stop cleanly so Telegram learns which updates were handled; otherwise it
  // sends them again on restart and Meals get logged twice.
  stop = async () => {
    await bot.stop();
    await db.close();
  };

  // Long polling for local runs. bot.start() removes any registered webhook,
  // so use a separate bot token from the deployed one.
  await bot.start({ onStart: (me) => console.log(`Running as @${me.username}`) });
}
