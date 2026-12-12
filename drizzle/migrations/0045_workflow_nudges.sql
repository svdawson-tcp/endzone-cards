-- =====================================================================
-- EndZone 0045 — Quick questions after save + the Monday Game Plan email
-- Scott approved 12 Dec 2026 after Colton answered (scope: project doc claude/Workflow_Prompts_and_Weekly_Email_Scope.md).
--
-- Why: on 12 Dec Featured (0 picked), Show Planner (no plan), On the Hunt (0 photos) and the discount codes (0 uses)
-- were unused, and the Weekly Headliner was a card that sold on 9 Dec, while Colton was adding ~1,100 cards and logging
-- ~900 sales a month. So the newer features now come to him at moments he's already in the app.
--
--  1. website_settings.headliner_set_at   when the current headliner was picked (trigger keeps it right)
--  2. web_orders.thanks_card_at           ticked "Thank-you card in the box" when marking an order shipped
--  3. nudge_log                           every quick question shown, and what Colton did (no repeats; adoption numbers)
--  4. get_nudges(event, ref)              which quick questions apply right after a save
--       card_saved  → "Feature this card?" (case card $100+), "Make this your Weekly Headliner?" ($50+, headliner sold/stale)
--       sale_saved  → 3 replacement picks when the Headliner or a Featured card sold; welcome card for a new
--                     show/in-person/Facebook buyer (CSWELCOME10); "Add <player> to Most Wanted?" (3+ sold in 30 days)
--       lot_saved   → "Did you drive?" (same rule as the To Do trip prompt)
--       show_saved  → "Plan this show now?" for a TABLE show on the website list with no plan
--     Colton said no (12 Dec) to a Most Wanted check when adding a card and to a Got Cards? question on lots
--     (Mark bought on Sellers already links the lot), so neither is here.
--  5. nudge_act(...)                      does what he tapped (feature, headliner, Most Wanted, done/skip) and logs it
--  6. get_todo                            + upkeep items: orders to ship, Got Cards? replies, offers, Headliner,
--                                           TABLE show to plan, Most Wanted not touched in 30 days
--  7. Monday Game Plan email               digest moves from Sunday 6 pm to Monday 7:31 am ET (Colton's pick) and
--                                           carries last week's score, fast sellers, and a tip of the week
--
-- Rules:
--  * Questions appear after the save, only when they apply, and never twice for the same card / sale / buyer / lot.
--  * Website questions (feature, headliner, replacements, welcome card, Most Wanted, plan show) only for the website owner.
--  * The mentor sees none of them (the app doesn't ask in mentor view) and can't act on them (RLS: owner only).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. HEADLINER DATE
-- ---------------------------------------------------------------------
ALTER TABLE public.website_settings ADD COLUMN IF NOT EXISTS headliner_set_at timestamptz;
UPDATE public.website_settings SET headliner_set_at = now()
 WHERE headliner_card_id IS NOT NULL AND headliner_set_at IS NULL;

CREATE OR REPLACE FUNCTION public.website_settings_headliner_stamp()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.headliner_card_id IS DISTINCT FROM OLD.headliner_card_id THEN
    NEW.headliner_set_at := CASE WHEN NEW.headliner_card_id IS NULL THEN NULL ELSE now() END;
  ELSE
    NEW.headliner_set_at := OLD.headliner_set_at;  -- only the trigger sets it
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS website_settings_headliner_stamp ON public.website_settings;
CREATE TRIGGER website_settings_headliner_stamp BEFORE INSERT OR UPDATE ON public.website_settings
  FOR EACH ROW EXECUTE FUNCTION public.website_settings_headliner_stamp();

-- ---------------------------------------------------------------------
-- 2. THANK-YOU CARD ON SHIPPED ORDERS
-- ---------------------------------------------------------------------
ALTER TABLE public.web_orders ADD COLUMN IF NOT EXISTS thanks_card_at timestamptz;

-- ---------------------------------------------------------------------
-- 3. NUDGE LOG
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.nudge_log (
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  nudge      text NOT NULL CHECK (nudge IN ('feature','headliner','replace_headliner','replace_featured',
                                            'welcome','wanted','drive','plan_show')),
  ref        text NOT NULL CHECK (length(ref) BETWEEN 1 AND 120),
  shown_at   timestamptz NOT NULL DEFAULT now(),
  outcome    text CHECK (outcome IN ('done','skip')),
  outcome_at timestamptz,
  PRIMARY KEY (user_id, nudge, ref)
);
ALTER TABLE public.nudge_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owner or mentor can view nudges" ON public.nudge_log;
CREATE POLICY "Owner or mentor can view nudges" ON public.nudge_log FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR has_mentor_access(user_id));
-- Written only through get_nudges / nudge_act (SECURITY DEFINER, caller = auth.uid()).
REVOKE ALL ON public.nudge_log FROM anon, authenticated;
GRANT SELECT ON public.nudge_log TO authenticated;
GRANT ALL ON public.nudge_log TO service_role;

-- ---------------------------------------------------------------------
-- 4. HELPERS
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.norm_name(p text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$ SELECT lower(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g')) $$;

-- One card as the quick-question sheet shows it.
CREATE OR REPLACE FUNCTION public.nudge_card_json(c public.show_cards)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('id', c.id, 'player', btrim(c.player_name),
    'line', nullif(concat_ws(' ', nullif(btrim(c.year), ''), nullif(btrim(c.card_details->>'brand'), ''),
                   nullif(btrim(c.card_details->>'set'), ''), nullif(btrim(c.card_details->>'parallel'), '')), ''),
    'price', c.asking_price, 'photo', c.photo_front_url);
$$;

-- A card that can be featured / made headliner: what Shop the Case lists (get_shop_cards), case side only.
CREATE OR REPLACE FUNCTION public.nudge_case_ok(c public.show_cards)
 RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT c.show_on_website AND c.status = 'available' AND NOT c.in_bargain_bin AND c.asking_price >= 10
     AND c.photo_front_url LIKE '%/storage/v1/object/public/show_cards/%'
     AND (c.held_until IS NULL OR c.held_until < now());
$$;

-- Why the headliner needs changing, or NULL when it's fine. Stale = up 14+ days.
CREATE OR REPLACE FUNCTION public.headliner_issue(p_user uuid)
 RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN w.owner_user_id IS NULL THEN NULL
    WHEN w.headliner_card_id IS NULL THEN 'none'
    WHEN c.id IS NULL OR c.status = 'sold' THEN 'sold'
    WHEN NOT nudge_case_ok(c) THEN 'off_site'
    WHEN w.headliner_set_at < now() - interval '14 days' THEN 'stale'
  END
  FROM (SELECT 1) one
  LEFT JOIN website_settings w ON w.owner_user_id = p_user
  LEFT JOIN show_cards c ON c.id = w.headliner_card_id;
$$;

-- Up to 3 case cards to fill a Headliner / Featured spot: not featured, not the headliner,
-- listed in the last 3 weeks first, then highest price.
CREATE OR REPLACE FUNCTION public.nudge_picks(p_user uuid)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT coalesce(jsonb_agg(nudge_card_json(x.card) ORDER BY x.rk), '[]'::jsonb)
  FROM (
    SELECT c AS card,
           row_number() OVER (ORDER BY (c.website_listed_at >= now() - interval '21 days') DESC, c.asking_price DESC, c.id) AS rk
    FROM show_cards c
    LEFT JOIN website_settings w ON w.owner_user_id = p_user
    WHERE c.user_id = p_user AND nudge_case_ok(c) AND c.website_featured_at IS NULL
      AND c.id IS DISTINCT FROM w.headliner_card_id
    ORDER BY rk
    LIMIT 3
  ) x;
$$;

-- Players selling fast (3+ sold in the last 30 days, any channel) who aren't on Most Wanted. Names are matched the
-- way the Collector's Vault matches them (0041 web_pc_player_key: "Travis Hunter RC Parallel Lot" = "Travis Hunter").
-- Only sports the Most Wanted list has (no Pokémon / Marvel / Disney).
CREATE OR REPLACE FUNCTION public.fast_sellers(p_user uuid, p_today date DEFAULT NULL)
 RETURNS TABLE(player text, player_key text, sport text, sold integer)
 LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH s AS (
    SELECT web_pc_player_key(c.player_name) AS k, web_pc_player_display(c.player_name) AS name, c.sport
    FROM transactions t JOIN show_cards c ON c.id = t.show_card_id
    WHERE t.user_id = p_user AND t.transaction_type = 'show_card_sale' AND NOT coalesce(t.deleted, false)
      AND t.transaction_date >= coalesce(p_today, (now() AT TIME ZONE 'America/New_York')::date) - 30
      AND c.sport IN ('football','basketball','baseball','hockey','soccer')
      AND web_pc_player_key(c.player_name) <> ''
  )
  SELECT mode() WITHIN GROUP (ORDER BY name), k, mode() WITHIN GROUP (ORDER BY sport), count(*)::int
  FROM s
  WHERE NOT EXISTS (SELECT 1 FROM website_wanted w WHERE w.user_id = p_user AND web_pc_player_key(w.player_name) = s.k)
  GROUP BY k HAVING count(*) >= 3
  ORDER BY count(*) DESC, k;
$$;

-- Most Wanted sport names for an EndZone sport, and the positions already on Colton's list for it.
CREATE OR REPLACE FUNCTION public.wanted_choices(p_user uuid, p_sport text)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH sp AS (
    SELECT x.sport, x.ord
    FROM unnest(CASE p_sport WHEN 'football' THEN ARRAY['Football'] WHEN 'baseball' THEN ARRAY['Baseball']
                 WHEN 'hockey' THEN ARRAY['Hockey'] WHEN 'soccer' THEN ARRAY['Soccer']
                 WHEN 'basketball' THEN ARRAY['Men''s Basketball','Women''s Basketball'] ELSE ARRAY['Other'] END)
         WITH ORDINALITY AS x(sport, ord)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('sport', sp.sport, 'positions',
           coalesce((SELECT jsonb_agg(p ORDER BY so, p) FROM (
              SELECT w.position AS p, min(w.sort_order) AS so FROM website_wanted w
              WHERE w.user_id = p_user AND w.sport = sp.sport GROUP BY w.position) q), '[]'::jsonb))
         ORDER BY sp.ord), '[]'::jsonb)
  FROM sp;
$$;

-- ---------------------------------------------------------------------
-- 5. get_nudges: the quick questions that apply right after a save. Logs each one as shown (no repeats).
--    p_event: card_saved (show_cards.id) · sale_saved (transactions.id) · lot_saved (lots.id) · show_saved (website_shows.id)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_nudges(p_event text, p_ref uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'America/New_York')::date;
  v_owner boolean;
  v_out   jsonb := '[]'::jsonb;
  v_n     jsonb;
  c       show_cards;
  t       transactions;
  v_issue text;
  v_feat  int;
  v_hl    uuid;
  v_key   text;
  v_name  text;
  r       record;
  l       record;
BEGIN
  IF v_uid IS NULL THEN RETURN '[]'::jsonb; END IF;
  v_owner := EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = v_uid);
  SELECT headliner_card_id INTO v_hl FROM website_settings WHERE owner_user_id = v_uid;

  IF p_event = 'card_saved' AND v_owner THEN
    SELECT * INTO c FROM show_cards WHERE id = p_ref AND user_id = v_uid;
    IF c.id IS NOT NULL AND nudge_case_ok(c) THEN
      -- Feature this card? ($100+, not featured, a spot open)
      SELECT count(*) INTO v_feat FROM show_cards f
       WHERE f.user_id = v_uid AND f.website_featured_at IS NOT NULL AND nudge_case_ok(f);
      IF c.asking_price >= 100 AND c.website_featured_at IS NULL AND v_feat < 6
         AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'feature' AND ref = c.id::text) THEN
        v_out := v_out || jsonb_build_object('nudge', 'feature', 'ref', c.id::text,
          'title', 'Feature this card?',
          'body', 'Puts it in the Featured row at the top of The Case. ' || v_feat || ' of 6 spots used.',
          'card', nudge_card_json(c));
      END IF;
      -- Make this your Weekly Headliner? ($50+, headliner sold / off the site / 14+ days old / none).
      -- After a "Not now", wait a day before asking again with another card.
      v_issue := headliner_issue(v_uid);
      IF v_issue IS NOT NULL AND c.asking_price >= 50 AND c.id IS DISTINCT FROM v_hl
         AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'headliner' AND ref = c.id::text)
         AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'headliner'
                         AND shown_at > now() - interval '24 hours' AND coalesce(outcome, 'skip') = 'skip') THEN
        v_out := v_out || jsonb_build_object('nudge', 'headliner', 'ref', c.id::text,
          'title', 'Make this your Weekly Headliner?',
          'body', CASE v_issue WHEN 'none' THEN 'The home page has no headliner right now.'
                               WHEN 'stale' THEN 'The current headliner has been up more than 2 weeks.'
                               ELSE 'Your current headliner sold, so the home page shows it stamped SOLD.' END,
          'card', nudge_card_json(c));
      END IF;
    END IF;

  ELSIF p_event = 'sale_saved' THEN
    SELECT * INTO t FROM transactions WHERE id = p_ref AND user_id = v_uid AND NOT coalesce(deleted, false);
    IF t.id IS NULL OR NOT v_owner THEN RETURN '[]'::jsonb; END IF;
    SELECT * INTO c FROM show_cards WHERE id = t.show_card_id AND user_id = v_uid;

    -- Replacement picks: the sold card was the Headliner, or was Featured
    IF c.id IS NOT NULL AND c.id = v_hl
       AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'replace_headliner' AND ref = c.id::text) THEN
      v_n := nudge_picks(v_uid);
      IF jsonb_array_length(v_n) > 0 THEN
        v_out := v_out || jsonb_build_object('nudge', 'replace_headliner', 'ref', c.id::text,
          'title', 'Your Weekly Headliner just sold. Pick the next one?',
          'body', 'Tap a card to put it on the home page.', 'picks', v_n);
      END IF;
    ELSIF c.id IS NOT NULL AND c.website_featured_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'replace_featured' AND ref = c.id::text) THEN
      v_n := nudge_picks(v_uid);
      IF jsonb_array_length(v_n) > 0 THEN
        v_out := v_out || jsonb_build_object('nudge', 'replace_featured', 'ref', c.id::text,
          'title', 'A Featured card just sold. Fill the spot?',
          'body', 'Tap a card to add it to the Featured row on The Case.', 'picks', v_n);
      END IF;
    END IF;

    -- Welcome card: a new buyer at a show, in person, or on Facebook. A named buyer is new when there's no sale to
    -- that name on an earlier day and no website order in that name. No name at a show: once a day.
    IF t.sales_channel IN ('card_show','in_person','facebook') THEN
      v_n := NULL;
      v_key := NULL;
      v_name := norm_name(t.buyer_name);
      IF v_name <> '' THEN
        v_key := 'buyer:' || left(v_name, 100);
        IF NOT EXISTS (SELECT 1 FROM transactions o WHERE o.user_id = v_uid AND NOT coalesce(o.deleted, false)
                         AND o.transaction_type IN ('show_card_sale','bulk_sale') AND norm_name(o.buyer_name) = v_name
                         AND o.transaction_date::date < t.transaction_date::date)
           AND NOT EXISTS (SELECT 1 FROM web_orders w WHERE w.user_id = v_uid AND w.paid_at IS NOT NULL
                         AND norm_name(w.buyer_name) = v_name) THEN
          v_n := jsonb_build_object('nudge', 'welcome', 'ref', v_key);
        END IF;
      ELSIF t.sales_channel IN ('card_show','in_person') THEN
        v_key := 'day:' || v_today || ':' || t.sales_channel;
        v_n := jsonb_build_object('nudge', 'welcome', 'ref', v_key);
      END IF;
      IF v_n IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'welcome' AND ref = v_key) THEN
        v_out := v_out || (v_n || jsonb_build_object(
          'title', CASE WHEN t.sales_channel = 'facebook' THEN 'New buyer? Put a welcome card in with their cards'
                        WHEN v_name <> '' THEN 'New buyer? Hand them a welcome card'
                        ELSE 'If they''re a new buyer, hand them a welcome card' END,
          'body', coalesce((SELECT 'CSWELCOME10 gives them ' || to_char(d.percent, 'FM990') || '% off their first order on cssportscards.com.'
                            FROM web_discount_codes d WHERE d.user_id = v_uid AND d.kind = 'welcome' AND d.active
                            ORDER BY d.created_at LIMIT 1),
                           'Your welcome card brings them to cssportscards.com.')));
      END IF;
    END IF;

    -- Most Wanted: this player has sold 3+ times in 30 days and isn't on the list. "Not now" waits 30 days.
    IF c.id IS NOT NULL THEN
      SELECT * INTO r FROM fast_sellers(v_uid, v_today) f WHERE f.player_key = web_pc_player_key(c.player_name);
      IF r.player_key IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'wanted' AND ref = left(r.player_key, 120)
                         AND (outcome IS DISTINCT FROM 'skip' OR outcome_at > now() - interval '30 days')) THEN
        v_out := v_out || jsonb_build_object('nudge', 'wanted', 'ref', left(r.player_key, 120),
          'title', r.player || ' is selling fast. Add to Most Wanted?',
          'body', r.sold || ' sold in the last 30 days. Most Wanted tells sellers you''re buying.',
          'player', r.player, 'choices', wanted_choices(v_uid, r.sport));
      END IF;
    END IF;

  ELSIF p_event = 'lot_saved' THEN
    -- Did you drive? Same rule as the To Do trip prompt (not a show lot, not a shipped Got Cards? buy, no trip yet).
    FOR l IN SELECT * FROM lots lt WHERE lt.id = p_ref AND lt.user_id = v_uid LOOP
      SELECT * INTO r FROM trip_prompts(v_uid, greatest(v_today, l.purchase_date), l.purchase_date, l.purchase_date) tp
       WHERE tp.key = 'trip_lot:' || p_ref;
      IF r.key IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'drive' AND ref = p_ref::text) THEN
        v_out := v_out || jsonb_build_object('nudge', 'drive', 'ref', p_ref::text,
          'title', 'Did you drive to pick this up?',
          'body', 'Log the miles now. Business miles are a tax deduction.',
          'trip', jsonb_build_object('trip_date', r.event_date, 'destination', r.destination, 'purpose', r.purpose,
                                     'show_id', r.show_id, 'lot_id', r.lot_id, 'sell_lead_id', r.sell_lead_id,
                                     'prompt_key', r.key));
      END IF;
    END LOOP;

  ELSIF p_event = 'show_saved' AND v_owner THEN
    FOR r IN SELECT s.* FROM website_shows s
             WHERE s.id = p_ref AND s.user_id = v_uid AND s.kind = 'table' AND s.approved
               AND coalesce(s.end_date, s.start_date) >= v_today
               AND NOT EXISTS (SELECT 1 FROM show_plans p WHERE p.website_show_id = s.id)
               AND NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = 'plan_show' AND ref = p_ref::text) LOOP
      v_out := v_out || jsonb_build_object('nudge', 'plan_show', 'ref', p_ref::text,
        'title', 'Plan ' || r.name || ' now?',
        'body', 'Show Planner looks the show up and builds your checklist, reminders and Facebook/Instagram posts.',
        'show_id', r.id);
    END LOOP;
  END IF;

  -- Log what's shown so it isn't asked again (a "Not now" Most Wanted can come back after 30 days).
  INSERT INTO nudge_log (user_id, nudge, ref)
  SELECT v_uid, x->>'nudge', x->>'ref' FROM jsonb_array_elements(v_out) x
  ON CONFLICT (user_id, nudge, ref) DO UPDATE SET shown_at = now(), outcome = NULL, outcome_at = NULL
   WHERE nudge_log.nudge = 'wanted';
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.get_nudges(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_nudges(text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. nudge_act: do what Colton tapped, and log it. 'skip' = Not now.
--    feature / replace_featured: p_card gets a Featured spot · headliner / replace_headliner: p_card becomes headliner
--    (p_note = optional one line) · wanted: p_sport + p_position · welcome / plan_show / drive: just logged.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.nudge_act(p_nudge text, p_ref text, p_outcome text, p_card uuid DEFAULT NULL,
  p_note text DEFAULT NULL, p_sport text DEFAULT NULL, p_position text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  c      show_cards;
  v_feat int;
  v_pos  text;
  v_ord  int;
  v_player text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'NOT_SIGNED_IN'; END IF;
  IF p_outcome NOT IN ('done','skip') THEN RAISE EXCEPTION 'BAD_OUTCOME'; END IF;
  -- Only a question that was shown to this user can be answered.
  IF NOT EXISTS (SELECT 1 FROM nudge_log WHERE user_id = v_uid AND nudge = p_nudge AND ref = p_ref) THEN
    RAISE EXCEPTION 'NUDGE_NOT_FOUND';
  END IF;

  IF p_outcome = 'done' THEN
    IF p_nudge IN ('feature','replace_featured','headliner','replace_headliner') THEN
      IF NOT EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = v_uid) THEN RAISE EXCEPTION 'NOT_OWNER'; END IF;
      SELECT * INTO c FROM show_cards WHERE id = coalesce(p_card, CASE WHEN p_nudge IN ('feature','headliner') THEN p_ref::uuid END)
                                        AND user_id = v_uid;
      IF c.id IS NULL OR NOT nudge_case_ok(c) THEN RAISE EXCEPTION 'CARD_NOT_ON_SHOP'; END IF;
    END IF;

    IF p_nudge IN ('feature','replace_featured') THEN
      SELECT count(*) INTO v_feat FROM show_cards f
       WHERE f.user_id = v_uid AND f.website_featured_at IS NOT NULL AND nudge_case_ok(f) AND f.id <> c.id;
      IF v_feat >= 6 THEN RAISE EXCEPTION 'FEATURED_FULL'; END IF;
      UPDATE show_cards SET website_featured_at = coalesce(website_featured_at, now()) WHERE id = c.id;
    ELSIF p_nudge IN ('headliner','replace_headliner') THEN
      UPDATE website_settings SET headliner_card_id = c.id, headliner_note = left(nullif(btrim(p_note), ''), 160)
       WHERE owner_user_id = v_uid;
    ELSIF p_nudge = 'wanted' THEN
      IF NOT EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = v_uid) THEN RAISE EXCEPTION 'NOT_OWNER'; END IF;
      IF p_sport NOT IN ('Football','Men''s Basketball','Women''s Basketball','Baseball','Hockey','Soccer','Other') THEN
        RAISE EXCEPTION 'BAD_SPORT';
      END IF;
      v_pos := nullif(left(regexp_replace(btrim(coalesce(p_position, '')), '\s+', ' ', 'g'), 40), '');
      IF v_pos IS NULL THEN RAISE EXCEPTION 'POSITION_REQUIRED'; END IF;
      -- The player's name as typed on his cards; reuse an existing position's spelling and order.
      SELECT mode() WITHIN GROUP (ORDER BY web_pc_player_display(player_name)) INTO v_player FROM show_cards
       WHERE user_id = v_uid AND web_pc_player_key(player_name) = p_ref;
      IF v_player IS NULL THEN RAISE EXCEPTION 'PLAYER_NOT_FOUND'; END IF;
      SELECT w.position, w.sort_order INTO v_pos, v_ord FROM website_wanted w
       WHERE w.user_id = v_uid AND w.sport = p_sport AND lower(w.position) = lower(v_pos) ORDER BY w.sort_order LIMIT 1;
      IF v_ord IS NULL THEN
        v_pos := nullif(left(regexp_replace(btrim(p_position), '\s+', ' ', 'g'), 40), '');
        SELECT coalesce(max(sort_order), 0) + 10 INTO v_ord FROM website_wanted WHERE user_id = v_uid AND sport = p_sport;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM website_wanted WHERE user_id = v_uid AND web_pc_player_key(player_name) = p_ref) THEN
        INSERT INTO website_wanted (user_id, sport, position, player_name, sort_order)
        VALUES (v_uid, p_sport, v_pos, left(v_player, 60), v_ord);
      END IF;
    END IF;
  ELSIF p_nudge = 'drive' THEN
    -- "No drive": clear the matching To Do prompt too, so it isn't asked twice.
    INSERT INTO reminders_state (user_id, reminder_key, period_key, dismissed_at, snoozed_until, updated_at)
    VALUES (v_uid, 'trip_lot:' || p_ref, 'once', now(), NULL, now())
    ON CONFLICT (user_id, reminder_key, period_key) DO UPDATE SET dismissed_at = now(), snoozed_until = NULL, updated_at = now();
  END IF;

  UPDATE nudge_log SET outcome = p_outcome, outcome_at = now() WHERE user_id = v_uid AND nudge = p_nudge AND ref = p_ref;
  RETURN jsonb_build_object('ok', true, 'nudge', p_nudge, 'outcome', p_outcome);
