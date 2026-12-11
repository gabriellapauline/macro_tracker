-- The question "portion or nutrition?" waits with the rest of its Edit: the other changes
-- the reply asked for, applied together with the answer.
ALTER TABLE pending_correction_choices ADD COLUMN others jsonb NOT NULL DEFAULT '[]';
