# macro_tracker

A Telegram bot that turns what you eat, described in text or photos, into macros, and compares each Day with your Target. Domain terms are defined in [GLOSSARY.md](GLOSSARY.md), and decisions are recorded in [docs/adr](docs/adr).

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env`. Set `TELEGRAM_BOT_TOKEN` (from @BotFather) and `GEMINI_API_KEY` (free at https://aistudio.google.com/apikey). On Gemini's free tier, Google may use what you send to improve its products. To use Claude instead, set `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`, or run `ant auth login`.
3. `npm run dev`, then message your bot in a private chat.

Without `DATABASE_URL`, data is kept in a local PGlite database under `.data/`.

Each User may make 50 model calls per Day, reset at midnight in their time zone. Set `MODEL_CALLS_PER_DAY` to change it (0 turns the model off).

## Test

`npm test` runs the bot-core tests against an in-process Postgres (PGlite) and a scripted fake model. `npm run typecheck` runs the type checker.

## Code layout

- `src/core/bot.ts` routes each incoming message to a flow. Each flow has its own module, e.g. `log-meal.ts`.
- `src/core/replies.ts` holds everything the bot says to Users.
- `src/core/*-store.ts` and `users.ts` hold the SQL.
- `src/model/` holds the model providers. `src/telegram/` holds the grammY adapter.

## Adding a migration

Add a file to `src/db/migrations/` named `<14-digit UTC timestamp YYYYMMDDHHMMSS>_<what>.sql`, for example `20261205093000_targets.sql`. `npm test` rejects other names and duplicate versions.

- Migrations run on startup, in version order, each in its own transaction and under a lock, so two instances starting together are safe. A file can hold several statements, comments and `DO` blocks.
- Never edit a migration that has been merged; add a new one.
- A migration must not depend on another branch's unmerged migration. Production applies parallel migrations in merge order, while a fresh database applies them in version order.
