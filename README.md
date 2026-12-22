# macro_tracker

A Telegram bot that turns what you eat, described in text or photos, into macros, and compares each Day with your Target. Domain terms are defined in [GLOSSARY.md](GLOSSARY.md), and decisions are recorded in [docs/adr](docs/adr).

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env`. Set `TELEGRAM_BOT_TOKEN` (from @BotFather) and `GEMINI_API_KEY` (free at https://aistudio.google.com/apikey). On Gemini's free tier, Google may use what you send to improve its products. Official Source searches need web search, which Gemini's free tier doesn't include. The cheapest way to get them: keep Gemini's free tier for Meals and set `SEARCH_PROVIDER=anthropic` with `ANTHROPIC_API_KEY` (prepaid credits; about $0.012 per new Food searched, and web search must be enabled in the Claude Console's organization settings). Or turn on billing for the Gemini key's project (5,000 free searches a month). Without either, Foods are logged as Estimates. For generic Foods, set `USDA_API_KEY` (free) so they are looked up in USDA FoodData Central first. `GEMINI_SEARCH_MODEL` picks the Gemini model for the web-search step. To check your key can search, run `node --env-file-if-exists=.env --experimental-strip-types scripts/check-gemini-search.ts`. To use Claude instead, set `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`, or run `ant auth login`.
3. `npm run dev`, then message your bot in a private chat.

Without `DATABASE_URL`, data is kept in a local PGlite database under `.data/`.

Each User may make 50 model calls per Day, reset at midnight in their time zone. Set `MODEL_CALLS_PER_DAY` to change it (0 turns the model off). `MODEL_CALLS_PER_DAY_TOTAL` caps all Users together per Day (UTC, default 500); when it is reached everyone gets the limit reply and the owner is told once that Day.

### Usage limits and cost

Only Anthropic costs money: Official Source web searches (`SEARCH_PROVIDER=anthropic`) and `MODEL_PROVIDER=anthropic`. Every model call is recorded with its User, Day, provider, kind (meal, edit, label, search) and cost, worked out from the usage the response reports (input, output and cache tokens, and web search requests). Gemini's free tier costs $0 but still counts as a call.

- `ANTHROPIC_USD_PER_USER_PER_DAY` (default `0.10`): the most one User's Anthropic web searches may cost per Day, reset at their midnight. Other Anthropic calls (with `MODEL_PROVIDER=anthropic`) count towards it but are limited only by `MODEL_CALLS_PER_DAY`. Before a search the bot checks the User's remaining budget covers its worst case (3 searches at $0.01 plus a $0.02 token allowance, $0.05 in all). So a User can't spend their last $0.05: if the remaining budget is below that, the search is skipped, the Meal is still logged with Estimates, and the User is told once that Day.
- **Fallback to Anthropic (`MODEL_FALLBACK`, default `on`):** with `MODEL_PROVIDER=gemini` and `ANTHROPIC_API_KEY` set, a Gemini call (Meals and questions, photos, labels, Edits) that fails with a 5xx, a 429, a timeout or a network error is retried once on Anthropic. A 4xx other than 429, and a schema or validation failure, are not retried. Set `MODEL_FALLBACK=off` to turn it off; search keeps its own provider. A failed-over action counts as one model call under `MODEL_CALLS_PER_DAY` and the global cap (a User with one call left is still served), the fallback's real cost counts towards the two Anthropic budgets, and each one is logged with its reason, model and cost. Before retrying, the bot checks the remaining budget covers the fallback's worst case (about $0.004); if not, it is skipped and the User is told Gemini is busy.
- `ANTHROPIC_USD_PER_DAY_TOTAL` (default `0.50`): the same for all Users together per UTC Day. When it is reached, searches stop for everyone and the owner is told once.
- Prices are `claude-haiku-5-5`'s list prices, and can be overridden with `ANTHROPIC_INPUT_USD_PER_MTOK`, `ANTHROPIC_OUTPUT_USD_PER_MTOK`, `ANTHROPIC_LONG_INPUT_USD_PER_MTOK`, `ANTHROPIC_LONG_OUTPUT_USD_PER_MTOK` (prompts over 100K tokens) and `ANTHROPIC_WEB_SEARCH_USD_PER_1000`. Cache writes cost 1.25x the input price and cache reads 0.1x.
- `/usage` shows a User their own Day, like `🤖 calls 12 / 50 · 🔎 searches 3 · 💵 $0.031 / $0.10`. The owner's `/usage` also shows every User's Day and today's total against the global limits.
- The owner's `/limits` lists the defaults and any overrides. `/limits <user> calls <n>` and `/limits <user> usd <amount>` set one User's own limits (`<user>` is an id, @username or first name), and `/limits <user> default` clears them.

## Invite-only access

The bot is invite-only. Set `OWNER_TELEGRAM_ID` to your Telegram user ID (message @userinfobot to find it); it is required with `NODE_ENV=production` or `WEBHOOK_URL`, so a deployed bot is never open to everyone. Locally, leave it unset and anyone can use the bot.

- The owner can always use the bot. `/invite` gives the owner a one-time code like `JX7K-29QF`, valid for 7 days.
- A friend sends `/start <code>` or just the code (with its hyphen). It admits them once, then it is used up.
- `/users` lists who has joined (name, @username, id, join Day and the start of their code). `/revoke <id, @username or first name>` removes someone's access: their data is kept, they aren't told, and they can only rejoin with a new code. If a first name matches several Users, use the id.
- Anyone else gets one invite-only reply an hour and nothing more: no model calls, no Official Source lookups. Codes are stored as hashes, and a stranger is limited to 5 code guesses an hour.
- Users who already had data when invites shipped are admitted by the migration.
- Every Food is backed by a source when one can be found (ADR-0002). In order: a stored source (any kind, best-ranked), then for a branded or restaurant Food one web search that answers with the brand's own facts or else a third-party site's, and for a generic Food USDA; then Open Food Facts (free, keyless) for packaged Foods, then a cheap snippet-only web search that may use third-party sites (FatSecret, MyNetDiary and so on). Only if none of that finds a credible source is the Food an Estimate. The reply says where each number came from: `source: <link>` for the brand or a government database, `🌐 fatsecret.com (unofficial) · <link>` for an Unofficial Source, `🏷️ label photo`, or `⚠️ Estimate: no source found`. Unofficial Sources always rank below every other kind, are used only when credible against the Estimate, and are shared and reported like the others.
- Shared Official Sources are guarded: a brand search result far from the model's Estimate is used only by the User who searched until a second User's search agrees (label photos are trusted and shared at once). The reply that logs a Food Entry backed by one has a `🚩 wrong` button; the owner reviews reports with `/sources reported`, `/sources keep <id>` and `/sources remove <id>`.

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

Deployed, the bot receives Telegram updates by webhook: with `WEBHOOK_URL` set it listens on `PORT`, registers `<WEBHOOK_URL>/telegram` with Telegram, and rejects any request without the `X-Telegram-Bot-Api-Secret-Token` header matching `WEBHOOK_SECRET`. `GET /health` answers 200. With `NODE_ENV=production` (set by the `Dockerfile`) it refuses to start without `WEBHOOK_URL` and `DATABASE_URL`, so it never long-polls or keeps data in a PGlite file on the host. Migrations run on every start, before it takes updates. Secrets live in the host's variables, never in the repo.

The bot answers each update as soon as it has queued it, then handles it in the background. One User's updates are handled one at a time, in the order they were sent; different Users' updates run at the same time, so a slow Meal (Official Source searches can take minutes) never makes anyone else wait. Telegram never times out waiting, so it doesn't send the update again. Each update is recorded in Postgres as it is taken, so one Telegram does send again (even to a restarted or newer instance) is skipped, and a Meal is never logged twice. A failed update gets the bot's apology. An update still running after 3 minutes is logged; its User's next update keeps waiting for it. During a redeploy the old and new instance can briefly overlap, so order is only kept within one instance.

The trade-off: an update is answered before it is handled, so if the process dies first (a crash, or a kill before shutdown finishes), that update is lost and the User gets no reply. A normal stop waits up to 170 seconds for the updates it has taken, which covers a slow Meal or two per User; if a User has more slow Meals queued than that, the rest are lost too.

Railway is the primary target: it builds the `Dockerfile`, uses `/health` as the deploy health check, and gives a stopping deploy 180 seconds (`drainingSeconds`) to finish the updates it has taken before it is killed (see `railway.json`).

1. In [Railway](https://railway.com), create a project with **New Project → Deploy from GitHub repo**, and pick this repo. The first deploy fails until step 5 sets every variable; that's expected.
2. In the project, add Postgres with **+ New → Database → PostgreSQL**.
3. In the bot service's **Settings → Networking**, click **Generate Domain**, and enter port `8080` when asked. Note the domain, e.g. `macro-tracker-production.up.railway.app`.
4. Generate a webhook secret: `openssl rand -hex 32`.
5. In the bot service's **Variables**, set:
   - `TELEGRAM_BOT_TOKEN`: from @BotFather.
   - `DATABASE_URL`: `${{Postgres.DATABASE_URL}}`, a reference to the Postgres service.
   - `WEBHOOK_URL`: the domain from step 3 with `https://` and no path, e.g. `https://macro-tracker-production.up.railway.app`.
   - `WEBHOOK_SECRET`: the secret from step 4 (`A-Z a-z 0-9 _ -`, up to 256 characters).
   - `PORT`: `8080`, the port from step 3.
   - `MODEL_PROVIDER`: `gemini` (default) or `anthropic`.
   - `GEMINI_API_KEY`, or `ANTHROPIC_API_KEY` with `MODEL_PROVIDER=anthropic`.
   - `MODEL_FALLBACK` (optional): `off` stops Gemini calls that fail from being retried on Anthropic when `ANTHROPIC_API_KEY` is set.
   - `SEARCH_PROVIDER` (optional): `anthropic` or `gemini`, for Official Source searches only. Unset, searches use `MODEL_PROVIDER`.
   - `OPEN_FOOD_FACTS` (optional): `off` skips Open Food Facts, whose free keyless API is otherwise asked for packaged Foods. Its entries are crowd-sourced, so they are Unofficial Sources.
   - `USDA_API_KEY` (optional): a free key from https://fdc.nal.usda.gov/api-key-signup. Generic Foods (an apple, two eggs) are then looked up in USDA FoodData Central instead of a paid web search, and stored as Official Sources. Unset, the bot logs a warning at start and generic Foods are Estimates. Singapore's HPB database (SG FoodID) has no public API, so it isn't looked up yet.

   Railway redeploys when variables change.

Check it's working:

- The deploy log shows `Receiving updates by webhook at https://…/telegram`.
- `curl https://<your domain>/health` prints `ok`.
- `curl https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo` shows your URL and `max_connections: 1`, with no `last_error_message` and `pending_update_count` falling back to 0.
- The bot answers a message in a private chat.

Use a different bot (token) for `npm run dev`: long polling deletes the registered webhook, which stops the deployed bot receiving updates until it restarts.

Other container hosts work the same way, given the same settings: Postgres for `DATABASE_URL`, the variables above as secrets, a health check on `GET /health`, and at least 180 seconds between the stop signal and the kill. On Fly.io, for example, `fly launch` builds the `Dockerfile`. Set the variables with `fly secrets set`, and in `fly.toml` set `kill_timeout = 180`, `internal_port = 8080`, and an `[[http_service.checks]]` entry with `path = "/health"`. Fly's default 5 seconds before the kill would cut off updates being handled.
