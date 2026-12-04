# macro_tracker

A Telegram bot that turns what you eat, described in text or photos, into macros, and compares each Day with your Target. Domain terms are defined in [GLOSSARY.md](GLOSSARY.md), and decisions are recorded in [docs/adr](docs/adr).

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env` and set `TELEGRAM_BOT_TOKEN` (from @BotFather). For Claude, either set `ANTHROPIC_API_KEY` or run `ant auth login`.
3. `npm run dev`, then message your bot in a private chat.

Without `DATABASE_URL`, data is kept in a local PGlite database under `.data/`.

## Test

`npm test` runs the bot-core tests against an in-process Postgres (PGlite) and a scripted fake model. `npm run typecheck` runs the type checker.
