-- The Food Entry a User tapped Edit on, waiting for their reply. At most one per User.
CREATE TABLE pending_edits (
  user_id       bigint PRIMARY KEY REFERENCES users (telegram_id) ON DELETE CASCADE,
  food_entry_id bigint NOT NULL REFERENCES food_entries (id) ON DELETE CASCADE,
  started_at    timestamptz NOT NULL
);
CREATE INDEX pending_edits_food_entry ON pending_edits (food_entry_id);
