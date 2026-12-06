-- Telegram updates the bot has taken, so one Telegram sends again (even to a
-- restarted or newer instance) is skipped and its Meal never logged twice.
CREATE TABLE telegram_updates (
  update_id bigint PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);
