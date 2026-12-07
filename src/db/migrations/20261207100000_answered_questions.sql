-- The Foods a nutrition answer was about, kept so its "Log this" button can log
-- them as a Meal later. Nothing is logged until the User taps. A tap logs the
-- Meal once; `logged_at` marks it used. Foods are Food Entries as shown in the
-- answer, so the Meal logged is what the User saw.
CREATE TABLE answered_questions (
  id           bigserial PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  food_entries jsonb NOT NULL,
  answered_at  timestamptz NOT NULL,
  -- A Day named in the question ("yesterday"); the Meal is logged to it.
  days_ago     integer NOT NULL DEFAULT 0,
  logged_at    timestamptz
);
