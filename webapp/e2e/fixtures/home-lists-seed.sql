-- The family HOME_LISTS_CODE names (home-list-widgets-ui, home-frame): a
-- screenful and more in every list on Home, and the screensaver off. Join
-- code CLAUDEHLST. Running it again puts the family back as it was: the
-- tick-off test changes it. For a throwaway or development database:
--
--   docker exec -i <db container> psql -U postgres -d postgres -v ON_ERROR_STOP=1 < e2e/fixtures/home-lists-seed.sql
--
-- To remove it afterwards, run the first three statements only.
BEGIN;
SELECT set_config('kinboard.hard_delete', 'on', true);
DELETE FROM devices WHERE family_id = 'c1a0de00-1157-4000-8000-00000000f001';
DELETE FROM families WHERE id = 'c1a0de00-1157-4000-8000-00000000f001';

INSERT INTO families (id, name, join_code, setup_completed)
VALUES ('c1a0de00-1157-4000-8000-00000000f001', 'claude-home-lists', 'CLAUDEHLST', true);

CREATE TEMP TABLE hl ON COMMIT DROP AS
SELECT f AS fam, public.family_today(f) AS today, public.family_time_zone(f) AS tz
FROM (VALUES ('c1a0de00-1157-4000-8000-00000000f001'::uuid)) v(f);

INSERT INTO settings (family_id, key, value)
SELECT fam, key, value FROM hl, LATERAL (VALUES
  ('screensaver', '{"screensaverTimeout": 0}'::jsonb),
  ('holiday_region', '{"code": "DE-NI", "chosen": true}'::jsonb),
  ('schedule_widget', '{"tomorrowFrom": "off"}'::jsonb),
  ('countdowns', (SELECT jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'title', t, 'date', to_char(today + (n * 9)::int, 'YYYY-MM-DD'), 'icon', '🎉') ORDER BY n)
     FROM unnest(ARRAY['Summer holidays', 'School trip', 'Concert', 'New bikes', 'Camping', 'Grandma visits', 'Swimming badge', 'Moving day']) WITH ORDINALITY c(t, n)))
) s(key, value)
ON CONFLICT (family_id, key) DO UPDATE SET value = EXCLUDED.value;

INSERT INTO people (id, family_id, name, color, is_child)
SELECT ('c1a0de00-1157-4000-8000-0000000000a' || n)::uuid, fam, name, color, child FROM hl,
  (VALUES (1, 'Anna', '#e57373', false), (2, 'Henrik', '#64b5f6', true), (3, 'Enno', '#81c784', true)) p(n, name, color, child);

INSERT INTO schedules (family_id, person_id, day_of_week, time_slots)
SELECT fam, ('c1a0de00-1157-4000-8000-0000000000a' || n)::uuid, dow,
  '[{"period":1,"start":"08:00","end":"08:45","subject":"Maths"},{"period":2,"start":"08:50","end":"09:35","subject":"German"}]'::jsonb
FROM hl, generate_series(2, 3) n, generate_series(0, 6) dow;

INSERT INTO todos (family_id, title, person_id, due_date)
SELECT fam, t, ('c1a0de00-1157-4000-8000-0000000000a' || (1 + n % 3))::uuid, today + (greatest(n - 8, 0))::int
FROM hl, unnest(ARRAY['Water the plants', 'Empty the dishwasher', 'Feed the cat', 'Tidy the hallway', 'Hang up the washing', 'Pack the sports bag',
  'Call the dentist', 'Take the parcel back', 'Sort the socks', 'Clean the bikes', 'Mow the lawn', 'Write the invitations']) WITH ORDINALITY x(t, n);

INSERT INTO shopping_items (family_id, name)
SELECT fam, t FROM hl, unnest(ARRAY['Milk', 'Bread', 'Butter', 'Apples', 'Tomatoes', 'Pasta', 'Rice', 'Cheese', 'Yoghurt', 'Eggs', 'Coffee', 'Bananas', 'Potatoes', 'Onions']) t;

INSERT INTO notes (family_id, content)
SELECT fam, t FROM hl, unnest(ARRAY['The plumber comes on Thursday', 'Wifi code is on the fridge', 'Return the library books', 'Spare key is with the neighbours',
  'Swimming lesson moved to four', 'Buy a present for Mia', 'Bring the form to school', 'Car needs winter tyres']) t;

INSERT INTO messages (family_id, body)
SELECT fam, t FROM hl, unnest(ARRAY['Dinner is ready', 'Back at six', 'Please bring the bins in', 'Who has the charger?', 'Training is cancelled', 'Shoes on, we leave in five',
  'Grandpa called', 'Laundry is done']) t;

INSERT INTO birthdays (family_id, name, date)
SELECT fam, t, (today + (n * 11)::int - interval '40 years')::date
FROM hl, unnest(ARRAY['Grandma Ilse', 'Uncle Jan', 'Aunt Kate', 'Mia', 'Paul', 'Cousin Lea', 'Grandpa Karl', 'Tom']) WITH ORDINALITY x(t, n);

INSERT INTO meal_plans (id, family_id, week_start)
SELECT 'c1a0de00-1157-4000-8000-00000000e001', fam, date_trunc('week', today)::date FROM hl;
INSERT INTO meal_plan_entries (meal_plan_id, date, meal_type, note)
SELECT 'c1a0de00-1157-4000-8000-00000000e001', today, ty, t FROM hl,
  (VALUES ('breakfast', 'Porridge'), ('breakfast', 'Toast with jam'), ('lunch', 'Tomato soup'), ('lunch', 'Cheese sandwiches'),
          ('dinner', 'Spaghetti bolognese'), ('dinner', 'Green salad'), ('snack', 'Apple slices'), ('snack', 'Carrot sticks')) m(ty, t);

INSERT INTO calendars (id, family_id, name, color, is_waste_collection)
SELECT 'c1a0de00-1157-4000-8000-00000000c001'::uuid, fam, 'Family', '#3b82f6', false FROM hl
UNION ALL SELECT 'c1a0de00-1157-4000-8000-00000000c002'::uuid, fam, 'Bins', '#795548', true FROM hl;

-- Whole days: today's never end before the test looks.
INSERT INTO events (calendar_id, title, start_at, end_at, all_day)
SELECT 'c1a0de00-1157-4000-8000-00000000c001', t, d::timestamp AT TIME ZONE tz, (d + 1)::timestamp AT TIME ZONE tz, true
FROM hl, unnest(ARRAY['Parents evening', 'Dentist Henrik', 'Swimming course', 'Grandma visits', 'Football match', 'Choir', 'Flea market', 'Haircut', 'Museum', 'Picnic']) WITH ORDINALITY x(t, n),
  LATERAL (SELECT today + (n / 3)::int AS d) s;
INSERT INTO events (calendar_id, title, start_at, end_at, all_day)
SELECT 'c1a0de00-1157-4000-8000-00000000c002', t, d::timestamp AT TIME ZONE tz, (d + 1)::timestamp AT TIME ZONE tz, true
FROM hl, unnest(ARRAY['General waste', 'Food waste', 'Cardboard', 'Recycling', 'General waste', 'Food waste', 'Cardboard', 'Recycling']) WITH ORDINALITY x(t, n),
  LATERAL (SELECT today + n::int AS d) s;
COMMIT;
