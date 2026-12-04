-- Official Sources: Nutrition Facts per stated serving, shared by every User (ADR-0001).
-- Found by name matching, so typos and partial names still match.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE official_sources (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  food_name    text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('brand', 'label_photo', 'hpb', 'usda')),
  serving      text NOT NULL,
  protein      numeric NOT NULL CHECK (protein >= 0),
  carbohydrate numeric NOT NULL CHECK (carbohydrate >= 0),
  fat          numeric NOT NULL CHECK (fat >= 0),
  -- Null when the source gives no Calories; they are then worked out as 4/4/9.
  calories     numeric CHECK (calories >= 0),
  url          text,
  retrieved_at timestamptz NOT NULL
);
CREATE INDEX official_sources_food_name_trgm ON official_sources USING gin (food_name gin_trgm_ops);
CREATE INDEX official_sources_food_name_fts ON official_sources USING gin (to_tsvector('simple', food_name));

ALTER TABLE food_entries ADD COLUMN official_source_id bigint REFERENCES official_sources (id);
ALTER TABLE food_entries ADD CONSTRAINT food_entries_official_has_source
  CHECK (provenance <> 'official' OR official_source_id IS NOT NULL);
