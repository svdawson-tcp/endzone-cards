-- 0042 Show Planner tests. Run after 0042_replica_setup.sql and 0042_show_planner.sql on a scratch database:
--   psql -v ON_ERROR_STOP=1 -f drizzle/tests/0042_show_planner_tests.sql
-- Setup is committed; every test runs in its own transaction and rolls back. A failed assertion stops the run.
\set colton '440df399-17c0-46c7-b5ff-d9f3a2d87858'
\set scott  '771eca1d-2b3a-4878-b8d9-eda457ef918e'
\set other  'ee555162-724c-4327-ba21-180a5634ecb7'

CREATE OR REPLACE FUNCTION pg_temp.act_as(p uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.act_as(uuid) TO PUBLIC;
CREATE OR REPLACE FUNCTION pg_temp.act_as_service() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  EXECUTE 'SET LOCAL ROLE service_role';
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.act_as_service() TO PUBLIC;

\echo SETUP
BEGIN;
INSERT INTO auth.users VALUES (:'colton'), (:'scott'), (:'other');
INSERT INTO mentor_access (mentor_user_id, mentee_user_id, access_level) VALUES (:'scott', :'colton', 'read_only');
INSERT INTO website_shows (id, user_id, name, location, start_date, end_date, kind) VALUES
  ('50000000-0000-0000-0000-000000000001', :'colton', 'Hershey Winter Card Show', 'Hershey, PA', DATE '2027-01-17', NULL, 'table'),
  ('50000000-0000-0000-0000-000000000002', :'colton', 'York Buying Day', 'York, PA', DATE '2027-01-24', NULL, 'buying'),
  ('50000000-0000-0000-0000-000000000003', :'colton', 'Two-day show', 'Lancaster, PA', DATE '2027-02-06', DATE '2027-02-07', 'table'),
  ('50000000-0000-0000-0000-000000000004', :'other', 'Someone else''s show', 'Elsewhere', DATE '2027-01-17', NULL, 'table');
INSERT INTO show_cards (id, user_id, player_name, sport) VALUES
  ('60000000-0000-0000-0000-000000000001', :'colton', 'Jalen Hurts', 'football'),
  ('60000000-0000-0000-0000-000000000002', :'colton', 'jalen hurts ', 'football'),
  ('60000000-0000-0000-0000-000000000003', :'colton', 'Cooper Flagg', 'basketball'),
  ('60000000-0000-0000-0000-000000000004', :'other', 'Someone Else', 'football');
INSERT INTO transactions (user_id, transaction_type, show_card_id, revenue, transaction_date, deleted) VALUES
  (:'colton', 'show_card_sale', '60000000-0000-0000-0000-000000000001', 20, now() - interval '5 days', false),
  (:'colton', 'show_card_sale', '60000000-0000-0000-0000-000000000002', 25, now() - interval '9 days', false),
  (:'colton', 'show_card_sale', '60000000-0000-0000-0000-000000000003', 30, now() - interval '3 days', true),
  (:'colton', 'show_card_sale', '60000000-0000-0000-0000-000000000003', 30, now() - interval '200 days', false),
  (:'other', 'show_card_sale', '60000000-0000-0000-0000-000000000004', 10, now() - interval '1 day', false);
INSERT INTO web_collectors (id, owner_user_id, email, verified_at) VALUES
  ('70000000-0000-0000-0000-000000000001', :'colton', 'a@example.com', now()),
  ('70000000-0000-0000-0000-000000000002', :'colton', 'b@example.com', now()),
  ('70000000-0000-0000-0000-000000000003', :'colton', 'c@example.com', NULL);
INSERT INTO web_pc_criteria VALUES
  ('70000000-0000-0000-0000-000000000001', 'player', 'Cooper Flagg', 'cooper flagg'),
  ('70000000-0000-0000-0000-000000000002', 'player', 'Cooper Flagg', 'cooper flagg'),
  ('70000000-0000-0000-0000-000000000003', 'player', 'Not Verified', 'not verified');
INSERT INTO website_wanted (user_id, sport, player_name, top_rank, stamp) VALUES
  (:'colton', 'Football', 'Jayden Daniels', 1, 'ROOKIES · AUTOS'), (:'colton', 'Football', 'Not Top', NULL, NULL);
COMMIT;

\echo T1 default checklist, owner and mentor can read it, a stranger cannot
BEGIN;
DO $$ BEGIN ASSERT jsonb_array_length(show_checklist_default()) = 21, 'default has 21 items'; END $$;
SELECT pg_temp.act_as(:'colton');
DO $$ DECLARE v jsonb := get_show_checklist('440df399-17c0-46c7-b5ff-d9f3a2d87858');
BEGIN ASSERT (v->>'is_default')::boolean AND jsonb_array_length(v->'items') = 21, 'owner sees default'; END $$;
SELECT pg_temp.act_as(:'scott');
DO $$ BEGIN PERFORM get_show_checklist('440df399-17c0-46c7-b5ff-d9f3a2d87858'); END $$;
SELECT pg_temp.act_as(:'other');
DO $$ BEGIN
  BEGIN PERFORM get_show_checklist('440df399-17c0-46c7-b5ff-d9f3a2d87858'); ASSERT false, 'stranger read the checklist';
  EXCEPTION WHEN raise_exception THEN NULL; END;
END $$;
ROLLBACK;

\echo T2 owner saves a checklist; bad items and the mentor are refused
BEGIN;
SELECT pg_temp.act_as(:'colton');
INSERT INTO show_checklists (user_id, items) VALUES (:'colton', '[{"group":"Always bring","text":"Pens"}]');
DO $$ DECLARE v jsonb := get_show_checklist('440df399-17c0-46c7-b5ff-d9f3a2d87858');
BEGIN ASSERT NOT (v->>'is_default')::boolean AND jsonb_array_length(v->'items') = 1, 'saved list is used'; END $$;
DO $$ BEGIN
  BEGIN UPDATE show_checklists SET items = '[{"group":"","text":"x"}]'; ASSERT false, 'empty group accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN UPDATE show_checklists SET items = '["just text"]'; ASSERT false, 'non-object accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SELECT pg_temp.act_as(:'scott');
DO $$ DECLARE n int; BEGIN
  UPDATE show_checklists SET items = '[]' WHERE user_id = '440df399-17c0-46c7-b5ff-d9f3a2d87858';
  GET DIAGNOSTICS n = ROW_COUNT; ASSERT n = 0, 'mentor edited the checklist';
END $$;
ROLLBACK;

\echo T3 answers: owner only, table shows only
BEGIN;
SELECT pg_temp.act_as(:'colton');
DO $$ DECLARE v uuid; BEGIN
  v := set_show_plan_answers('50000000-0000-0000-0000-000000000001', '{"table_number":"12"}');
  ASSERT v IS NOT NULL, 'plan row made';
  ASSERT set_show_plan_answers('50000000-0000-0000-0000-000000000001', '{"table_number":"14"}') = v, 'same row on resave';
  ASSERT (SELECT answers->>'table_number' FROM show_plans WHERE id = v) = '14', 'answers updated';
  BEGIN PERFORM set_show_plan_answers('50000000-0000-0000-0000-000000000002', '{}'); ASSERT false, 'buying show accepted';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM set_show_plan_answers('50000000-0000-0000-0000-000000000004', '{}'); ASSERT false, 'someone else''s show accepted';
  EXCEPTION WHEN raise_exception THEN NULL; END;
END $$;
SELECT pg_temp.act_as(:'scott');
DO $$ BEGIN
  BEGIN PERFORM set_show_plan_answers('50000000-0000-0000-0000-000000000001', '{}'); ASSERT false, 'mentor saved answers';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  ASSERT (SELECT count(*) FROM show_plans) = 1, 'mentor can read the plan';
END $$;
ROLLBACK;

\echo T4 service role saves a draft; the owner can edit wording but not research, sources or status
BEGIN;
SELECT pg_temp.act_as_service();
DO $$ DECLARE v uuid; BEGIN
  v := save_show_plan_draft('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001',
         '{"found":"x"}', '{"summary":"s","timeline":[]}', '[{"url":"https://example.com"}]');
  ASSERT (SELECT status FROM show_plans WHERE id = v) = 'draft', 'draft saved';
  BEGIN PERFORM save_show_plan_draft('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000004', '{}', '{}', '[]');
    ASSERT false, 'draft saved on someone else''s show';
  EXCEPTION WHEN raise_exception THEN NULL; END;
END $$;
SELECT pg_temp.act_as(:'colton');
UPDATE show_plans SET plan = '{"summary":"edited","timeline":[]}';
DO $$ BEGIN
  ASSERT (SELECT plan->>'summary' FROM show_plans) = 'edited', 'owner edited wording';
  BEGIN UPDATE show_plans SET research = '{}'; ASSERT false, 'owner changed research';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN UPDATE show_plans SET status = 'approved'; ASSERT false, 'owner approved without the function';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN INSERT INTO show_plans (user_id, website_show_id) VALUES ('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000003');
    ASSERT false, 'owner inserted a plan directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

\echo T5 approve puts the timeline in To Do with the right dates; re-approve replaces open tasks and keeps done ones
BEGIN;
SELECT pg_temp.act_as_service();
SELECT save_show_plan_draft(:'colton', '50000000-0000-0000-0000-000000000001', '{}', '{"timeline":[]}', '[]');
SELECT save_show_plan_draft(:'colton', '50000000-0000-0000-0000-000000000003', '{}', '{"timeline":[]}', '[]');
SELECT pg_temp.act_as(:'colton');
DO $$ DECLARE p uuid; p2 uuid; n int; today date := (now() AT TIME ZONE 'America/New_York')::date; BEGIN
  SELECT id INTO p FROM show_plans WHERE website_show_id = '50000000-0000-0000-0000-000000000001';
  n := approve_show_plan(p, '{"timeline":[
        {"days_before":14,"title":"Post the show","notes":"Announce it","facebook":"Lets go!","instagram":""},
        {"days_before":1,"title":"Pack the car"},
        {"days_before":-1,"title":"Thank-you post"},
        {"days_before":400,"title":"Long ago"},
        {"days_before":3,"title":"   "}]}');
  ASSERT n = 4, format('4 tasks, got %s', n);
  ASSERT (SELECT status FROM show_plans WHERE id = p) = 'approved', 'approved';
  ASSERT (SELECT due_date FROM tasks WHERE title = 'Post the show') = DATE '2027-01-03', '14 days before';
  ASSERT (SELECT due_date FROM tasks WHERE title = 'Pack the car') = DATE '2027-01-16', 'night before';
  ASSERT (SELECT due_date FROM tasks WHERE title = 'Thank-you post') = DATE '2027-01-18', 'day after';
  ASSERT (SELECT due_date FROM tasks WHERE title = 'Long ago') = today, 'past dates move to today';
  ASSERT (SELECT notes FROM tasks WHERE title = 'Post the show') = 'Announce it Post drafts are in Show Planner.', 'notes kept + post pointer';
  ASSERT (SELECT notes FROM tasks WHERE title = 'Pack the car') IS NULL, 'no notes, no post';

  UPDATE tasks SET done_at = now() WHERE title = 'Post the show';
  n := approve_show_plan(p, '{"timeline":[{"days_before":14,"title":"Post the show"},{"days_before":7,"title":"Second post"}]}');
  ASSERT (SELECT count(*) FROM tasks WHERE show_plan_id = p) = 3, 'done task kept, open ones replaced';
  ASSERT (SELECT count(*) FROM tasks WHERE title = 'Pack the car') = 0, 'old open task gone';

  -- a two-day show: the day after counts from the end date
  SELECT id INTO p2 FROM show_plans WHERE website_show_id = '50000000-0000-0000-0000-000000000003';
  PERFORM approve_show_plan(p2, '{"timeline":[{"days_before":-1,"title":"Debrief"}]}');
  ASSERT (SELECT due_date FROM tasks WHERE title = 'Debrief') = DATE '2027-02-08', 'day after the end date';

  BEGIN PERFORM approve_show_plan(p, '{"no":"timeline"}'); ASSERT false, 'plan without timeline approved';
  EXCEPTION WHEN raise_exception THEN NULL; END;
