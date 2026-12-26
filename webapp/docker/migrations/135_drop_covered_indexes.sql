-- migrations/135_drop_covered_indexes.sql — eight indexes another one covers.
--
-- Each is a plain index whose columns are the leading columns of another
-- index on the same table (a unique constraint, for most), so the database
-- answers the same lookups from the wider one and only spends writes on the
-- narrow one.
--
-- The covering index is looked up before anything is dropped: an install
-- whose schema differs keeps its index. Unique indexes and constraints are
-- never touched.
--
-- 001_base.sql and 012_device_sessions.sql still create some of them, so a
-- fresh install makes and drops them, and a re-run of those files is followed
-- by this one. Additive and idempotent.

DO $$
DECLARE
  idx RECORD;
BEGIN
  FOR idx IN
    SELECT narrow.indexrelid::regclass AS name
      FROM pg_index narrow
      JOIN pg_class c ON c.oid = narrow.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_am am ON am.oid = c.relam
     WHERE n.nspname = 'public'
       AND am.amname = 'btree'
       AND c.relname IN (
         'idx_events_calendar',
         'idx_settings_family',
         'idx_recipes_family',
         'idx_recipe_tags_family',
         'idx_meal_plans_family',
         'idx_item_catalog_family',
         'idx_notification_preferences_family',
         'idx_device_sessions_lookup'
       )
       AND NOT narrow.indisunique
       AND narrow.indexprs IS NULL
       AND EXISTS (
         SELECT 1
           FROM pg_index wide
           JOIN pg_class wc ON wc.oid = wide.indexrelid
          WHERE wide.indrelid = narrow.indrelid
            AND wide.indexrelid <> narrow.indexrelid
            AND wc.relam = c.relam
            AND wide.indisvalid AND wide.indisready
            AND wide.indpred IS NULL            -- covers every row
            AND wide.indexprs IS NULL
            AND wide.indnkeyatts >= narrow.indnkeyatts
            AND NOT EXISTS (                    -- same leading columns, sorted alike
              SELECT 1 FROM generate_series(0, narrow.indnkeyatts - 1) k
               WHERE wide.indkey[k] <> narrow.indkey[k]
                  OR wide.indclass[k] <> narrow.indclass[k]
                  OR wide.indcollation[k] <> narrow.indcollation[k]
                  OR wide.indoption[k] <> narrow.indoption[k]
            )
       )
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %s', idx.name);
  END LOOP;
END $$;
