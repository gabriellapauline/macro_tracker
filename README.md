# macro_tracker

A Telegram bot that turns what you eat, described in text or photos, into macros, and compares each Day with your Target. Domain terms are defined in [GLOSSARY.md](GLOSSARY.md), and decisions are recorded in [docs/adr](docs/adr).

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env`. Set `TELEGRAM_BOT_TOKEN` (from @BotFather) and `GEMINI_API_KEY` (free at https://aistudio.google.com/apikey). On Gemini's free tier, Google may use what you send to improve its products. To use Claude instead, set `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`, or run `ant auth login`.
3. `npm run dev`, then message your bot in a private chat.

Without `DATABASE_URL`, data is kept in a local PGlite database under `.data/`.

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

## Deploy

Deployed, the bot receives Telegram updates by webhook: with `WEBHOOK_URL` set it listens on `PORT`, registers `<WEBHOOK_URL>/telegram` with Telegram, and rejects any request without the `X-Telegram-Bot-Api-Secret-Token` header matching `WEBHOOK_SECRET`. `GET /health` answers 200. It refuses to start without `DATABASE_URL`, so it never keeps data in a PGlite file on the host. Migrations run on every start, before it takes updates. Secrets live in the host's variables, never in the repo.

Railway is the primary target: it builds the `Dockerfile`, uses `/health` as the deploy health check, and gives a stopping deploy 60 seconds (`drainingSeconds`) to finish the Meals it is still handling before it is killed (see `railway.json`). Updates are handled one at a time, in order, as with long polling. A failed update gets the bot's apology and a 200, so Telegram doesn't send it again.

1. In [Railway](https://railway.com), create a project with **New Project → Deploy from GitHub repo**, and pick this repo.
2. In the project, add Postgres with **+ New → Database → PostgreSQL**.
3. In the bot service's **Variables**, set:
   - `TELEGRAM_BOT_TOKEN`: from @BotFather.
   - `DATABASE_URL`: `${{Postgres.DATABASE_URL}}`, a reference to the Postgres service.
   - `WEBHOOK_SECRET`: a random string of `A-Z a-z 0-9 _ -`, e.g. from `openssl rand -hex 32`.
   - `MODEL_PROVIDER`: `gemini` (default) or `anthropic`.
   - `GEMINI_API_KEY`, or `ANTHROPIC_API_KEY` with `MODEL_PROVIDER=anthropic`.
4. In the service's **Settings → Networking**, click **Generate Domain**. If it asks for a port, use 8080 (or the port in the deploy log's `Listening on port …`). Set `WEBHOOK_URL` to that domain with `https://` and no path, e.g. `https://macro-tracker-production.up.railway.app`. Railway redeploys when variables change.

Check it's working:

- The deploy log shows `Receiving updates by webhook at https://…/telegram`.
- `curl https://<your domain>/health` prints `ok`.
- `curl https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo` shows your URL, with no `last_error_message` and `pending_update_count` falling back to 0.
- The bot answers a message in a private chat.

Use a different bot (token) for `npm run dev`: long polling deletes the registered webhook, which stops the deployed bot receiving updates until it restarts.

Other container hosts work the same way. On Fly.io, for example, `fly launch` builds the `Dockerfile`; attach Postgres for `DATABASE_URL`, and set the other variables with `fly secrets set`.
