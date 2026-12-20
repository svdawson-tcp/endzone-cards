-- =====================================================================
-- EndZone 0047 — Game Day step 2 (Dec 20 2026): Higher or Lower and Breakaway Run go live at cssportscards.com/games
-- Plan: claude.ai/artifact/Kk6z4v3BUy4iNZPrBWrjjn (Scott approved Dec 20).
--
-- The page only shows things. The server (edge function game-day + these functions) deals, keeps the clock,
-- decides who won and emails the prize code:
--   * Higher or Lower: 10 pairs dealt at the start of a run and kept here (never sent to the page). The page gets
--     each pair's photos through the game-day function only once that pair is on the clock; names and prices come
--     back after the pick. 8 seconds a pick on the page; the server allows 12 (photo loading, slow phones).
--   * Breakaway Run: the server hands out the defense's random seed and records when each stage kicked off.
--     A touchdown sooner than the field allows (13 s from kickoff) is refused.
--   * 5 in a row / Rookie TD banks 5%; the player then cashes out or risks it for 10% (10 in a row / All-Pro TD).
--     A miss while risking loses the 5%.
--   * 3 runs a day per game per device, and 15 per network (hashed IP, salted by day), Eastern days.
--   * A banked prize is claimed with an email within an hour; web_issue_game_prize (0046) keeps the
--     one-prize-per-email-per-week rule. The code goes out by email only.
-- Colton turns each game on or off in EndZone (Website → Game Day) and sees plays per day and week there.
-- =====================================================================

ALTER TABLE public.website_settings
  ADD COLUMN game_higher_lower_on boolean NOT NULL DEFAULT true,
  ADD COLUMN game_breakaway_on    boolean NOT NULL DEFAULT true,
  ADD COLUMN game_pickem_on       boolean NOT NULL DEFAULT false;   -- step 3

-- "Send me new drops and articles" (unticked by default on the claim form). First list the site has.
CREATE TABLE public.web_mailing_list (
  email           text PRIMARY KEY CHECK (email = lower(btrim(email)) AND length(email) <= 200),
  user_id         uuid NOT NULL,
  source          text NOT NULL,                     -- e.g. 'game_day'
  opted_in_at     timestamptz NOT NULL DEFAULT now(),
  unsubscribed_at timestamptz
);
ALTER TABLE public.web_mailing_list ENABLE ROW LEVEL SECURITY;
CREATE POLICY web_mailing_list_owner_read ON public.web_mailing_list
  FOR SELECT TO authenticated USING (user_id = auth.uid() OR has_mentor_access(user_id));

CREATE TABLE public.web_game_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  game        text NOT NULL CHECK (game IN ('higher_lower', 'breakaway')),
  device      text NOT NULL,                         -- sha256 of the browser's random id
  net         text,                                  -- sha256 of IP + Eastern date
  play_id     bigint REFERENCES public.web_game_plays(id),
  status      text NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'choice', 'over')),
  stage       int NOT NULL DEFAULT 0,                -- HL: index of the pair being played (0–9); Breakaway: 1 Rookie, 2 All-Pro
  streak      int NOT NULL DEFAULT 0,
  deal        jsonb NOT NULL,                        -- HL: {pairs:[{a,b,hi}]} with card snapshots; Breakaway: {seed, runner}
  dealt_at    timestamptz,                           -- HL: current pair put on the clock; Breakaway: current stage kicked off
  banked      int NOT NULL DEFAULT 0 CHECK (banked IN (0, 5, 10)),
  banked_at   timestamptz,
  risking     boolean NOT NULL DEFAULT false,
  prize_code  text REFERENCES public.web_game_prizes(code),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX web_game_runs_device ON public.web_game_runs (device, started_at DESC);
CREATE INDEX web_game_runs_net ON public.web_game_runs (net, started_at DESC);
ALTER TABLE public.web_game_runs ENABLE ROW LEVEL SECURITY;      -- service role only