END $$;
REVOKE ALL ON FUNCTION public.nudge_act(text, text, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nudge_act(text, text, text, uuid, text, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. TO DO: upkeep items (Colton picked these on 15 Nov: Got Cards? replies, offers, orders to ship, before shows,
--    Weekly Headliner and Most Wanted upkeep). kind 'upkeep' with a link; snooze uses reminders_state (period 'open').
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.todo_upkeep(p_user_id uuid, p_today date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE
  v_out jsonb := '[]'::jsonb;
  v_n   int;
  v_d   date;
  v_issue text;
  r     record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = p_user_id) THEN RETURN v_out; END IF;

  SELECT count(*) INTO v_n FROM web_orders o
   WHERE o.user_id = p_user_id AND o.status = 'paid' AND o.paid_at IS NOT NULL AND o.shipped_at IS NULL
     AND o.refunded_at IS NULL AND o.paid_at < now() - interval '48 hours';
  IF v_n > 0 THEN
    v_out := v_out || jsonb_build_object('key', 'upkeep:ship', 'kind', 'upkeep', 'tier', 'now',
      'title', 'Ship ' || v_n || ' website order' || CASE WHEN v_n = 1 THEN '' ELSE 's' END,
      'body', 'Paid more than 2 days ago and not marked shipped.', 'link', '/web-orders', 'action', 'Open orders');
  END IF;

  SELECT count(*) INTO v_n FROM web_sell_leads l
   WHERE l.user_id = p_user_id AND l.status = 'new' AND l.created_at < now() - interval '12 hours';
  IF v_n > 0 THEN
    v_out := v_out || jsonb_build_object('key', 'upkeep:sellers', 'kind', 'upkeep', 'tier', 'now',
      'title', 'Reply to ' || v_n || ' Got Cards? seller' || CASE WHEN v_n = 1 THEN '' ELSE 's' END,
      'body', 'The sell page promises a reply within 24 hours.', 'link', '/sellers', 'action', 'Open Sellers');
  END IF;

  SELECT count(*) INTO v_n FROM web_offers f WHERE f.user_id = p_user_id AND f.status = 'pending';
  IF v_n > 0 THEN
    v_out := v_out || jsonb_build_object('key', 'upkeep:offers', 'kind', 'upkeep', 'tier', 'now',
      'title', 'Answer ' || v_n || ' offer' || CASE WHEN v_n = 1 THEN '' ELSE 's' END,
      'body', 'Buyers are waiting to hear back.', 'link', '/offers', 'action', 'Open Offers');
  END IF;

  v_issue := headliner_issue(p_user_id);
  IF v_issue IS NOT NULL THEN
    v_out := v_out || jsonb_build_object('key', 'upkeep:headliner', 'kind', 'upkeep',
      'tier', CASE WHEN v_issue IN ('sold','off_site') THEN 'now' ELSE 'week' END,
      'title', 'Pick a new Weekly Headliner',
      'body', CASE v_issue WHEN 'none' THEN 'The home page has no headliner right now.'
                           WHEN 'stale' THEN 'The current one has been up more than 2 weeks.'
                           WHEN 'off_site' THEN 'The current one is no longer on Shop the Case.'
                           ELSE 'The current one sold, so the home page shows it stamped SOLD.' END,
      'link', '/website?tab=headliner', 'action', 'Pick one');
  END IF;

  FOR r IN SELECT s.id, s.name, s.start_date FROM website_shows s
           WHERE s.user_id = p_user_id AND s.kind = 'table' AND s.approved
             AND s.start_date BETWEEN p_today AND p_today + 45
             AND NOT EXISTS (SELECT 1 FROM show_plans p WHERE p.website_show_id = s.id AND p.status = 'approved')
           ORDER BY s.start_date LOOP
    v_out := v_out || jsonb_build_object('key', 'upkeep:plan:' || r.id, 'kind', 'upkeep',
      'tier', CASE WHEN r.start_date <= p_today + 30 THEN 'week' ELSE 'later' END, 'due', r.start_date,
      'title', 'Plan ' || r.name,
      'body', 'Your table show on ' || to_char(r.start_date, 'Dy Mon FMDD') || '. Show Planner builds your checklist and posts.',
      'link', '/show-planner/' || r.id, 'action', 'Plan it');
  END LOOP;

  SELECT max(greatest(w.updated_at, w.created_at))::date INTO v_d FROM website_wanted w WHERE w.user_id = p_user_id;
  IF v_d IS NOT NULL AND v_d < p_today - 30 THEN
    v_out := v_out || jsonb_build_object('key', 'upkeep:wanted', 'kind', 'upkeep', 'tier', 'week',
      'title', 'Freshen up your Most Wanted list',
      'body', 'Last changed ' || to_char(v_d, 'Mon FMDD') || '. Sellers check it before they come to you.',
      'link', '/website?tab=wanted', 'action', 'Open the list');
  END IF;

  -- snoozed items stay hidden until the snooze date
  RETURN coalesce((SELECT jsonb_agg(x || jsonb_build_object('period', 'open')) FROM jsonb_array_elements(v_out) x
    WHERE NOT EXISTS (SELECT 1 FROM reminders_state s WHERE s.user_id = p_user_id AND s.reminder_key = x->>'key'
                      AND s.period_key = 'open' AND s.snoozed_until IS NOT NULL AND s.snoozed_until > p_today)), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.todo_upkeep(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.todo_upkeep(uuid, date) TO authenticated, service_role;

-- get_todo: as live (0031 + later), plus e) upkeep items.
CREATE OR REPLACE FUNCTION public.get_todo(p_user_id uuid, p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today date := COALESCE(p_today, (now() AT TIME ZONE 'America/New_York')::date);
  v_items jsonb := '[]'::jsonb;
  v_rem   jsonb;
  v_month date;
  v_per   text;
  v_first boolean;
  r       record;
BEGIN
  -- a) Round 4 reminders (already filtered for dismiss/snooze). Monthly bank checks are added after the checkup
  --    step below: folded into the checkup when one is open, otherwise shown as one card for all accounts.
  FOR v_rem IN SELECT * FROM jsonb_array_elements(get_reminders(p_user_id, v_today)) WHERE value->>'kind' <> 'reconcile' LOOP
    v_items := v_items || (v_rem || jsonb_build_object('tier',
      CASE WHEN v_rem->>'kind' IN ('setup','tax_transfer','reconcile') THEN 'now'
           WHEN (v_rem->>'due') IS NULL THEN 'later'
           WHEN (v_rem->>'due')::date <= v_today THEN 'now'
           WHEN (v_rem->>'due')::date <= v_today + 7 THEN 'week'
           ELSE 'later' END));
  END LOOP;

  -- b) monthly checkups: every month from Nov 2026 whose last Sunday has come and that isn't done
  v_first := NOT EXISTS (SELECT 1 FROM monthly_checkups WHERE user_id = p_user_id)
             AND NOT checkup_done(p_user_id, '2026-11');
  v_month := DATE '2026-11-01';
  WHILE v_month <= v_today LOOP
    v_per := to_char(v_month, 'YYYY-MM');
    IF last_sunday_of_month(v_month) <= v_today AND NOT checkup_done(p_user_id, v_per)
       AND NOT EXISTS (SELECT 1 FROM reminders_state s WHERE s.user_id = p_user_id AND s.reminder_key = 'checkup'
                       AND s.period_key = v_per AND s.snoozed_until IS NOT NULL AND s.snoozed_until > v_today) THEN
      v_items := v_items || jsonb_build_object('key','checkup','period', v_per,'kind','checkup','tier','now',
        'title', to_char(v_month, 'FMMonth') || ' checkup',
        'body', 'About 5 minutes: fees, supplies, sales not entered, drives, and the bank check.',
        'due', last_sunday_of_month(v_month), 'overdue', last_sunday_of_month(v_month) < v_today - 7,
        'first', v_first AND v_per = '2026-11');
    END IF;
    v_month := (v_month + interval '1 month')::date;
  END LOOP;

  -- b2) monthly bank checks
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) x WHERE x->>'kind' = 'checkup') THEN
    SELECT jsonb_agg(value) INTO v_rem FROM jsonb_array_elements(get_reminders(p_user_id, v_today)) WHERE value->>'kind' = 'reconcile';
    IF jsonb_array_length(COALESCE(v_rem, '[]'::jsonb)) = 1 THEN
      v_items := v_items || ((v_rem->0) || jsonb_build_object('tier', 'now'));
    ELSIF jsonb_array_length(COALESCE(v_rem, '[]'::jsonb)) > 1 THEN
      v_items := v_items || jsonb_build_object('key', 'reconcile:all', 'period', v_rem->0->>'period', 'kind', 'reconcile',
        'tier', 'now', 'account_id', NULL, 'due', NULL,
        'title', 'Check ' || jsonb_array_length(v_rem) || ' accounts against the bank',
        'body', (SELECT string_agg(replace(replace(x->>'title', 'Check ', ''), ' against the bank', ''), ', ')
                 FROM jsonb_array_elements(v_rem) x) || '. ' || (v_rem->0->>'body'),
        'keys', (SELECT jsonb_agg(x->>'key') FROM jsonb_array_elements(v_rem) x));
    END IF;
  END IF;

  -- c) trip prompts
  FOR r IN SELECT * FROM trip_prompts(p_user_id, v_today) LOOP
    v_items := v_items || jsonb_build_object('key', r.key, 'period', 'once', 'kind', 'trip', 'tier', 'now',
      'title', r.title, 'body', r.body, 'due', r.event_date,
      'trip', jsonb_build_object('trip_date', r.event_date, 'destination', r.destination, 'purpose', r.purpose,
                                 'show_id', r.show_id, 'lot_id', r.lot_id, 'sell_lead_id', r.sell_lead_id));
  END LOOP;

  -- d) typed-in tasks that are not done
  FOR r IN
    SELECT t.* FROM tasks t WHERE t.user_id = p_user_id AND t.done_at IS NULL
    ORDER BY t.due_date NULLS LAST, t.created_at
  LOOP
    v_items := v_items || jsonb_build_object('key', 'task:' || r.id, 'period', 'once', 'kind', 'task',
      'task_id', r.id, 'title', r.title, 'body', COALESCE(r.notes, ''), 'due', r.due_date,
      'urgent', r.urgent, 'created_by', r.created_by, 'added_by_mentor', r.created_by <> r.user_id,
      'overdue', r.due_date IS NOT NULL AND r.due_date < v_today,
      'tier', CASE WHEN r.urgent OR (r.due_date IS NOT NULL AND r.due_date <= v_today) THEN 'now'
                   WHEN r.due_date IS NOT NULL AND r.due_date <= v_today + 7 THEN 'week'
                   ELSE 'later' END);
  END LOOP;

  -- e) upkeep (0045): orders to ship, Got Cards? replies, offers, Headliner, TABLE show to plan, Most Wanted
  v_items := v_items || todo_upkeep(p_user_id, v_today);

  RETURN COALESCE((
    SELECT jsonb_agg(i ORDER BY CASE i->>'tier' WHEN 'now' THEN 0 WHEN 'week' THEN 1 ELSE 2 END,
                     CASE WHEN i->>'kind' = 'checkup' THEN 0 ELSE 1 END,
                     CASE WHEN (i->>'overdue')::boolean THEN 0 ELSE 1 END, i->>'due' NULLS LAST, ord)
    FROM jsonb_array_elements(v_items) WITH ORDINALITY AS e(i, ord)
  ), '[]'::jsonb);
