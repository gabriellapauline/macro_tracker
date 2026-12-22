import { mkdirSync } from "node:fs";
import pg from "pg";
import { createBotCore } from "./core/bot.ts";
import { type Db, fromPGlite, fromPool } from "./db/db.ts";
import { migrate } from "./db/migrate.ts";
import { seedKnownSources } from "./known-sources/seed.ts";
import { createOpenFoodFacts } from "./open-food-facts/open-food-facts.ts";
import { governmentDatabasesFromEnv } from "./government/government-databases.ts";
import { modelFromEnv } from "./model/model-from-env.ts";
import { runConfigFromEnv } from "./run-config.ts";
import { createTelegramBot } from "./telegram/adapter.ts";
import { claimUpdate, forgetOldUpdates } from "./telegram/update-claims.ts";
import { queueUpdatesPerChat } from "./telegram/update-queue.ts";
import { registerWebhook, startWebhookServer } from "./telegram/webhook-server.ts";

const config = runConfigFromEnv(process.env);

// Handlers go in first: in a container, node runs as PID 1, which ignores a
// SIGTERM nothing handles. Until the bot is running a stop signal just exits,
// which is safe because each migration runs in its own transaction. After
// that, the first signal runs `stop` and then exits; a second one forces the exit.
let stop: (() => Promise<void>) | undefined;
let stoppingSince: number | undefined;
function onStopSignal(signal: NodeJS.Signals) {
  if (!stop) process.exit(signal === "SIGINT" ? 130 : 143);
  if (stoppingSince !== undefined) {
    // Ctrl-C under `npm run dev` sends SIGINT twice at once: the terminal's and
    // npm's forwarded copy. Only a later one means "stop now".
    if (Date.now() - stoppingSince < 1000) return;
    console.error("Stopping now, without waiting for updates being handled");
    process.exit(1);
  }
  stoppingSince = Date.now();
  void stop()
    .catch((error: unknown) => {
      console.error("Error shutting down", error);
      process.exitCode = 1;
    })
    // Don't let a request still open (e.g. a hung model call) keep the process up.
    .finally(() => process.exit());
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
  // pg_trgm backs name matching in the nutrition knowledge store.
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  mkdirSync("./.data", { recursive: true });
  return fromPGlite(new PGlite("./.data/pglite", { extensions: { pg_trgm } }));
}
// Checked before migrating, so a bad provider setting fails before touching the database.
const model = modelFromEnv();
// Databases without a key are skipped; with none, generic Foods are Estimates.
const governmentDatabase = governmentDatabasesFromEnv();
// Free and keyless, so always on; OPEN_FOOD_FACTS=off leaves packaged Foods to the web search alone.
const packagedFoods = process.env.OPEN_FOOD_FACTS?.trim().toLowerCase() === "off" ? undefined : createOpenFoodFacts();
if (!governmentDatabase) console.warn("USDA_API_KEY is not set: generic Foods go straight to the snippet-only unofficial web search (paid with Anthropic), else stay Estimates");
// Runs on every start, so a deploy migrates before it takes updates; the lock
// makes two instances starting together safe.
await migrate(db);
// The brands' own published facts (Daily Cut, GYG, Ya Kun), from the checked-in snapshot: no network, and a
// restart adds nothing. A failure leaves those Foods to the web search rather than stopping the bot.
await seedKnownSources(db).then(
  (added) => console.log(`Known Sources: ${added} new rows`),
  (error: unknown) => console.error("Seeding the Known Sources failed", error),
);

if (config.ownerTelegramId === undefined) console.warn("OWNER_TELEGRAM_ID is not set: anyone can use the bot");
const { ownerTelegramId } = config;
const bot = createTelegramBot(
  config.telegramBotToken,
  createBotCore({
    db,
    model,
    modelCallsPerDay: config.modelCallsPerDay,
    modelCallsPerDayTotal: config.modelCallsPerDayTotal,
    anthropicUsdPerUserPerDay: config.anthropicUsdPerUserPerDay,
    anthropicUsdPerDayTotal: config.anthropicUsdPerDayTotal,
    prices: config.prices,
    ownerTelegramId,
    notifyOwner: async (text) => {
      if (ownerTelegramId !== undefined) await bot.api.sendMessage(ownerTelegramId, text);
    },
    governmentDatabase,
    packagedFoods,
  }),
);
// Each update is taken at once and handled in the background, per chat, so a
// slow Meal neither makes other Users wait nor gets a webhook resent.
// Claims live in Postgres, so an update Telegram sends again is skipped even by a restarted instance.
await forgetOldUpdates(db);
const updates = queueUpdatesPerChat(bot, { claim: (updateId) => claimUpdate(db, updateId) });
/** How long shutdown waits for queued updates; within Railway's drainingSeconds (180). */
const DRAIN_MS = 170_000;

if (config.transport.kind === "webhook") {
  const { url, path, secretToken, port } = config.transport;
  const server = await startWebhookServer(bot, { port, path, secretToken });
  console.log(`Listening on port ${port}`);

  // Finish the updates already taken before closing the database. The webhook
  // stays registered, so Telegram keeps new updates for the next instance.
  stop = async () => {
    await server.close();
    await updates.settled(DRAIN_MS);
    await db.close();
  };

  // Registered after the server is up, so the first update finds it listening.
  await registerWebhook(bot, { url, secretToken });
  console.log(`Receiving updates by webhook at ${url}`);
} else {
  // Long polling for local runs. bot.start() removes any registered webhook,
  // so use a separate bot token from the deployed one.
  const polling = bot.start({ onStart: (me) => console.log(`Running as @${me.username}`) });

  // Stop cleanly so Telegram learns which updates were taken; otherwise it
  // sends them again on restart. Then finish them before closing the database.
  stop = async () => {
    try {
      // Each step may fail (e.g. no network to confirm the offset), but the
      // updates already taken must still finish before the database closes.
      await bot.stop().catch((error: unknown) => console.error("Error stopping polling", error));
      // Rejects if the stop came before polling began, which is fine here.
      await polling.catch(() => {});
      await updates.settled(DRAIN_MS);
    } finally {
      await db.close();
    }
  };

  await polling.catch((error: unknown) => {
    if (stoppingSince === undefined) throw error;
  });
}
