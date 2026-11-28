-- How a person likes to read lessons (reading-preferences.ts): text size, line spacing, line
-- width, typeface and colours, saved on the account so they follow the person between devices.
-- One JSON object per person; the API validates its keys and values, the column only that it is
-- an object. NULL means never saved (or cleared): the apps then use their own defaults.
-- Like app_users.locale it is cleared when the account is erased (account-erasure.ts).
-- Additive: existing accounts keep NULL.
ALTER TABLE app_users
  ADD COLUMN reading_preferences jsonb CHECK (reading_preferences IS NULL OR jsonb_typeof(reading_preferences) = 'object');