-- ---------------------------------------------------------------------
-- Start a run (game-day function only). The function deals; this checks the switch and the daily limits.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_game_start(p_user_id uuid, p_game text, p_device text, p_net text, p_deal jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s website_settings; v_day timestamptz := date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York';
        v_dev int; v_net int; v_play bigint; v_run uuid;
BEGIN
  IF p_game NOT IN ('higher_lower', 'breakaway') OR coalesce(p_device, '') = '' THEN RAISE EXCEPTION 'BAD_REQUEST'; END IF;
  SELECT * INTO s FROM website_settings WHERE owner_user_id = p_user_id;
  IF NOT FOUND OR NOT (CASE p_game WHEN 'higher_lower' THEN s.game_higher_lower_on ELSE s.game_breakaway_on END) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off', 'message', 'This game is taking a break. Check back soon.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('game_run:' || p_device));
  SELECT count(*) INTO v_dev FROM web_game_runs WHERE device = p_device AND game = p_game AND started_at >= v_day;
  IF v_dev >= 3 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'limit', 'left', 0,
      'message', 'That''s your 3 runs for today. Come back tomorrow for 3 more.');
  END IF;
  IF p_net IS NOT NULL THEN
    SELECT count(*) INTO v_net FROM web_game_runs WHERE net = p_net AND game = p_game AND started_at >= v_day;
    IF v_net >= 15 THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'limit', 'left', 0,
        'message', 'This game has been played a lot from your network today. Come back tomorrow.');
    END IF;
  END IF;
  INSERT INTO web_game_plays (user_id, game, device, outcome) VALUES (p_user_id, p_game, p_device, 'started')
  RETURNING id INTO v_play;
  INSERT INTO web_game_runs (user_id, game, device, net, play_id, stage, deal, dealt_at)
  VALUES (p_user_id, p_game, p_device, p_net, v_play, CASE WHEN p_game = 'breakaway' THEN 1 ELSE 0 END, p_deal,
          CASE WHEN p_game = 'breakaway' THEN now() END)
  RETURNING id INTO v_run;
  RETURN jsonb_build_object('ok', true, 'run', v_run, 'left', 2 - v_dev);
END; $$;