END; $function$;

-- ---------------------------------------------------------------------
-- 8. MONDAY GAME PLAN EMAIL
-- ---------------------------------------------------------------------
ALTER TABLE public.todo_email_log ADD COLUMN IF NOT EXISTS tip text;

-- Tip of the week: the first feature Colton isn't using that hasn't been the tip in the last 3 weeks.
-- The edge function holds the words for each key.
CREATE OR REPLACE FUNCTION public.weekly_tip(p_user uuid, p_today date)
 RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH cand(k, ord, applies) AS (VALUES
    ('featured', 1, EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = p_user)
       AND NOT EXISTS (SELECT 1 FROM show_cards f WHERE f.user_id = p_user AND f.website_featured_at IS NOT NULL AND nudge_case_ok(f))),
    ('show_planner', 2, EXISTS (SELECT 1 FROM website_shows s WHERE s.user_id = p_user AND s.kind = 'table' AND s.approved
       AND s.start_date >= p_today AND NOT EXISTS (SELECT 1 FROM show_plans p WHERE p.website_show_id = s.id AND p.status = 'approved'))),
    ('on_the_hunt', 3, EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = p_user)
       AND NOT EXISTS (SELECT 1 FROM website_hunt h WHERE h.user_id = p_user AND h.visible)),
    ('welcome_cards', 4, EXISTS (SELECT 1 FROM web_discount_codes d WHERE d.user_id = p_user AND d.active)
       AND NOT EXISTS (SELECT 1 FROM web_orders o WHERE o.user_id = p_user AND o.paid_at IS NOT NULL AND o.discount_code IS NOT NULL)),
    ('checkup', 5, NOT EXISTS (SELECT 1 FROM monthly_checkups m WHERE m.user_id = p_user)),
    ('vault', 6, EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = p_user)
       AND (SELECT count(*) FROM web_collectors v WHERE v.owner_user_id = p_user AND v.verified_at IS NOT NULL) < 5),
    ('headliner', 7, headliner_issue(p_user) IS NOT NULL)
  )
  SELECT k FROM cand
  WHERE applies AND NOT EXISTS (SELECT 1 FROM todo_email_log l WHERE l.user_id = p_user AND l.kind = 'digest'
                                AND l.status = 'sent' AND l.tip = cand.k AND l.created_at > p_today - 21)
  ORDER BY ord LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.weekly_tip(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weekly_tip(uuid, date) TO service_role;

-- Last week (Mon–Sun) in numbers, with the week before for comparison.
CREATE OR REPLACE FUNCTION public.weekly_score(p_user uuid, p_today date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE
  v_end   date := p_today - extract(isodow FROM p_today)::int;   -- last Sunday
  v_start date := v_end - 6;
  m1 jsonb := get_dashboard_metrics(p_user, v_start, v_end);
  m0 jsonb := get_dashboard_metrics(p_user, v_start - 7, v_end - 7);
BEGIN
  RETURN jsonb_build_object('start', v_start, 'end', v_end,
    'revenue', coalesce((m1->>'revenue')::numeric, 0), 'sales', coalesce((m1->>'sale_count')::int, 0),
    'prev_revenue', coalesce((m0->>'revenue')::numeric, 0), 'prev_sales', coalesce((m0->>'sale_count')::int, 0),
    'lots', coalesce((m1->>'lots_purchased')::int, 0),
    'cards_added', (SELECT count(*) FROM show_cards c WHERE c.user_id = p_user
                    AND (c.created_at AT TIME ZONE 'America/New_York')::date BETWEEN v_start AND v_end),
    'web_orders', (SELECT count(*) FROM web_orders o WHERE o.user_id = p_user AND o.paid_at IS NOT NULL
                   AND (o.paid_at AT TIME ZONE 'America/New_York')::date BETWEEN v_start AND v_end));
END $$;
REVOKE ALL ON FUNCTION public.weekly_score(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weekly_score(uuid, date) TO service_role;

CREATE OR REPLACE FUNCTION public.todo_email_pending(p_user_id uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_local timestamp := p_now AT TIME ZONE 'America/New_York';
  v_today date := v_local::date;
  v_todo  jsonb := get_todo(p_user_id, v_today);
  v_out   jsonb := '[]'::jsonb;
  v_items jsonb;
  v_on    boolean := COALESCE((SELECT weekly_email FROM money_settings WHERE user_id = p_user_id), true);
  i       jsonb;
BEGIN
  -- Monday Game Plan (Colton, 12 Dec 2026: Monday morning). Always has last week's score, so it goes every week
  -- unless he switches it off.
  IF extract(isodow FROM v_today) = 1 AND extract(hour FROM v_local) >= 7
     AND NOT EXISTS (SELECT 1 FROM todo_email_log WHERE user_id = p_user_id AND kind = 'digest' AND period_key = v_today::text) THEN
    SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_items
    FROM jsonb_array_elements(v_todo) x WHERE x->>'tier' IN ('now','week');
    v_out := v_out || jsonb_build_object('kind','digest','period_key', v_today::text,
      'send', v_on,
      'checkup', EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) x WHERE x->>'kind' = 'checkup'),
      'items', v_items,
      'score', weekly_score(p_user_id, v_today),
      'fast_sellers', COALESCE((SELECT jsonb_agg(jsonb_build_object('player', f.player, 'sold', f.sold))
                                FROM (SELECT * FROM fast_sellers(p_user_id, v_today) LIMIT 3) f), '[]'::jsonb),
      'tip', weekly_tip(p_user_id, v_today));
  END IF;
  -- urgent
  FOR i IN SELECT * FROM jsonb_array_elements(v_todo) LOOP
    IF (i->>'kind' = 'estimated_tax' AND (i->>'due')::date <= v_today + 3)
       OR (i->>'kind' = 'task' AND (i->>'urgent')::boolean) THEN
      IF NOT EXISTS (SELECT 1 FROM todo_email_log WHERE user_id = p_user_id AND kind = 'urgent'
                     AND period_key = (i->>'key') || ':' || (i->>'period')) THEN
        v_out := v_out || jsonb_build_object('kind','urgent','period_key', (i->>'key') || ':' || (i->>'period'),
                                             'send', true, 'items', jsonb_build_array(i));
      END IF;
    END IF;
  END LOOP;
  RETURN v_out;
END; $function$;

DROP FUNCTION IF EXISTS public.todo_email_mark(uuid, text, text, text, integer);
CREATE FUNCTION public.todo_email_mark(p_user_id uuid, p_kind text, p_period_key text, p_status text, p_item_count integer,
  p_tip text DEFAULT NULL)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  INSERT INTO todo_email_log (user_id, kind, period_key, status, item_count, tip)
  VALUES (p_user_id, p_kind, p_period_key, p_status, COALESCE(p_item_count, 0), left(p_tip, 40))
  ON CONFLICT (user_id, kind, period_key) DO NOTHING
  RETURNING true;
$function$;
REVOKE ALL ON FUNCTION public.todo_email_mark(uuid, text, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.todo_email_mark(uuid, text, text, text, integer, text) TO service_role;
