DO $t$
DECLARE o uuid := '440df399-17c0-46c7-b5ff-d9f3a2d87858'; deal jsonb; r jsonb; run uuid; res text := ''; i int; hi int;
        dev text := 'test-device-hash-1'; ph text; st jsonb;
BEGIN
  -- a deal of 10 pairs from real cards (pair i = cards 2i, 2i+1)
  SELECT jsonb_build_object('pairs', jsonb_agg(jsonb_build_object(
           'a', jsonb_build_object('id', a.id, 'n', a.player_name, 'price', a.price, 'img', a.photo_front_url, 'bin', a.in_bin),
           'b', jsonb_build_object('id', b.id, 'n', b.player_name, 'price', b.price, 'img', b.photo_front_url, 'bin', b.in_bin),
           'hi', CASE WHEN a.price > b.price THEN 0 ELSE 1 END) ORDER BY a.rn))
    INTO deal
    FROM (SELECT row_number() OVER () rn, * FROM get_shop_cards()) a
    JOIN (SELECT row_number() OVER () rn, * FROM get_shop_cards()) b ON b.rn = a.rn + 1
   WHERE a.rn % 2 = 1 AND a.rn < 20;

  -- T1 run 1: 5 right → choice, banked 5; risk; miss → banked 0, nothing to claim
  r := web_game_start(o, 'higher_lower', dev, 'net1', deal); run := (r->>'run')::uuid;
  res := res || ' T1start=' || (r->>'ok') || '/left' || (r->>'left');
  ph := web_game_hl_photo(run, 0, 0); res := res || ' photoBeforeDeal=' || coalesce(ph, 'null');
  FOR i IN 0..4 LOOP
    PERFORM web_game_hl_deal(run);
    IF i = 0 THEN res := res || ' photoDealt=' || (web_game_hl_photo(run, 0, 1) IS NOT NULL) || ' photoNext=' || coalesce(web_game_hl_photo(run, 1, 0), 'null'); END IF;
    hi := (deal->'pairs'->i->>'hi')::int;
    r := web_game_hl_pick(run, i, hi);
  END LOOP;
  res := res || ' after5=' || (r->>'status') || '/' || (r->>'banked') || ' cardsHaveNoImg=' || (r->'cards'->0->'img' IS NULL);
  r := web_game_claim(run, 'x', false); res := res || ' badEmail=' || (r->>'reason');
  r := web_game_choice(run, true);
  r := web_game_claim(run, 'a@test.com', false); res := res || ' claimWhileRisking=' || (r->>'reason');
  PERFORM web_game_hl_deal(run); hi := (deal->'pairs'->5->>'hi')::int;
  r := web_game_hl_pick(run, 5, 1 - hi); res := res || ' missRisking=' || (r->>'status') || '/' || (r->>'banked');
  r := web_game_claim(run, 'a@test.com', false); res := res || ' claimAfterLoss=' || (r->>'reason');
  BEGIN PERFORM web_game_hl_pick(run, 6, 0); res := res || ' pickAfterOver=ALLOWED'; EXCEPTION WHEN others THEN res := res || ' pickAfterOver=' || SQLERRM; END;

  -- T2 run 2: 5 right, claim directly (cash out) → code; again same email → same; other email → refused
  r := web_game_start(o, 'higher_lower', dev, 'net1', deal); run := (r->>'run')::uuid; res := res || ' T2left' || (r->>'left');
  FOR i IN 0..4 LOOP PERFORM web_game_hl_deal(run); r := web_game_hl_pick(run, i, (deal->'pairs'->i->>'hi')::int); END LOOP;
  r := web_game_claim(run, ' A@Test.com ', true); res := res || ' claim=' || (r->>'issued') || '/' || (r->>'code') || '/' || (r->>'percent');
  r := web_game_claim(run, 'a@test.com', false); res := res || ' again=' || coalesce(r->>'again', 'no');
  r := web_game_claim(run, 'b@test.com', false); res := res || ' otherEmail=' || (r->>'reason');
  res := res || ' list=' || (SELECT count(*) FROM web_mailing_list WHERE email = 'a@test.com');
  res := res || ' playPrize=' || (SELECT p.prize_code IS NOT NULL FROM web_game_plays p JOIN web_game_runs g ON g.play_id = p.id WHERE g.id = run);

  -- T3 run 3: late pick (13 s) loses; then a 4th run is refused
  r := web_game_start(o, 'higher_lower', dev, 'net1', deal); run := (r->>'run')::uuid; res := res || ' T3left' || (r->>'left');
  PERFORM web_game_hl_deal(run); UPDATE web_game_runs SET dealt_at = now() - interval '13 seconds' WHERE id = run;
  r := web_game_hl_pick(run, 0, (deal->'pairs'->0->>'hi')::int); res := res || ' late=' || (r->>'correct') || '/' || (r->>'late');
  r := web_game_start(o, 'higher_lower', dev, 'net1', deal); res := res || ' run4=' || (r->>'reason');
  st := web_game_status(o, dev); res := res || ' statusLeft=' || (st->'higher_lower'->>'left') || '/' || (st->'breakaway'->>'left');

  -- T4 weekly limit: another device wins 5 with the same email
  r := web_game_start(o, 'higher_lower', 'test-device-hash-2', 'net2', deal); run := (r->>'run')::uuid;
  FOR i IN 0..4 LOOP PERFORM web_game_hl_deal(run); r := web_game_hl_pick(run, i, (deal->'pairs'->i->>'hi')::int); END LOOP;
  r := web_game_claim(run, 'a@test.com', false); res := res || ' weekly=' || coalesce(r->>'reason', r->>'issued');
  -- full 10 in a row on that device
  r := web_game_start(o, 'higher_lower', 'test-device-hash-2', 'net2', deal); run := (r->>'run')::uuid;
  FOR i IN 0..4 LOOP PERFORM web_game_hl_deal(run); r := web_game_hl_pick(run, i, (deal->'pairs'->i->>'hi')::int); END LOOP;
  PERFORM web_game_choice(run, true);
  FOR i IN 5..9 LOOP PERFORM web_game_hl_deal(run); r := web_game_hl_pick(run, i, (deal->'pairs'->i->>'hi')::int); END LOOP;
  res := res || ' ten=' || (r->>'status') || '/' || (r->>'banked') || '/' || (r->>'streak');
  r := web_game_claim(run, 'c@test.com', false); res := res || ' claim10=' || (r->>'code');

  -- T5 network limit: 15 runs from one network across devices
  FOR i IN 1..15 LOOP PERFORM web_game_start(o, 'higher_lower', 'netdev' || i, 'net3', deal); END LOOP;
  r := web_game_start(o, 'higher_lower', 'netdev99', 'net3', deal); res := res || ' net16=' || (r->>'reason');

  -- T6 breakaway
  r := web_game_start(o, 'breakaway', dev, 'net1', '{"seed":1,"runner":"x"}'); run := (r->>'run')::uuid;
  r := web_game_br_finish(run, 'td'); res := res || ' fastTD=' || (r->>'reason') || '/' || (r->>'banked');
  r := web_game_start(o, 'breakaway', dev, 'net1', '{"seed":2,"runner":"x"}'); run := (r->>'run')::uuid;
  UPDATE web_game_runs SET dealt_at = now() - interval '14 seconds' WHERE id = run;
  r := web_game_br_finish(run, 'td'); res := res || ' rookieTD=' || (r->>'status') || '/' || (r->>'banked');
  r := web_game_choice(run, true);
  r := web_game_br_finish(run, 'td'); res := res || ' proFast=' || (r->>'reason') || '/' || (r->>'banked');
  r := web_game_claim(run, 'd@test.com', false); res := res || ' claimLost=' || (r->>'reason');
  r := web_game_start(o, 'breakaway', dev, 'net1', '{"seed":3,"runner":"x"}'); run := (r->>'run')::uuid;
  UPDATE web_game_runs SET dealt_at = now() - interval '14 seconds' WHERE id = run;
  PERFORM web_game_br_finish(run, 'td'); PERFORM web_game_choice(run, true);
  UPDATE web_game_runs SET dealt_at = now() - interval '15 seconds' WHERE id = run;
  r := web_game_br_finish(run, 'td'); res := res || ' proTD=' || (r->>'status') || '/' || (r->>'banked');
  r := web_game_claim(run, 'd@test.com', false); res := res || ' brClaim=' || (r->>'code');
  r := web_game_start(o, 'breakaway', dev, 'net1', '{"seed":4,"runner":"x"}'); res := res || ' br4=' || (r->>'reason');
  -- tackled while not risking
  r := web_game_start(o, 'breakaway', 'test-device-hash-2', 'net2', '{"seed":5,"runner":"x"}'); run := (r->>'run')::uuid;
  r := web_game_br_finish(run, 'tackled'); res := res || ' tackled=' || (r->>'status') || '/' || (r->>'banked');
  -- expired claim window
  r := web_game_start(o, 'breakaway', 'test-device-hash-2', 'net2', '{"seed":6,"runner":"x"}'); run := (r->>'run')::uuid;
  UPDATE web_game_runs SET dealt_at = now() - interval '14 seconds' WHERE id = run; PERFORM web_game_br_finish(run, 'td');
  UPDATE web_game_runs SET banked_at = now() - interval '2 hours' WHERE id = run;
  r := web_game_claim(run, 'e@test.com', false); res := res || ' stale=' || (r->>'reason');

  -- T7 switch off
  UPDATE website_settings SET game_breakaway_on = false WHERE owner_user_id = o;
  r := web_game_start(o, 'breakaway', 'fresh-device', 'net9', '{"seed":7}'); res := res || ' off=' || (r->>'reason');

  -- T8 prize code works at checkout check
  r := web_check_discount((SELECT code FROM web_game_prizes WHERE email = 'c@test.com'), 'c@test.com');
  res := res || ' checkout=' || (r->>'valid') || '/' || (r->>'kind') || '/' || (r->>'percent');

  -- T9 stats as the owner
  PERFORM set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  st := get_game_day_stats(7);
  res := res || ' stats: days=' || jsonb_array_length(st->'days') || ' week=' || (st->'this_week')::text
         || ' wins=' || (st->'wins')::text || ' prizes=' || (st->'prizes')::text || ' list=' || (st->>'mailing_list')
         || ' recent=' || jsonb_array_length(st->'recent_prizes');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  BEGIN PERFORM get_game_day_stats(7); res := res || ' strangerStats=ALLOWED'; EXCEPTION WHEN others THEN res := res || ' strangerStats=' || SQLERRM; END;

  -- T10 privileges
  res := res || ' anon: start=' || has_function_privilege('anon', 'web_game_start(uuid,text,text,text,jsonb)', 'execute')
         || ' claim=' || has_function_privilege('anon', 'web_game_claim(uuid,text,boolean)', 'execute')
         || ' photo=' || has_function_privilege('anon', 'web_game_hl_photo(uuid,int,int)', 'execute')
         || ' auth.claim=' || has_function_privilege('authenticated', 'web_game_claim(uuid,text,boolean)', 'execute')
         || ' auth.stats=' || has_function_privilege('authenticated', 'get_game_day_stats(int)', 'execute')
         || ' anon.stats=' || has_function_privilege('anon', 'get_game_day_stats(int)', 'execute');
  RAISE EXCEPTION 'DRYRUN_RESULT %', res;
END $t$;
