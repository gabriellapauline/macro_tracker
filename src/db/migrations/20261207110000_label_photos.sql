-- A label photo the User hasn't named yet: the bot asked for the product's
-- name and waits for the answer. At most one per User.
CREATE TABLE pending_labels (
  user_id     bigint PRIMARY KEY REFERENCES users (telegram_id) ON DELETE CASCADE,
  -- The label as the model read it (Nutrition Facts per serving).
  reading     jsonb NOT NULL,
  -- The Meal's Day, as the photo's caption gave it: 0 is the day it was sent.
  days_ago    int NOT NULL CHECK (days_ago >= 0),
  received_at timestamptz NOT NULL
);

-- A label the User wouldn't name applies to that Food Entry only: it isn't an
-- Official Source row, so the entry records the photo's date itself.
ALTER TABLE food_entries ADD COLUMN label_photo_at timestamptz;
ALTER TABLE food_entries DROP CONSTRAINT food_entries_provenance_check;
ALTER TABLE food_entries ADD CONSTRAINT food_entries_provenance_check
  CHECK (provenance IN ('estimate', 'official', 'nutrition_correction', 'imported', 'label_photo'));
ALTER TABLE food_entries ADD CONSTRAINT food_entries_label_photo_has_date
  CHECK (provenance <> 'label_photo' OR label_photo_at IS NOT NULL);

-- What a source's facts are stated per: one serving (the default, as brands'
-- published facts are), or per 100 g/ml for a label that gives nothing else.
-- serving_size is how much one serving weighs, when the source says; a count of
-- items scales by servings, a weight by serving_size, and per 100 g facts only by a weight.
ALTER TABLE official_sources ADD COLUMN basis text NOT NULL DEFAULT 'serving' CHECK (basis IN ('serving', 'per_100'));
ALTER TABLE official_sources ADD COLUMN serving_size numeric CHECK (serving_size > 0);
ALTER TABLE official_sources ADD COLUMN serving_unit text NOT NULL DEFAULT 'g' CHECK (serving_unit IN ('g', 'ml'));
