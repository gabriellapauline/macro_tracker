-- Guarding shared Official Sources against poisoning (#56).
-- Who contributed a source: the User whose label photo or web search added it. Null for a government
-- database lookup, and for sources stored before this existed. retrieved_at is when.
ALTER TABLE official_sources ADD COLUMN contributed_by bigint;

-- Whether other Users may use the source. Only its contributor may use one that isn't shared: a source whose
-- Calories weren't credible against the Estimate waits until a second User's source agrees, and a reported
-- source waits for the owner. Everything stored before this existed stays shared.
ALTER TABLE official_sources ADD COLUMN shared boolean NOT NULL DEFAULT true;

-- The owner's review: 'reported' (a User flagged it), 'kept' (the owner reviewed it and it is shared again),
-- or 'removed' (nobody uses it any more; Food Entries logged with it keep it).
ALTER TABLE official_sources ADD COLUMN review text NOT NULL DEFAULT 'none' CHECK (review IN ('none', 'reported', 'kept', 'removed'));
ALTER TABLE official_sources ADD COLUMN reported_by bigint;
ALTER TABLE official_sources ADD COLUMN reported_at timestamptz;