END $$;
SELECT pg_temp.act_as(:'scott');
DO $$ BEGIN
  BEGIN PERFORM approve_show_plan((SELECT id FROM show_plans LIMIT 1), '{"timeline":[]}'); ASSERT false, 'mentor approved';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  ASSERT (SELECT count(*) FROM tasks) = 4, 'mentor sees the tasks';
END $$;
ROLLBACK;

\echo T6 regenerating sends an approved plan back to draft and keeps its tasks until the next approval
BEGIN;
SELECT pg_temp.act_as_service();
SELECT save_show_plan_draft(:'colton', '50000000-0000-0000-0000-000000000001', '{}', '{"timeline":[]}', '[]');
SELECT pg_temp.act_as(:'colton');
SELECT approve_show_plan((SELECT id FROM show_plans), '{"timeline":[{"days_before":2,"title":"Charge lights"}]}');
SELECT pg_temp.act_as_service();
SELECT save_show_plan_draft(:'colton', '50000000-0000-0000-0000-000000000001', '{}', '{"timeline":[]}', '[]');
DO $$ BEGIN
  ASSERT (SELECT status FROM show_plans) = 'draft' AND (SELECT approved_at FROM show_plans) IS NULL, 'back to draft';
  ASSERT (SELECT count(*) FROM tasks) = 1, 'tasks kept';
