-- How many model-port calls each User has made on each Day, for the daily limit.
CREATE TABLE model_usage (
  user_id bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  day     date NOT NULL,
  calls   int NOT NULL CHECK (calls >= 0),
  PRIMARY KEY (user_id, day)
);
