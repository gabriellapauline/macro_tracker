-- An import waiting for the User to confirm replacing the Days it overlaps. At most one per User.
-- `parsed` is the file's Food Entries and Day Targets, so the confirming tap needs no file.
CREATE TABLE pending_imports (
  user_id    bigint PRIMARY KEY REFERENCES users (telegram_id) ON DELETE CASCADE,
  parsed     jsonb NOT NULL,
  -- Carried by the prompt's buttons, so a tap on an older prompt is recognised.
  token      text NOT NULL,
  -- A new "imported" Target held back because the schedule already uses that preset: saved only on "Use for every day".
  deferred_preset jsonb,
  created_at timestamptz NOT NULL
);

-- After an import with Targets, a User who already has presets or a schedule chooses whether "imported"
-- goes on every weekday. At most one per User; `token` is carried by the choice's buttons.
CREATE TABLE pending_schedule_choices (
  user_id    bigint PRIMARY KEY REFERENCES users (telegram_id) ON DELETE CASCADE,
  token      text NOT NULL,
  -- A new "imported" Target held back because the schedule already uses that preset: saved only on "Use for every day".
  deferred_preset jsonb,
  created_at timestamptz NOT NULL
);