-- Runs left today for a device (the page shows "2 runs left today").
CREATE OR REPLACE FUNCTION public.web_game_status(p_user_id uuid, p_device text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'higher_lower', jsonb_build_object('on', s.game_higher_lower_on, 'left', greatest(0, 3 - (
       SELECT count(*) FROM web_game_runs r WHERE r.device = p_device AND r.game = 'higher_lower'
         AND r.started_at >= date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York'))),
    'breakaway', jsonb_build_object('on', s.game_breakaway_on, 'left', greatest(0, 3 - (
       SELECT count(*) FROM web_game_runs r WHERE r.device = p_device AND r.game = 'breakaway'
         AND r.started_at >= date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York'))))
  FROM website_settings s WHERE s.owner_user_id = p_user_id;
$$;

-- Card ids this device was dealt lately, so Higher or Lower doesn't keep showing the same cards.
CREATE OR REPLACE FUNCTION public.web_game_recent_cards(p_device text)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(array_agg(DISTINCT c), '{}') FROM (
    SELECT jsonb_array_elements(r.deal->'pairs')->'a'->>'id' AS c FROM web_game_runs r
     WHERE r.device = p_device AND r.game = 'higher_lower' AND r.started_at > now() - interval '3 days'
    UNION ALL
    SELECT jsonb_array_elements(r.deal->'pairs')->'b'->>'id' FROM web_game_runs r
     WHERE r.device = p_device AND r.game = 'higher_lower' AND r.started_at > now() - interval '3 days') x;
$$;

-- ---------------------------------------------------------------------
-- Higher or Lower
-- ---------------------------------------------------------------------
-- Put the current pair on the clock (once; asking again keeps the first time). Returns the round.
CREATE OR REPLACE FUNCTION public.web_game_hl_deal(p_run uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r web_game_runs;
BEGIN
  SELECT * INTO r FROM web_game_runs WHERE id = p_run AND game = 'higher_lower' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_RUN'; END IF;
  IF r.status <> 'playing' OR r.stage > 9 THEN RAISE EXCEPTION 'RUN_OVER'; END IF;
  IF r.dealt_at IS NULL THEN UPDATE web_game_runs SET dealt_at = now() WHERE id = p_run; END IF;
  RETURN jsonb_build_object('round', r.stage, 'streak', r.streak, 'risking', r.risking);
END; $$;

-- The photo for one side of a dealt pair (the game-day function streams it). Only the pair on the clock.
CREATE OR REPLACE FUNCTION public.web_game_hl_photo(p_run uuid, p_round int, p_side int)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT r.deal->'pairs'->p_round->(CASE p_side WHEN 0 THEN 'a' ELSE 'b' END)->>'img'
  FROM web_game_runs r
  WHERE r.id = p_run AND r.game = 'higher_lower' AND r.stage = p_round AND r.dealt_at IS NOT NULL
    AND r.status = 'playing' AND p_side IN (0, 1);
$$;

-- Answer the pair on the clock. p_side 0/1 = the card picked as higher; -1 = time ran out on the page.
CREATE OR REPLACE FUNCTION public.web_game_hl_pick(p_run uuid, p_round int, p_side int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r web_game_runs; v_pair jsonb; v_hi int; v_ok boolean; v_late boolean; v_streak int; v_banked int;
        v_status text; v_outcome text;
BEGIN
  SELECT * INTO r FROM web_game_runs WHERE id = p_run AND game = 'higher_lower' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_RUN'; END IF;
  IF r.status <> 'playing' OR r.dealt_at IS NULL OR p_round IS DISTINCT FROM r.stage THEN RAISE EXCEPTION 'NOT_ON_CLOCK'; END IF;
  v_pair := r.deal->'pairs'->r.stage;
  v_hi := (v_pair->>'hi')::int;
  v_late := now() - r.dealt_at > interval '12 seconds';
  v_ok := NOT v_late AND p_side = v_hi;
  v_banked := r.banked;
  IF v_ok THEN
    v_streak := r.streak + 1;
    IF v_streak >= 10 THEN
      v_status := 'over'; v_banked := 10; v_outcome := 'streak 10';
    ELSIF v_streak = 5 AND NOT r.risking THEN
      v_status := 'choice'; v_banked := 5; v_outcome := 'streak 5';
    ELSE
      v_status := 'playing'; v_outcome := 'streak ' || v_streak;
    END IF;
    UPDATE web_game_runs SET streak = v_streak, stage = stage + 1, dealt_at = NULL, status = v_status,
           banked = v_banked, banked_at = CASE WHEN v_banked <> r.banked THEN now() ELSE banked_at END,
           risking = CASE WHEN v_streak >= 10 THEN false ELSE risking END,
           finished_at = CASE WHEN v_status = 'over' THEN now() END
     WHERE id = p_run;
  ELSE
    v_streak := r.streak; v_status := 'over';
    IF r.risking THEN v_banked := 0; END IF;
    v_outcome := 'streak ' || r.streak || CASE WHEN r.risking THEN ', missed going for 10' ELSE '' END
                 || CASE WHEN v_late OR p_side = -1 THEN ' (time)' ELSE '' END;
    UPDATE web_game_runs SET status = 'over', banked = v_banked, risking = false, finished_at = now() WHERE id = p_run;
  END IF;
  UPDATE web_game_plays SET outcome = v_outcome WHERE id = r.play_id;
  RETURN jsonb_build_object('correct', v_ok, 'late', v_late, 'hi', v_hi, 'streak', v_streak, 'status', v_status,
    'banked', v_banked, 'risking', r.risking AND v_ok AND v_streak < 10,
    'cards', jsonb_build_array((v_pair->'a') - 'img'::text, (v_pair->'b') - 'img'::text));
END; $$;

-- ---------------------------------------------------------------------
-- Breakaway Run
-- ---------------------------------------------------------------------
-- The page reports how the stage ended. A touchdown sooner than 13 s after kickoff is refused
-- (2 s countdown + 82 yards at 7 yd/s is 13.7 s), and so is one more than 5 minutes later.
CREATE OR REPLACE FUNCTION public.web_game_br_finish(p_run uuid, p_result text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r web_game_runs; v_secs numeric; v_level text;
BEGIN
  SELECT * INTO r FROM web_game_runs WHERE id = p_run AND game = 'breakaway' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_RUN'; END IF;
  IF r.status <> 'playing' OR r.dealt_at IS NULL THEN RAISE EXCEPTION 'NOT_ON_CLOCK'; END IF;
  IF p_result NOT IN ('td', 'tackled') THEN RAISE EXCEPTION 'BAD_REQUEST'; END IF;
  v_secs := extract(epoch FROM now() - r.dealt_at);
  v_level := CASE r.stage WHEN 2 THEN 'all-pro' ELSE 'rookie' END;
  IF p_result = 'td' AND (v_secs < 13 OR v_secs > 300) THEN
    UPDATE web_game_runs SET status = 'over', banked = CASE WHEN r.risking THEN 0 ELSE banked END, risking = false,
           finished_at = now() WHERE id = p_run;
    UPDATE web_game_plays SET outcome = 'touchdown ' || v_level || ' refused (' || round(v_secs, 1) || ' s)' WHERE id = r.play_id;
    RETURN jsonb_build_object('ok', false, 'reason', 'refused', 'status', 'over', 'banked', 0,
      'message', 'That run didn''t check out on our end, so it doesn''t count. Give it another go.');
  END IF;
  IF p_result = 'td' AND r.stage = 1 THEN
    UPDATE web_game_runs SET status = 'choice', banked = 5, banked_at = now() WHERE id = p_run;
    UPDATE web_game_plays SET outcome = 'touchdown rookie' WHERE id = r.play_id;
    RETURN jsonb_build_object('ok', true, 'status', 'choice', 'banked', 5);
  ELSIF p_result = 'td' THEN
    UPDATE web_game_runs SET status = 'over', banked = 10, banked_at = now(), risking = false, finished_at = now() WHERE id = p_run;
    UPDATE web_game_plays SET outcome = 'touchdown all-pro' WHERE id = r.play_id;
    RETURN jsonb_build_object('ok', true, 'status', 'over', 'banked', 10);
  END IF;
  UPDATE web_game_runs SET status = 'over', banked = CASE WHEN r.risking THEN 0 ELSE banked END, risking = false,
         finished_at = now() WHERE id = p_run;
  UPDATE web_game_plays SET outcome = 'tackled ' || v_level WHERE id = r.play_id;
  RETURN jsonb_build_object('ok', true, 'status', 'over', 'banked', 0);
END; $$;

-- ---------------------------------------------------------------------
-- After 5 in a row / a Rookie TD: cash out (p_risk false) or go for 10% (true).
-- Breakaway's All-Pro stage kicks off now.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_game_choice(p_run uuid, p_risk boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r web_game_runs;
BEGIN
  SELECT * INTO r FROM web_game_runs WHERE id = p_run FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_RUN'; END IF;
  IF r.status <> 'choice' THEN RAISE EXCEPTION 'NO_CHOICE'; END IF;
  IF p_risk THEN
    UPDATE web_game_runs SET status = 'playing', risking = true,
           stage = CASE WHEN game = 'breakaway' THEN 2 ELSE stage END,
           dealt_at = CASE WHEN game = 'breakaway' THEN now() END
     WHERE id = p_run;
    UPDATE web_game_plays SET outcome = outcome || ', went for 10' WHERE id = r.play_id;
  ELSE
    UPDATE web_game_runs SET status = 'over', finished_at = now() WHERE id = p_run;
  END IF;
  RETURN jsonb_build_object('ok', true, 'risking', p_risk, 'banked', r.banked);
END; $$;

-- ---------------------------------------------------------------------
-- Claim a banked prize with an email (within an hour). Asking again with the same email returns the same code
-- (so the function can resend a lost email). Opt-in adds the email to the mailing list.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_game_claim(p_run uuid, p_email text, p_opt_in boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r web_game_runs; v_email text := lower(btrim(coalesce(p_email, ''))); v_res jsonb; g web_game_prizes;
BEGIN
  SELECT * INTO r FROM web_game_runs WHERE id = p_run FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_RUN'; END IF;
  IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR length(v_email) > 200 THEN
    RETURN jsonb_build_object('issued', false, 'reason', 'email', 'message', 'Check your email address and try again.');
  END IF;
  IF r.prize_code IS NOT NULL THEN
    SELECT * INTO g FROM web_game_prizes WHERE code = r.prize_code;
    IF g.email = v_email THEN
      RETURN jsonb_build_object('issued', true, 'again', true, 'code', g.code, 'percent', g.percent, 'expires_at', g.expires_at);
    END IF;
    RETURN jsonb_build_object('issued', false, 'reason', 'claimed', 'message', 'This prize was already sent to another email.');
  END IF;
  IF r.banked = 0 OR r.risking OR r.status = 'playing' THEN
    RETURN jsonb_build_object('issued', false, 'reason', 'nothing', 'message', 'There''s no prize to claim on this run.');
  END IF;
  IF r.banked_at < now() - interval '1 hour' THEN
    RETURN jsonb_build_object('issued', false, 'reason', 'expired', 'message', 'Prizes have to be claimed within an hour of winning.');
  END IF;
  v_res := web_issue_game_prize(r.user_id, v_email, r.game, 'percent', r.banked);
  IF (v_res->>'issued')::boolean THEN
    UPDATE web_game_runs SET prize_code = v_res->>'code', status = 'over', finished_at = coalesce(finished_at, now()) WHERE id = p_run;
    UPDATE web_game_plays SET prize_code = v_res->>'code' WHERE id = r.play_id;
  END IF;
  IF p_opt_in THEN
    INSERT INTO web_mailing_list (email, user_id, source) VALUES (v_email, r.user_id, 'game_day')
    ON CONFLICT (email) DO UPDATE SET unsubscribed_at = NULL;
  END IF;
  RETURN v_res;
END; $$;

REVOKE ALL ON FUNCTION public.web_game_start(uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_status(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_recent_cards(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_hl_deal(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_hl_photo(uuid, int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_hl_pick(uuid, int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_br_finish(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_choice(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_game_claim(uuid, text, boolean) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- EndZone Website → Game Day: plays per game per day (Eastern) since launch, this week against last,
-- prizes won and used, mailing list size. Owner or mentor.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_game_day_stats(p_days int DEFAULT 28)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_owner uuid; s website_settings; v_today date := (now() AT TIME ZONE 'America/New_York')::date;
        v_week date := date_trunc('week', now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT * INTO s FROM website_settings WHERE owner_user_id = auth.uid() OR has_mentor_access(owner_user_id) LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_OWNER'; END IF;
  v_owner := s.owner_user_id;
  RETURN jsonb_build_object(
    'on', jsonb_build_object('higher_lower', s.game_higher_lower_on, 'breakaway', s.game_breakaway_on, 'pickem', s.game_pickem_on),
    'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d.day::date,
               'higher_lower', coalesce(x.hl, 0), 'breakaway', coalesce(x.br, 0), 'pickem', coalesce(x.pe, 0)) ORDER BY d.day), '[]')
             FROM generate_series(v_today - (greatest(1, least(p_days, 120)) - 1), v_today, interval '1 day') AS d(day)
             LEFT JOIN (SELECT (played_at AT TIME ZONE 'America/New_York')::date AS day,
                               count(*) FILTER (WHERE game = 'higher_lower') hl, count(*) FILTER (WHERE game = 'breakaway') br,
                               count(*) FILTER (WHERE game = 'pickem') pe
                          FROM web_game_plays WHERE user_id = v_owner GROUP BY 1) x ON x.day = d.day::date),
    'this_week', (SELECT jsonb_build_object('higher_lower', count(*) FILTER (WHERE game = 'higher_lower'),
                    'breakaway', count(*) FILTER (WHERE game = 'breakaway'), 'pickem', count(*) FILTER (WHERE game = 'pickem'))
                  FROM web_game_plays WHERE user_id = v_owner AND (played_at AT TIME ZONE 'America/New_York')::date >= v_week),
    'last_week', (SELECT jsonb_build_object('higher_lower', count(*) FILTER (WHERE game = 'higher_lower'),
                    'breakaway', count(*) FILTER (WHERE game = 'breakaway'), 'pickem', count(*) FILTER (WHERE game = 'pickem'))
                  FROM web_game_plays WHERE user_id = v_owner
                   AND (played_at AT TIME ZONE 'America/New_York')::date >= v_week - 7
                   AND (played_at AT TIME ZONE 'America/New_York')::date < v_week),
    'all_time', (SELECT count(*) FROM web_game_plays WHERE user_id = v_owner),
    'first_play', (SELECT min(played_at) FROM web_game_plays WHERE user_id = v_owner),
    'wins', (SELECT jsonb_build_object(                -- runs that reached each prize level (even if risked and lost after)
               'higher_lower_5', count(*) FILTER (WHERE game = 'higher_lower' AND streak >= 5),
               'higher_lower_10', count(*) FILTER (WHERE game = 'higher_lower' AND streak >= 10),
               'breakaway_rookie', count(*) FILTER (WHERE game = 'breakaway' AND (stage = 2 OR banked > 0)),
               'breakaway_pro', count(*) FILTER (WHERE game = 'breakaway' AND banked = 10))
             FROM web_game_runs WHERE user_id = v_owner),
    'prizes', (SELECT jsonb_build_object(
               'issued', count(*), 'pct5', count(*) FILTER (WHERE kind = 'percent' AND percent = 5),
               'pct10', count(*) FILTER (WHERE kind = 'percent' AND percent = 10),
               'free_card', count(*) FILTER (WHERE kind = 'free_card'),
               'used', count(*) FILTER (WHERE used_at IS NOT NULL),
               'this_week', count(*) FILTER (WHERE (won_at AT TIME ZONE 'America/New_York')::date >= v_week))
             FROM web_game_prizes WHERE user_id = v_owner),
    'recent_prizes', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', p.code, 'email', p.email, 'game', p.game,
                        'kind', p.kind, 'percent', p.percent, 'won_at', p.won_at, 'expires_at', p.expires_at,
                        'used_at', p.used_at, 'order_number', o.order_number) ORDER BY p.won_at DESC), '[]')
                      FROM (SELECT * FROM web_game_prizes WHERE user_id = v_owner ORDER BY won_at DESC LIMIT 25) p
                      LEFT JOIN web_orders o ON o.id = p.order_id),
    'mailing_list', (SELECT count(*) FROM web_mailing_list WHERE user_id = v_owner AND unsubscribed_at IS NULL));
END; $$;
REVOKE ALL ON FUNCTION public.get_game_day_stats(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_game_day_stats(int) TO authenticated;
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
