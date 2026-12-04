ALTER TABLE food_entries ADD CONSTRAINT food_entries_nutrition_non_negative
  CHECK (protein >= 0 AND carbohydrate >= 0 AND fat >= 0 AND calories >= 0);
