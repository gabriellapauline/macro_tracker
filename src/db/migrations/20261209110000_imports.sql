-- An import waiting for the User to confirm replacing the Days it overlaps. At most one per User.
-- `parsed` is the file's Food Entries and Day Targets, so the confirming tap needs no file.
CREATE TABLE pending_imports (
  user_id    bigint PRIMARY KEY REFERENCES users (telegram_id) ON DELETE CASCADE,
  parsed     jsonb NOT NULL,
  -- Carried by the prompt's buttons, so a tap on an older prompt is recognised.
  token      text NOT NULL,
  created_at timestamptz NOT NULL
);
