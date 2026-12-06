-- A User's Target history. Each row is the Target in force from `effective_from`
-- until the next row's Day, so a Day's Target is the latest row on or before it.
-- Setting a Target again on the same Day replaces that Day's row; earlier rows
-- are never changed, so past Days keep the Target they had.
CREATE TABLE targets (
  user_id        bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  effective_from date NOT NULL,
  protein        numeric NOT NULL,
  carbohydrate   numeric NOT NULL,
  fat            numeric NOT NULL,
  calories       numeric NOT NULL,
  set_at         timestamptz NOT NULL,
  PRIMARY KEY (user_id, effective_from),
  CONSTRAINT targets_non_negative CHECK (protein >= 0 AND carbohydrate >= 0 AND fat >= 0 AND calories >= 0)
);
