-- Official Sources: Nutrition Facts per stated serving, shared by every User (ADR-0001).
-- Found by name matching, so typos and a missing brand still match.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE official_sources (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('brand', 'label_photo', 'hpb', 'usda')),
  -- The full name, brand first, e.g. "McDonald's Big Mac", and the name without the brand, e.g. "Big Mac".
  food_name    text NOT NULL,
  product      text NOT NULL,
  -- Both names reduced for matching by the app (lower case, words separated by single spaces).
  name_key     text NOT NULL CHECK (name_key <> ''),
  product_key  text NOT NULL,
  serving      text NOT NULL,
  protein      numeric NOT NULL CHECK (protein >= 0),
  carbohydrate numeric NOT NULL CHECK (carbohydrate >= 0),
  fat          numeric NOT NULL CHECK (fat >= 0),
  -- Null when the source gives no Calories; they are then worked out as 4/4/9.
  calories     numeric CHECK (calories >= 0),
  url          text,
  retrieved_at timestamptz NOT NULL,
  -- A brand's or restaurant's published facts are always linked.
  CHECK (kind <> 'brand' OR url IS NOT NULL)
);
-- Rows are never updated, so a Food Entry keeps the source it was logged with;
-- when several match a Food, the newest wins.
CREATE INDEX official_sources_name_trgm ON official_sources USING gin (name_key gin_trgm_ops);
CREATE INDEX official_sources_product_trgm ON official_sources USING gin (product_key gin_trgm_ops);

ALTER TABLE food_entries ADD COLUMN official_source_id bigint REFERENCES official_sources (id);
ALTER TABLE food_entries ADD CONSTRAINT food_entries_official_has_source
  CHECK (provenance <> 'official' OR official_source_id IS NOT NULL);
