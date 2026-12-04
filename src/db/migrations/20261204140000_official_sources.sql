-- Official Sources: Nutrition Facts per stated serving, shared by every User (ADR-0001).
-- Found by name matching, so typos and a missing brand still match.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- A Food name reduced for matching: lower case, apostrophes dropped, anything
-- else that isn't a letter or digit turned into single spaces.
CREATE FUNCTION food_name_key(name text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN btrim(regexp_replace(regexp_replace(lower(name), '[''’]', '', 'g'), '[^[:alnum:]]+', ' ', 'g'));

-- The number of words in a food_name_key.
CREATE FUNCTION food_name_words(name_key text) RETURNS int
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN cardinality(string_to_array(nullif(name_key, ''), ' '));

CREATE TABLE official_sources (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('brand', 'label_photo', 'hpb', 'usda')),
  -- The full name, brand first, e.g. "McDonald's Big Mac", and the name without the brand, e.g. "Big Mac".
  food_name    text NOT NULL,
  product      text NOT NULL,
  name_key     text NOT NULL GENERATED ALWAYS AS (food_name_key(food_name)) STORED,
  product_key  text NOT NULL GENERATED ALWAYS AS (food_name_key(product)) STORED,
  serving      text NOT NULL,
  protein      numeric NOT NULL CHECK (protein >= 0),
  carbohydrate numeric NOT NULL CHECK (carbohydrate >= 0),
  fat          numeric NOT NULL CHECK (fat >= 0),
  -- Null when the source gives no Calories; they are then worked out as 4/4/9.
  calories     numeric CHECK (calories >= 0),
  url          text,
  retrieved_at timestamptz NOT NULL
);
-- One Official Source of each kind per Food: a newer one replaces the older.
CREATE UNIQUE INDEX official_sources_kind_name ON official_sources (kind, name_key);
CREATE INDEX official_sources_name_trgm ON official_sources USING gin (name_key gin_trgm_ops);
CREATE INDEX official_sources_product_trgm ON official_sources USING gin (product_key gin_trgm_ops);

ALTER TABLE food_entries ADD COLUMN official_source_id bigint REFERENCES official_sources (id);
ALTER TABLE food_entries ADD CONSTRAINT food_entries_official_has_source
  CHECK (provenance <> 'official' OR official_source_id IS NOT NULL);
