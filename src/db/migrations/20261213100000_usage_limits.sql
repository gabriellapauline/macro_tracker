-- What each model call cost, one row per provider response (a search can take several), so spend can be limited and seen.
-- Money is whole millionths of a US dollar, so sums are exact. `day` is the User's Day, `utc_day` the UTC one for the global budget.
-- A call that never got a response still leaves one row (provider 'unknown', cost 0).
CREATE TABLE model_calls (
  id                    bigserial PRIMARY KEY,
  user_id               bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  day                   date NOT NULL,
  utc_day               date NOT NULL,
  provider              text NOT NULL,
  model                 text,
  kind                  text NOT NULL,
  input_tokens          int NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens         int NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_creation_tokens int NOT NULL DEFAULT 0 CHECK (cache_creation_tokens >= 0),
  cache_read_tokens     int NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  web_searches          int NOT NULL DEFAULT 0 CHECK (web_searches >= 0),
  cost_micros           bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0)
);
CREATE INDEX model_calls_user_day ON model_calls (user_id, day);
CREATE INDEX model_calls_utc_day ON model_calls (utc_day);
CREATE INDEX model_calls_day ON model_calls (day);

-- The owner's per-User overrides of the daily limits; null means the default.
ALTER TABLE users ADD COLUMN calls_limit int CHECK (calls_limit >= 0);
ALTER TABLE users ADD COLUMN anthropic_limit_micros bigint CHECK (anthropic_limit_micros >= 0);

-- Messages sent to a User on the bot's own initiative, so each kind goes out once per User per Day.
CREATE TABLE user_notices (
  user_id bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  day     date NOT NULL,
  kind    text NOT NULL,
  PRIMARY KEY (user_id, day, kind)
);