END $$;
ROLLBACK;

\echo T7 run caps: per show per day, and per month
BEGIN;
SELECT pg_temp.act_as_service();
DO $$ DECLARE r jsonb; BEGIN
  FOR i IN 1..3 LOOP
    r := claim_show_plan_run('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001', 5, 3);
    ASSERT r ? 'run_id', format('run %s allowed', i);
  END LOOP;
  r := claim_show_plan_run('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001', 5, 3);
  ASSERT r->>'limited' = 'show_day', 'fourth run on one show today is refused';
  r := claim_show_plan_run('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000003', 5, 3);
  r := claim_show_plan_run('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000003', 5, 3);
  ASSERT r ? 'run_id', 'fifth run of the month allowed';
  r := claim_show_plan_run('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000003', 5, 3);
  ASSERT r->>'limited' = 'month', 'sixth run of the month refused';
  PERFORM finish_show_plan_run((SELECT id FROM show_plan_runs LIMIT 1), true, 'm', 10, 20, 3, NULL);
  ASSERT (SELECT count(*) FROM show_plan_runs WHERE ok) = 1, 'run finished';
END $$;
ROLLBACK;

\echo T8 context: sellers, collectors and Most Wanted, with no emails; only for the owner of the show
BEGIN;
SELECT pg_temp.act_as_service();
DO $$ DECLARE c jsonb := show_plan_context('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001'); BEGIN
  ASSERT c->'show'->>'name' = 'Hershey Winter Card Show', 'show';
  ASSERT jsonb_array_length(c->'top_sellers') = 1, format('one seller (deleted, old and other users excluded): %s', c->'top_sellers');
  ASSERT (c->'top_sellers'->0->>'sales')::int = 2, 'two sales of the same player, name case ignored';
  ASSERT jsonb_array_length(c->'vault_chased') = 1 AND (c->'vault_chased'->0->>'collectors')::int = 2, 'verified collectors only';
  ASSERT jsonb_array_length(c->'most_wanted_top') = 1, 'top targets only';
  ASSERT position('@' IN c::text) = 0, 'no emails';
  ASSERT jsonb_array_length(c->'checklist') = 21, 'default checklist';
  ASSERT show_plan_context('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000004') IS NULL, 'not his show';
END $$;
ROLLBACK;

\echo T9 the app cannot call the service-role functions or write runs
BEGIN;
SELECT pg_temp.act_as(:'colton');
DO $$ BEGIN
  BEGIN PERFORM show_plan_context('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001'); ASSERT false, 'context callable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM claim_show_plan_run('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001', 99, 99); ASSERT false, 'claim callable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM save_show_plan_draft('440df399-17c0-46c7-b5ff-d9f3a2d87858', '50000000-0000-0000-0000-000000000001', '{}', '{}', '[]'); ASSERT false, 'save callable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO show_plan_runs (user_id) VALUES ('440df399-17c0-46c7-b5ff-d9f3a2d87858'); ASSERT false, 'run inserted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

\echo ALL 0042 TESTS PASSED
