-- A User's typed fix to a Food's Nutrition Facts (ADR-0001). Private to the
-- User, and deleted with them. One per Food: a newer fix replaces the older.
-- The Macros and Calories are for the amount it was made on: ref_servings
-- items (a count), or ref_grams when that amount was a weight, so a later Food
-- Entry scales them.
CREATE TABLE nutrition_corrections (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  -- The Food's name reduced for matching (words, singular), as food-names.ts does.
  name_key      text NOT NULL,
  food_name     text NOT NULL,
  protein       numeric NOT NULL CHECK (protein >= 0),
  carbohydrate  numeric NOT NULL CHECK (carbohydrate >= 0),
  fat           numeric NOT NULL CHECK (fat >= 0),
  calories      numeric NOT NULL CHECK (calories >= 0),
  ref_servings  numeric NOT NULL DEFAULT 1 CHECK (ref_servings > 0),
  ref_grams     numeric CHECK (ref_grams > 0),
  corrected_at  timestamptz NOT NULL,
  -- When the User was told a newer Official Source replaced this correction; null until then.
  notified_at   timestamptz,
  UNIQUE (user_id, name_key)
);

-- The question "portion or nutrition?" the bot asked about a reply to Edit,
-- with both readings. At most one per User.
CREATE TABLE pending_correction_choices (
  user_id       bigint PRIMARY KEY REFERENCES users (telegram_id) ON DELETE CASCADE,
  food_entry_id bigint NOT NULL REFERENCES food_entries (id) ON DELETE CASCADE,
  portion       jsonb NOT NULL,
  facts         jsonb NOT NULL,
  asked_at      timestamptz NOT NULL
);

-- A label photo sent as a correction waits for its product's name: which Food Entry it fixes.
ALTER TABLE pending_labels ADD COLUMN food_entry_id bigint REFERENCES food_entries (id) ON DELETE CASCADE;
