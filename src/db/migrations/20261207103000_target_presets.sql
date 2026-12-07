-- Target Presets, the Weekly Schedule, Day Overrides and Day Targets.
-- A Day's Target is, in order: its Day Target (frozen), its Day Override's preset,
-- its weekday's preset in the Weekly Schedule, then the `targets` history.

-- A named, reusable Target. `name` is lower case, so names are not case sensitive.
CREATE TABLE target_presets (
  user_id      bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  name         text NOT NULL,
  protein      numeric NOT NULL,
  carbohydrate numeric NOT NULL,
  fat          numeric NOT NULL,
  calories     numeric NOT NULL,
  PRIMARY KEY (user_id, name),
  CONSTRAINT target_presets_non_negative CHECK (protein >= 0 AND carbohydrate >= 0 AND fat >= 0 AND calories >= 0)
);

-- The preset for each weekday (1 = Monday ... 7 = Sunday). `effective_from` is the Day
-- the assignment was made: it never applies to earlier Days, so a new schedule can't
-- give Targets to Days from before it existed.
CREATE TABLE weekly_schedule (
  user_id        bigint NOT NULL,
  weekday        smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  preset_name    text NOT NULL,
  effective_from date NOT NULL,
  PRIMARY KEY (user_id, weekday),
  FOREIGN KEY (user_id, preset_name) REFERENCES target_presets (user_id, name) ON DELETE CASCADE ON UPDATE CASCADE
);

-- A different preset for one Day.
CREATE TABLE day_overrides (
  user_id     bigint NOT NULL,
  day         date NOT NULL,
  preset_name text NOT NULL,
  PRIMARY KEY (user_id, day),
  FOREIGN KEY (user_id, preset_name) REFERENCES target_presets (user_id, name) ON DELETE CASCADE ON UPDATE CASCADE
);

-- A Day's Target, frozen: a copy that later preset, schedule or override changes leave alone.
CREATE TABLE day_targets (
  user_id      bigint NOT NULL REFERENCES users (telegram_id) ON DELETE CASCADE,
  day          date NOT NULL,
  protein      numeric NOT NULL,
  carbohydrate numeric NOT NULL,
  fat          numeric NOT NULL,
  calories     numeric NOT NULL,
  PRIMARY KEY (user_id, day),
  CONSTRAINT day_targets_non_negative CHECK (protein >= 0 AND carbohydrate >= 0 AND fat >= 0 AND calories >= 0)
);
