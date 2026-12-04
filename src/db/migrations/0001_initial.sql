CREATE TABLE users (
  telegram_id bigint PRIMARY KEY,
  time_zone   text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meals (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  day         date NOT NULL,
  received_at timestamptz NOT NULL
);
CREATE INDEX meals_user_day ON meals (user_id, day);

CREATE TABLE food_entries (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  meal_id      bigint NOT NULL REFERENCES meals (id) ON DELETE CASCADE,
  position     int NOT NULL,
  name         text NOT NULL,
  quantity     text NOT NULL,
  protein      numeric NOT NULL,
  carbohydrate numeric NOT NULL,
  fat          numeric NOT NULL,
  calories     numeric NOT NULL,
  provenance   text NOT NULL CHECK (provenance IN ('estimate', 'official', 'nutrition_correction', 'imported'))
);
