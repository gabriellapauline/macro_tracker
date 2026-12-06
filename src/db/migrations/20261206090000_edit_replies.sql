-- The messages that used up a pending edit, so the same message reaching the
-- bot again (or the User sending the same reply again) is never applied twice
-- or logged as a Meal. In a private chat the chat is the User's own, so the
-- User and Telegram's message id identify the message.
CREATE TABLE edit_replies (
  user_id     bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  message_id  bigint NOT NULL,
  -- The reply, normalised, and whether it changed a Food Entry or Meal.
  reply       text NOT NULL,
  applied     boolean NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX edit_replies_latest ON edit_replies (user_id, received_at);
