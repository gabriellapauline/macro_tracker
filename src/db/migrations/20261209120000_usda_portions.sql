-- A government database's entry as it names the Food, whether it matched only once the name's descriptive
-- words were dropped ("soft boiled egg" -> "Egg, whole, cooked, hard-boiled"), and its common portion
-- ("1 large = 50 g"), kept so later lookups of a Food without a weight need no further call.
ALTER TABLE official_sources ADD COLUMN entry_name text;
ALTER TABLE official_sources ADD COLUMN near_match boolean NOT NULL DEFAULT false;
-- The weight of one, and what it is called.
ALTER TABLE official_sources ADD COLUMN portion_grams numeric CHECK (portion_grams > 0);
ALTER TABLE official_sources ADD COLUMN portion_label text;
ALTER TABLE official_sources ADD CONSTRAINT official_sources_portion_has_label
  CHECK ((portion_grams IS NULL) = (portion_label IS NULL));
