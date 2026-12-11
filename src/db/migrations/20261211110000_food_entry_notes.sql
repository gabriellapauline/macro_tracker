-- A Preparation Correction's assumption ("🍳 USDA chicken breast + a lot of oil") and the
-- User's Notes, on the one Food Entry they were made for. Nothing else ever reads them.
ALTER TABLE food_entries ADD COLUMN preparation text;
ALTER TABLE food_entries ADD COLUMN note text;
