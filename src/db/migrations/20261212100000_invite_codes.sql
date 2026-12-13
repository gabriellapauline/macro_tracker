-- Invite-only access. A User is admitted once admitted_at is set (the owner needs no row).
-- Everyone who already has a row when this ships keeps working.
ALTER TABLE users ADD COLUMN admitted_at timestamptz;
-- Who the owner is looking at in /users: Telegram's first name and @username (untrusted text, sanitized
-- before it is stored), and the first 4 characters of the code that admitted them (null if admitted before invites).
ALTER TABLE users ADD COLUMN first_name text;
ALTER TABLE users ADD COLUMN username text;
ALTER TABLE users ADD COLUMN invite_hint text;
UPDATE users SET admitted_at = now();

-- One-time invite codes. Only the SHA-256 of a code is kept, so a database leak gives out no usable code.
-- used_by is not a foreign key: a deleted User must not make their code usable again.
CREATE TABLE invite_codes (
  code_hash  bytea PRIMARY KEY,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_by    bigint,
  used_at    timestamptz
);

-- What it takes to rate-limit someone who isn't admitted, without giving them a users row.
CREATE TABLE uninvited_contacts (
  telegram_id   bigint PRIMARY KEY,
  window_start  timestamptz NOT NULL,
  messages      int NOT NULL,
  code_attempts int NOT NULL
);

-- Model calls across all Users on a (UTC) Day, for the global cap.
CREATE TABLE model_usage_total (
  day   date PRIMARY KEY,
  calls int NOT NULL CHECK (calls >= 0)
);

-- Messages sent to the owner on the bot's own initiative, so each kind goes out once a Day.
CREATE TABLE owner_notices (
  day  date NOT NULL,
  kind text NOT NULL,
  PRIMARY KEY (day, kind)
);

-- Pruning old windows runs on every stranger's message, so it must not scan the table.
CREATE INDEX uninvited_contacts_window_start ON uninvited_contacts (window_start);
