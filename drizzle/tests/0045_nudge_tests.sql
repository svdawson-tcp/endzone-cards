-- 0045 tests: run AFTER the migration text, in the SAME call, against production data, ending in an error so that
-- everything (migration + test changes) rolls back. Nothing is kept. (Probe on 12 Dec 2026: a multi-statement call that
-- ends in an error leaves no trace.) The final RAISE carries the results as JSON.
-- Colton = 440df399-17c0-46c7-b5ff-d9f3a2d87858 (website owner) · Scott = 771eca1d-2b3a-4878-b8d9-eda457ef918e (mentor)
-- Real rows used (12 Dec 2026): Drake Maye $120 case card f9ded65f…, Bo Nix $80 case card d3c3dc91…,
-- the sold Burrow headliner's website sale 61ccd02c…, a Cam Ward sale fcc0c6bc…, Facebook sale ff6a58b6…,
-- lot a9fdf44d… (11 Dec, no show), TABLE show Harrisburg City 6f3f8f69….

CREATE TEMP TABLE zz_t (n serial, name text, ok boolean, detail text);
GRANT ALL ON zz_t TO authenticated;
GRANT USAGE ON SEQUENCE zz_t_n_seq TO authenticated;

SELECT set_config('request.jwt.claims', '{"sub":"440df399-17c0-46c7-b5ff-d9f3a2d87858","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  j jsonb; k text[]; ok boolean; e text; v_exp boolean; v_hl uuid; v_at timestamptz;
BEGIN
  -- card_saved
  j := get_nudges('card_saved', 'f9ded65f-ae87-4359-929d-c085a0fd4b4f');
  SELECT array_agg(x->>'nudge' ORDER BY x->>'nudge') INTO k FROM jsonb_array_elements(j) x;
  INSERT INTO zz_t (name, ok, detail) VALUES ('T1 $120 case card asks Feature + Headliner (headliner sold)', k = ARRAY['feature','headliner'], j::text);

  j := get_nudges('card_saved', 'f9ded65f-ae87-4359-929d-c085a0fd4b4f');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T2 same card again asks nothing', jsonb_array_length(j) = 0, j::text);

  j := get_nudges('card_saved', 'd3c3dc91-6952-41e9-afd9-0aabc083a3d3');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T3 $80 card right after: no Feature (<$100), Headliner waits a day', jsonb_array_length(j) = 0, j::text);

  -- sale_saved: the headliner's sale → 3 picks
  j := get_nudges('sale_saved', '61ccd02c-61e6-45ea-997a-7459395f15bc');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T4 sale of the Headliner offers 3 replacement picks',
    EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'nudge' = 'replace_headliner' AND jsonb_array_length(x->'picks') = 3)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'nudge' = 'welcome'), j::text);

  -- fast seller → Most Wanted, with the cleaned name and Football positions
  j := get_nudges('sale_saved', 'fcc0c6bc-35f3-4c98-9561-d259478d24bf');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T5 Cam Ward sale (16 sold, cards named "Cam Ward RC Parallel Lot" etc.) asks Most Wanted with clean name + Football positions',
    EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'nudge' = 'wanted' AND x->>'player' = 'Cam Ward'
            AND x->'choices'->0->>'sport' = 'Football' AND jsonb_array_length(x->'choices'->0->'positions') > 0), j::text);

  BEGIN PERFORM nudge_act('wanted', 'cam ward', 'done', NULL, NULL, 'Football', 'quarterbacks'); EXCEPTION WHEN OTHERS THEN INSERT INTO zz_t (name, ok, detail) VALUES ('ERROR in nudge_act', false, SQLERRM); END;
  SELECT count(*) = 1 INTO ok FROM website_wanted WHERE user_id = auth.uid() AND player_name = 'Cam Ward' AND position = 'Quarterbacks';
  INSERT INTO zz_t (name, ok, detail) VALUES ('T6 Add to Most Wanted saves "Cam Ward" under the existing "Quarterbacks" spelling', ok, NULL);

  j := get_nudges('sale_saved', 'fcc0c6bc-35f3-4c98-9561-d259478d24bf');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T7 after adding, the same sale asks nothing more',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'nudge' = 'wanted'), j::text);

  -- Facebook buyer: welcome only if new (no earlier-day sale, no website order in that name)
  SELECT NOT EXISTS (SELECT 1 FROM transactions o, transactions t WHERE t.id = 'ff6a58b6-1185-4ee6-b41c-f2e33a3e573d'
           AND o.user_id = t.user_id AND NOT coalesce(o.deleted, false) AND o.transaction_type IN ('show_card_sale','bulk_sale')
           AND norm_name(o.buyer_name) = norm_name(t.buyer_name) AND o.transaction_date::date < t.transaction_date::date)
     AND NOT EXISTS (SELECT 1 FROM web_orders w, transactions t WHERE t.id = 'ff6a58b6-1185-4ee6-b41c-f2e33a3e573d'
           AND w.user_id = t.user_id AND w.paid_at IS NOT NULL AND norm_name(w.buyer_name) = norm_name(t.buyer_name))
    INTO v_exp;
  j := get_nudges('sale_saved', 'ff6a58b6-1185-4ee6-b41c-f2e33a3e573d');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T8 Facebook sale: welcome card asked exactly when the buyer is new (expected=' || v_exp || ')',
    EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'nudge' = 'welcome' AND x->>'body' LIKE 'CSWELCOME10%') = v_exp, j::text);

  -- lot_saved: drive, matching the To Do prompt
  SELECT EXISTS (SELECT 1 FROM trip_prompts(auth.uid(), (now() AT TIME ZONE 'America/New_York')::date, DATE '2026-12-11', DATE '2026-12-11') tp
                 WHERE tp.key = 'trip_lot:a9fdf44d-096f-4877-8c52-43ce872266ff') INTO v_exp;
  j := get_nudges('lot_saved', 'a9fdf44d-096f-4877-8c52-43ce872266ff');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T9 lot asks "Did you drive?" exactly when the To Do would (expected=' || v_exp || ')',
    EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'nudge' = 'drive' AND x->'trip'->>'prompt_key' LIKE 'trip_lot:%') = v_exp, j::text);
  IF v_exp THEN
    BEGIN PERFORM nudge_act('drive', 'a9fdf44d-096f-4877-8c52-43ce872266ff', 'skip'); EXCEPTION WHEN OTHERS THEN INSERT INTO zz_t (name, ok, detail) VALUES ('ERROR in drive skip', false, SQLERRM); END;
    INSERT INTO zz_t (name, ok, detail) VALUES ('T10 "No drive" also clears the To Do trip prompt',
      NOT EXISTS (SELECT 1 FROM trip_prompts(auth.uid(), (now() AT TIME ZONE 'America/New_York')::date) tp
                  WHERE tp.key = 'trip_lot:a9fdf44d-096f-4877-8c52-43ce872266ff'), NULL);
  END IF;

  -- show_saved
  j := get_nudges('show_saved', '6f3f8f69-0630-48a1-88c2-f845fcb915a6');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T11 TABLE show with no plan asks "Plan it now?"',
    j->0->>'nudge' = 'plan_show' AND j->0->>'show_id' = '6f3f8f69-0630-48a1-88c2-f845fcb915a6', j::text);

  -- acting
  BEGIN PERFORM nudge_act('feature', 'f9ded65f-ae87-4359-929d-c085a0fd4b4f', 'done'); EXCEPTION WHEN OTHERS THEN INSERT INTO zz_t (name, ok, detail) VALUES ('ERROR in nudge_act', false, SQLERRM); END;
  SELECT website_featured_at IS NOT NULL INTO ok FROM show_cards WHERE id = 'f9ded65f-ae87-4359-929d-c085a0fd4b4f';
  INSERT INTO zz_t (name, ok, detail) VALUES ('T12 "Feature it" puts the card in Featured', ok, NULL);

  BEGIN PERFORM nudge_act('headliner', 'f9ded65f-ae87-4359-929d-c085a0fd4b4f', 'done', NULL, '  Test line  '); EXCEPTION WHEN OTHERS THEN INSERT INTO zz_t (name, ok, detail) VALUES ('ERROR in nudge_act', false, SQLERRM); END;
  SELECT headliner_card_id, headliner_set_at INTO v_hl, v_at FROM website_settings WHERE owner_user_id = auth.uid();
  INSERT INTO zz_t (name, ok, detail) VALUES ('T13 "Make it the Headliner" sets card, note and date',
    v_hl = 'f9ded65f-ae87-4359-929d-c085a0fd4b4f' AND v_at > now() - interval '1 minute'
    AND (SELECT headliner_note FROM website_settings WHERE owner_user_id = auth.uid()) = 'Test line', NULL);

  BEGIN
    PERFORM nudge_act('replace_featured', 'never-shown', 'done', 'f9ded65f-ae87-4359-929d-c085a0fd4b4f');
    e := 'no error';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  INSERT INTO zz_t (name, ok, detail) VALUES ('T14 answering a question that was never shown is refused', e = 'NUDGE_NOT_FOUND', e);

  BEGIN
    PERFORM nudge_act('replace_headliner', '9216e608-9b46-4e89-b91b-72ce6d59bf2b', 'done',
      (SELECT id FROM show_cards WHERE user_id = auth.uid() AND in_bargain_bin AND status = 'available' LIMIT 1));
    e := 'no error';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  INSERT INTO zz_t (name, ok, detail) VALUES ('T15 a Bargain Bin card can''t become the Headliner', e = 'CARD_NOT_ON_SHOP', e);

  BEGIN
    INSERT INTO nudge_log (user_id, nudge, ref) VALUES (auth.uid(), 'welcome', 'x');
    e := 'no error';
  EXCEPTION WHEN OTHERS THEN e := SQLSTATE; END;
  INSERT INTO zz_t (name, ok, detail) VALUES ('T16 the app can''t write nudge_log directly', e = '42501', e);

  -- To Do upkeep
  j := get_todo(auth.uid());
  SELECT array_agg(DISTINCT split_part(x->>'key', ':', 2)) INTO k FROM jsonb_array_elements(j) x WHERE x->>'kind' = 'upkeep';
  INSERT INTO zz_t (name, ok, detail) VALUES ('T17 To Do has upkeep: orders to ship, Got Cards? replies, plan Harrisburg City',
    k @> ARRAY['ship','sellers','plan'] AND NOT k @> ARRAY['headliner'],
    (SELECT jsonb_agg(jsonb_build_object('key', x->>'key', 'tier', x->>'tier', 'title', x->>'title', 'link', x->>'link'))
     FROM jsonb_array_elements(j) x WHERE x->>'kind' = 'upkeep')::text);
