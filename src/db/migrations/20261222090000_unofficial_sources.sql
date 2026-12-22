-- Unofficial Sources (#80, ADR-0002): Nutrition Facts from a third-party site or a crowd-sourced database
-- (FatSecret, Open Food Facts, ...). They live in official_sources beside the other kinds because they share
-- everything else: name matching, contributor, sharing, reporting and the owner's review.
DO $$
DECLARE c record;
BEGIN
  -- The kind list and the brand-needs-a-link rule were created unnamed, so they are found by what they say.
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'official_sources'::regclass AND contype = 'c'
       AND (pg_get_constraintdef(oid) LIKE '%kind = ANY%' OR pg_get_constraintdef(oid) LIKE '%kind <> ''brand''%')
  LOOP
    EXECUTE format('ALTER TABLE official_sources DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE official_sources ADD CONSTRAINT official_sources_kind_check
  CHECK (kind IN ('brand', 'label_photo', 'hpb', 'usda', 'unofficial'));
-- A brand's published facts and an unofficial source are always linked.
ALTER TABLE official_sources ADD CONSTRAINT official_sources_linked
  CHECK (kind NOT IN ('brand', 'unofficial') OR url IS NOT NULL);
-- The site an unofficial source came from, e.g. "fatsecret.com"; null for every other kind.
ALTER TABLE official_sources ADD COLUMN site text;
ALTER TABLE official_sources ADD CONSTRAINT official_sources_unofficial_has_site
  CHECK (kind <> 'unofficial' OR (site IS NOT NULL AND site <> ''));