END $$;

-- Mentor (Scott) gets no questions and can't answer Colton's
SELECT set_config('request.jwt.claims', '{"sub":"771eca1d-2b3a-4878-b8d9-eda457ef918e","role":"authenticated"}', true);
DO $$
DECLARE j jsonb; e text;
BEGIN
  j := get_nudges('card_saved', 'd3c3dc91-6952-41e9-afd9-0aabc083a3d3');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T18 mentor saving / viewing gets no questions', jsonb_array_length(j) = 0, j::text);
  BEGIN
    PERFORM nudge_act('feature', 'f9ded65f-ae87-4359-929d-c085a0fd4b4f', 'skip');
    e := 'no error';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  INSERT INTO zz_t (name, ok, detail) VALUES ('T19 mentor can''t answer Colton''s questions', e = 'NUDGE_NOT_FOUND', e);
  INSERT INTO zz_t (name, ok, detail) VALUES ('T20 mentor can read Colton''s nudge log (adoption)',
    (SELECT count(*) FROM nudge_log WHERE user_id = '440df399-17c0-46c7-b5ff-d9f3a2d87858') > 0, NULL);
END $$;

RESET ROLE;

-- Monday email (as the edge function: service role / definer)
DO $$
DECLARE j jsonb; d jsonb; v_set timestamptz;
BEGIN
  j := todo_email_pending('440df399-17c0-46c7-b5ff-d9f3a2d87858', '2026-12-14 07:40:00-05');
  SELECT x INTO d FROM jsonb_array_elements(j) x WHERE x->>'kind' = 'digest';
  INSERT INTO zz_t (name, ok, detail) VALUES ('T21 Monday 7:40 am: Game Plan with score, tip, fast sellers',
    d IS NOT NULL AND (d->>'send')::boolean AND d->'score'->>'start' = '2026-12-07' AND d->'score'->>'end' = '2026-12-13'
    AND d->>'tip' IS NOT NULL AND jsonb_typeof(d->'fast_sellers') = 'array', d::text);

  j := todo_email_pending('440df399-17c0-46c7-b5ff-d9f3a2d87858', '2026-12-14 06:40:00-05');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T22 Monday 6:40 am: not yet',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'kind' = 'digest'), NULL);
  j := todo_email_pending('440df399-17c0-46c7-b5ff-d9f3a2d87858', '2026-12-13 19:00:00-05');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T23 Sunday evening: no digest any more',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j) x WHERE x->>'kind' = 'digest'), NULL);

  PERFORM todo_email_mark('440df399-17c0-46c7-b5ff-d9f3a2d87858', 'digest', '2026-12-14', 'sent', 3, 'featured');
  INSERT INTO zz_t (name, ok, detail) VALUES ('T24 a sent tip isn''t repeated for 3 weeks',
    weekly_tip('440df399-17c0-46c7-b5ff-d9f3a2d87858', DATE '2026-12-21') IS DISTINCT FROM 'featured',
    weekly_tip('440df399-17c0-46c7-b5ff-d9f3a2d87858', DATE '2026-12-21'));

  SELECT headliner_set_at INTO v_set FROM website_settings WHERE owner_user_id = '440df399-17c0-46c7-b5ff-d9f3a2d87858';
  UPDATE website_settings SET headliner_note = 'changed', headliner_set_at = '2020-01-01' WHERE owner_user_id = '440df399-17c0-46c7-b5ff-d9f3a2d87858';
  INSERT INTO zz_t (name, ok, detail) VALUES ('T25 editing the note (or the date) doesn''t move the headliner date',
    (SELECT headliner_set_at FROM website_settings WHERE owner_user_id = '440df399-17c0-46c7-b5ff-d9f3a2d87858') = v_set, NULL);

  INSERT INTO zz_t (name, ok, detail) VALUES ('T26 grants: anon can''t call get_nudges/nudge_act; app can''t call email helpers',
    NOT has_function_privilege('anon', 'public.get_nudges(text,uuid)', 'execute')
    AND NOT has_function_privilege('anon', 'public.nudge_act(text,text,text,uuid,text,text,text)', 'execute')
    AND NOT has_function_privilege('authenticated', 'public.weekly_tip(uuid,date)', 'execute')
    AND NOT has_function_privilege('authenticated', 'public.todo_email_mark(uuid,text,text,text,integer,text)', 'execute'), NULL);
END $$;

DO $$ BEGIN
  RAISE EXCEPTION 'ZZ_RESULTS %', (SELECT jsonb_agg(jsonb_build_object('t', name, 'ok', ok, 'd', left(detail, 900)) ORDER BY n) FROM zz_t);
END $$;
