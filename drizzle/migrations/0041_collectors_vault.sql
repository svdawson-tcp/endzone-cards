-- =====================================================================
-- EndZone 0041 — The Collector's Vault, Phase 1 (Scott approved 3 Dec 2026)
-- Shoppers save cards to their "PC" on cssportscards.com. After 3 saves they register (email only, magic
-- link) and get The Collector's Vault: in-stock cards matching what they chase, close matches, their saved
-- cards, and an email digest of new matches. /sell shows "Wanted Now", built from Colton's items, collector
-- demand (2+ collectors per player) and, until there is demand, his Most Wanted top targets.
--
-- Rules:
--  * Collectors are NOT Supabase Auth users (EndZone's login stays Colton/mentor only). They sign in with an
--    emailed one-time link; sessions are random tokens, stored only as sha256 hashes.
--  * Every table here is service-role only (RLS on, no policies). The site goes through the vault edge
--    function, which calls the web_vault_* functions below. EndZone reads summaries through owner-only RPCs.
--  * A sign-up request can't change an existing collector: its criteria and saves wait in the login token
--    and apply only when the emailed link is opened.
--  * Matching reads get_shop_cards(), so only cards that are listed on the website ever match.
--  * Wanted Now never reveals who a collector is: counts only, and only when 2+ collectors want a player.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------
CREATE TABLE public.web_collectors (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email               text NOT NULL CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 200
                                           AND email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  name                text CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 60),
  spend_ceiling       numeric(12,2) CHECK (spend_ceiling IS NULL OR spend_ceiling > 0),
  digest              text NOT NULL DEFAULT '2d' CHECK (digest IN ('2d', 'weekly', 'off')),
  digest_consent_at   timestamptz,
  digest_last_sent_at timestamptz,
  verified_at         timestamptz,
  unsub_token         text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz,
  UNIQUE (owner_user_id, email)
);

CREATE TABLE public.web_collector_tokens (
  token_hash   text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  collector_id uuid NOT NULL REFERENCES public.web_collectors(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('login', 'session')),
  payload      jsonb,
  ip_hash      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);
CREATE INDEX web_collector_tokens_collector ON public.web_collector_tokens (collector_id, kind, created_at);
CREATE INDEX web_collector_tokens_ip ON public.web_collector_tokens (ip_hash, created_at) WHERE kind = 'login';

CREATE TABLE public.web_pc_saves (
  collector_id uuid NOT NULL REFERENCES public.web_collectors(id) ON DELETE CASCADE,
  card_id      uuid NOT NULL REFERENCES public.show_cards(id) ON DELETE CASCADE,
  saved_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collector_id, card_id)
);
CREATE INDEX web_pc_saves_card ON public.web_pc_saves (card_id);

CREATE TABLE public.web_pc_criteria (
  id           bigserial PRIMARY KEY,
  collector_id uuid NOT NULL REFERENCES public.web_collectors(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('player', 'set', 'flag')),
  value        text NOT NULL CHECK (char_length(value) BETWEEN 1 AND 60),
  value_key    text NOT NULL CHECK (char_length(value_key) BETWEEN 1 AND 60),
  CONSTRAINT web_pc_criteria_flag CHECK (kind <> 'flag' OR value IN ('rookie', 'numbered', 'auto', 'graded')),
  UNIQUE (collector_id, kind, value_key)
);
CREATE INDEX web_pc_criteria_player ON public.web_pc_criteria (kind, value_key);

-- Cards already shown to a collector (in the Vault when they joined or changed criteria, or in a digest).
CREATE TABLE public.web_pc_alerted (
  collector_id uuid NOT NULL REFERENCES public.web_collectors(id) ON DELETE CASCADE,
  card_id      uuid NOT NULL REFERENCES public.show_cards(id) ON DELETE CASCADE,
  how          text NOT NULL CHECK (how IN ('seen', 'digest')),
  at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collector_id, card_id)
);

-- Measurement for the assumption tracker (PC scope §8).
CREATE TABLE public.web_vault_events (
  id           bigserial PRIMARY KEY,
  event        text NOT NULL CHECK (event IN ('pc_add', 'pc_remove', 'prompt_shown', 'prompt_dismissed', 'link_sent',
                                              'registered', 'signed_in', 'vault_view', 'criteria_changed',
                                              'digest_sent', 'digest_click', 'unsubscribed', 'wanted_click')),
  collector_id uuid REFERENCES public.web_collectors(id) ON DELETE SET NULL,
  anon_id      text CHECK (anon_id IS NULL OR anon_id ~ '^[A-Za-z0-9_-]{8,40}$'),
  card_id      uuid,
  detail       text CHECK (detail IS NULL OR char_length(detail) <= 120),
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX web_vault_events_event_at ON public.web_vault_events (event, at);

ALTER TABLE public.web_collectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.web_collector_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.web_pc_saves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.web_pc_criteria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.web_pc_alerted ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.web_vault_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.web_collectors, public.web_collector_tokens, public.web_pc_saves, public.web_pc_criteria,
  public.web_pc_alerted, public.web_vault_events FROM anon, authenticated;
GRANT ALL ON public.web_collectors, public.web_collector_tokens, public.web_pc_saves, public.web_pc_criteria,
  public.web_pc_alerted, public.web_vault_events TO service_role;
GRANT USAGE ON SEQUENCE public.web_pc_criteria_id_seq, public.web_vault_events_id_seq TO service_role;

-- ---------------------------------------------------------------------
-- 2. CARD ATTRIBUTES + MATCHING
-- ---------------------------------------------------------------------
-- Colton often names bin cards "CeeDee Lamb Lot" or "Brian Thomas Jr. Parallel RC Lot". Matching uses the
-- player's name without those trailing words and without Jr./II/III, so all of these find "CeeDee Lamb".
CREATE FUNCTION public.web_pc_player_key(p text) RETURNS text
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT btrim(regexp_replace(regexp_replace(regexp_replace(' ' || web_name_key(p) || ' ',
           '(\s(lot|lots|parallel|parallels|rc|rcs|rookie|rookies|auto|autos|insert|inserts))+\s*$', ' '),
           '\s(jr|sr|ii|iii|iv)(?=\s)', ' ', 'g'), '\s+', ' ', 'g'));
$$;
-- The same name for showing (keeps Jr./II and the original spelling).
CREATE FUNCTION public.web_pc_player_display(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT btrim(regexp_replace(btrim(p), '(\s+(lot|lots|parallel|parallels|rc|rcs|rookie|rookies|auto|autos|insert|inserts)\.?)+\s*$', '', 'i'));
$$;

CREATE FUNCTION public.web_pc_cards()
RETURNS TABLE(id uuid, player_key text, set_key text, rookie boolean, numbered boolean, auto boolean,
              graded boolean, price numeric, listed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT c.id, web_pc_player_key(c.player_name), nullif(web_name_key(coalesce(c.set_name, c.brand)), ''),
         c.rookie, c.serial_number IS NOT NULL, c.autograph,
         coalesce(c.condition ~* '^(PSA|BGS|BVG|SGC|CGC|TAG|HGA|CSG|ISA)\M', false), c.price, c.listed_at
  FROM get_shop_cards() c;
$$;

-- Listed cards for one of the collector's players: reasons = the criteria a card misses (empty = a match).
CREATE FUNCTION public.web_pc_candidates(p_collector uuid)
RETURNS TABLE(card_id uuid, reasons text[], listed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH cr AS (SELECT kind, value_key FROM web_pc_criteria WHERE collector_id = p_collector),
       col AS (SELECT spend_ceiling FROM web_collectors WHERE id = p_collector)
  SELECT c.id,
         array_remove(ARRAY[
           CASE WHEN EXISTS (SELECT 1 FROM cr WHERE kind = 'flag' AND value_key = 'rookie') AND NOT c.rookie THEN 'not a rookie' END,
           CASE WHEN EXISTS (SELECT 1 FROM cr WHERE kind = 'flag' AND value_key = 'numbered') AND NOT c.numbered THEN 'not numbered' END,
           CASE WHEN EXISTS (SELECT 1 FROM cr WHERE kind = 'flag' AND value_key = 'auto') AND NOT c.auto THEN 'no auto' END,
           CASE WHEN EXISTS (SELECT 1 FROM cr WHERE kind = 'flag' AND value_key = 'graded') AND NOT c.graded THEN 'not graded' END,
           CASE WHEN EXISTS (SELECT 1 FROM cr WHERE kind = 'set')
                 AND NOT EXISTS (SELECT 1 FROM cr WHERE kind = 'set' AND value_key = c.set_key) THEN 'a different set' END,
           CASE WHEN col.spend_ceiling IS NOT NULL AND c.price > col.spend_ceiling THEN 'over your price' END
         ], NULL),
         c.listed_at
  FROM web_pc_cards() c CROSS JOIN col
  WHERE c.player_key IN (SELECT value_key FROM cr WHERE kind = 'player');
$$;

-- Starting criteria from the cards a shopper saved (players checked; a flag or set checked when it's on at
-- least half of the saved cards, sets need 2+). Unlisted cards are ignored.
CREATE FUNCTION public.web_pc_suggest(p_cards uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH s AS (SELECT c.* FROM get_shop_cards() c WHERE c.id = ANY (p_cards[1:25])),
       n AS (SELECT count(*) AS n FROM s),
       f AS (SELECT * FROM (VALUES
               ('rookie',   (SELECT count(*) FROM s WHERE rookie), 1),
               ('numbered', (SELECT count(*) FROM s WHERE serial_number IS NOT NULL), 2),
               ('auto',     (SELECT count(*) FROM s WHERE autograph), 3),
               ('graded',   (SELECT count(*) FROM s WHERE coalesce(condition ~* '^(PSA|BGS|BVG|SGC|CGC|TAG|HGA|CSG|ISA)\M', false)), 4)
             ) v(flag, cnt, ord))
  SELECT jsonb_build_object(
    'players', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'checked', true) ORDER BY cnt DESC, name), '[]'::jsonb)
                FROM (SELECT min(web_pc_player_display(player_name)) AS name, count(*) AS cnt FROM s
                      GROUP BY web_pc_player_key(player_name) ORDER BY 2 DESC, 1 LIMIT 6) p),
    'flags', (SELECT jsonb_agg(jsonb_build_object('flag', flag, 'checked', cnt > 0 AND cnt * 2 >= n.n) ORDER BY ord) FROM f, n),
    'sets', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'checked', cnt >= 2) ORDER BY cnt DESC, name), '[]'::jsonb)
             FROM (SELECT min(btrim(coalesce(set_name, brand))) AS name, count(*) AS cnt FROM s
                   WHERE coalesce(set_name, brand) IS NOT NULL
                   GROUP BY web_name_key(coalesce(set_name, brand)) ORDER BY 2 DESC, 1 LIMIT 6) t),
    'cards', (SELECT n FROM n));
$$;

-- ---------------------------------------------------------------------
-- 3. SIGN-UP, SIGN-IN, SESSIONS
-- ---------------------------------------------------------------------
CREATE FUNCTION public.web_vault_owner() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT owner_user_id FROM website_settings ORDER BY owner_user_id LIMIT 1;
$$;

-- Replace a collector's criteria from {"players":[], "sets":[], "flags":[], "ceiling": n|null}.
CREATE FUNCTION public.web_vault_apply_criteria(p_collector uuid, p jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_players int;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'BAD_CRITERIA'; END IF;
  DELETE FROM web_pc_criteria WHERE collector_id = p_collector;
  INSERT INTO web_pc_criteria (collector_id, kind, value, value_key)
  SELECT p_collector, 'player', min(v), k FROM (
    SELECT btrim(regexp_replace(x, '\s+', ' ', 'g')) AS v, web_pc_player_key(x) AS k
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p->'players') = 'array' THEN p->'players' ELSE '[]' END) x
  ) q WHERE char_length(v) BETWEEN 1 AND 60 AND char_length(k) BETWEEN 1 AND 60
  GROUP BY k ORDER BY min(v) LIMIT 12;
  GET DIAGNOSTICS v_players = ROW_COUNT;
  IF v_players = 0 THEN RAISE EXCEPTION 'NEED_A_PLAYER'; END IF;
  INSERT INTO web_pc_criteria (collector_id, kind, value, value_key)
  SELECT p_collector, 'set', min(v), k FROM (
    SELECT btrim(regexp_replace(x, '\s+', ' ', 'g')) AS v, web_name_key(x) AS k
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p->'sets') = 'array' THEN p->'sets' ELSE '[]' END) x
  ) q WHERE char_length(v) BETWEEN 1 AND 60 AND char_length(k) BETWEEN 1 AND 60
  GROUP BY k ORDER BY min(v) LIMIT 8;
  INSERT INTO web_pc_criteria (collector_id, kind, value, value_key)
  SELECT DISTINCT p_collector, 'flag', x, x
  FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p->'flags') = 'array' THEN p->'flags' ELSE '[]' END) x
  WHERE x IN ('rookie', 'numbered', 'auto', 'graded');
  UPDATE web_collectors SET spend_ceiling =
    CASE WHEN jsonb_typeof(p->'ceiling') = 'number' AND (p->>'ceiling')::numeric BETWEEN 1 AND 100000
         THEN round((p->>'ceiling')::numeric, 2) END
  WHERE id = p_collector;
  -- What's in stock now is visible in the Vault already; digests are for cards listed from here on.
  INSERT INTO web_pc_alerted (collector_id, card_id, how)
  SELECT p_collector, card_id, 'seen' FROM web_pc_candidates(p_collector) WHERE cardinality(reasons) = 0
  ON CONFLICT DO NOTHING;
END; $$;

-- Sign-up / sign-in request: find or create the collector and store a 30-minute one-time link.
-- p_payload (optional) = {"name", "criteria", "saves":[card ids], "digest"} applied when the link is opened.
CREATE FUNCTION public.web_vault_request_link(p_email text, p_token_hash text, p_payload jsonb, p_ip_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, ''))); v_owner uuid := web_vault_owner(); v_id uuid; v_new boolean := false;
BEGIN
  IF v_owner IS NULL THEN RAISE EXCEPTION 'NOT_SET_UP'; END IF;
  IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR char_length(v_email) > 200 THEN RAISE EXCEPTION 'BAD_EMAIL'; END IF;
  IF p_ip_hash IS NOT NULL AND (SELECT count(*) FROM web_collector_tokens
      WHERE kind = 'login' AND ip_hash = p_ip_hash AND created_at > now() - interval '1 day') >= 20 THEN
    RAISE EXCEPTION 'TOO_MANY';
  END IF;
  DELETE FROM web_collector_tokens WHERE expires_at < now() - interval '7 days';
  PERFORM pg_advisory_xact_lock(hashtext('web_collectors:' || v_email));
  SELECT id INTO v_id FROM web_collectors WHERE owner_user_id = v_owner AND email = v_email;
  IF v_id IS NULL THEN
    INSERT INTO web_collectors (owner_user_id, email) VALUES (v_owner, v_email) RETURNING id INTO v_id;
    v_new := true;
  ELSIF (SELECT count(*) FROM web_collector_tokens
         WHERE collector_id = v_id AND kind = 'login' AND created_at > now() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'TOO_MANY';
  END IF;
  INSERT INTO web_collector_tokens (token_hash, collector_id, kind, payload, ip_hash, expires_at)
  VALUES (p_token_hash, v_id, 'login',
          CASE WHEN jsonb_typeof(p_payload) = 'object' THEN p_payload END, p_ip_hash, now() + interval '30 minutes');
  INSERT INTO web_vault_events (event, collector_id) VALUES ('link_sent', v_id);
  RETURN jsonb_build_object('collector_id', v_id, 'new', v_new,
                            'verified', (SELECT verified_at IS NOT NULL FROM web_collectors WHERE id = v_id));
END; $$;

-- Open the emailed link: one use, 30 minutes. Applies the waiting sign-up details, starts a 120-day session.
CREATE FUNCTION public.web_vault_verify(p_token_hash text, p_session_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE t web_collector_tokens%ROWTYPE; v_first boolean; v_p jsonb;
BEGIN
  SELECT * INTO t FROM web_collector_tokens WHERE token_hash = p_token_hash AND kind = 'login' FOR UPDATE;
  IF NOT FOUND OR t.used_at IS NOT NULL THEN RAISE EXCEPTION 'LINK_INVALID'; END IF;
  IF t.expires_at < now() THEN RAISE EXCEPTION 'LINK_EXPIRED'; END IF;
  UPDATE web_collector_tokens SET used_at = now() WHERE token_hash = p_token_hash;
  SELECT verified_at IS NULL INTO v_first FROM web_collectors WHERE id = t.collector_id;
  UPDATE web_collectors SET verified_at = coalesce(verified_at, now()), last_seen_at = now() WHERE id = t.collector_id;
  v_p := t.payload;
  IF v_p IS NOT NULL THEN
    IF jsonb_typeof(v_p->'name') = 'string' AND char_length(btrim(v_p->>'name')) BETWEEN 1 AND 60 THEN
      UPDATE web_collectors SET name = btrim(v_p->>'name') WHERE id = t.collector_id;
    END IF;
    IF jsonb_typeof(v_p->'saves') = 'array' THEN
      INSERT INTO web_pc_saves (collector_id, card_id)
      SELECT t.collector_id, c.id FROM show_cards c
      WHERE c.id IN (SELECT x::uuid FROM jsonb_array_elements_text(v_p->'saves') x
                     WHERE x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' LIMIT 50)
        AND c.user_id = (SELECT owner_user_id FROM web_collectors WHERE id = t.collector_id)
      ON CONFLICT DO NOTHING;
    END IF;
    IF jsonb_typeof(v_p->'digest') = 'string' AND v_p->>'digest' IN ('2d', 'weekly', 'off') THEN
      UPDATE web_collectors SET digest = v_p->>'digest',
        digest_consent_at = CASE WHEN v_p->>'digest' <> 'off' THEN now() ELSE digest_consent_at END
      WHERE id = t.collector_id;
    END IF;
    IF jsonb_typeof(v_p->'criteria') = 'object' THEN
      BEGIN
        PERFORM web_vault_apply_criteria(t.collector_id, v_p->'criteria');
      EXCEPTION WHEN raise_exception THEN NULL;  -- bad criteria never block signing in; they can edit them in the Vault
      END;
    END IF;
  END IF;
  INSERT INTO web_collector_tokens (token_hash, collector_id, kind, expires_at)
  VALUES (p_session_hash, t.collector_id, 'session', now() + interval '120 days');
  INSERT INTO web_vault_events (event, collector_id) VALUES (CASE WHEN v_first THEN 'registered' ELSE 'signed_in' END, t.collector_id);
  RETURN t.collector_id;
END; $$;

CREATE FUNCTION public.web_vault_session(p_session_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT collector_id INTO v_id FROM web_collector_tokens
  WHERE token_hash = p_session_hash AND kind = 'session' AND expires_at > now();
  IF v_id IS NULL THEN RAISE EXCEPTION 'SESSION_INVALID'; END IF;
  UPDATE web_collectors SET last_seen_at = now() WHERE id = v_id AND (last_seen_at IS NULL OR last_seen_at < now() - interval '10 minutes');
  RETURN v_id;
END; $$;

CREATE FUNCTION public.web_vault_signout(p_session_hash text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  DELETE FROM web_collector_tokens WHERE token_hash = p_session_hash AND kind = 'session';
$$;

-- ---------------------------------------------------------------------
-- 4. THE VAULT
-- ---------------------------------------------------------------------
CREATE FUNCTION public.web_vault_get(p_collector uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH cand AS (SELECT * FROM web_pc_candidates(p_collector)),
       shop AS (SELECT * FROM get_shop_cards()),
       card_json AS (
         SELECT s.id, jsonb_build_object('id', s.id, 'player_name', s.player_name, 'year', s.year, 'brand', s.brand,
                  'set_name', s.set_name, 'card_number', s.card_number, 'condition', s.condition, 'sport', s.sport,
                  'team', s.team, 'price', s.price, 'photo_front_url', s.photo_front_url, 'listed_at', s.listed_at,
                  'offers_open', s.offers_open, 'rookie', s.rookie, 'autograph', s.autograph, 'parallel', s.parallel,
                  'serial_number', s.serial_number, 'in_bin', s.in_bin) AS j
         FROM shop s)
  SELECT jsonb_build_object(
    'collector', (SELECT jsonb_build_object('email', email, 'name', name, 'ceiling', spend_ceiling, 'digest', digest,
                                            'since', verified_at)
                  FROM web_collectors WHERE id = p_collector),
    'criteria', jsonb_build_object(
      'players', (SELECT coalesce(jsonb_agg(value ORDER BY value), '[]'::jsonb) FROM web_pc_criteria WHERE collector_id = p_collector AND kind = 'player'),
      'sets',    (SELECT coalesce(jsonb_agg(value ORDER BY value), '[]'::jsonb) FROM web_pc_criteria WHERE collector_id = p_collector AND kind = 'set'),
      'flags',   (SELECT coalesce(jsonb_agg(value ORDER BY value), '[]'::jsonb) FROM web_pc_criteria WHERE collector_id = p_collector AND kind = 'flag')),
    'matches', (SELECT coalesce(jsonb_agg(cj.j || jsonb_build_object('new', c.listed_at > now() - interval '7 days')
                                          ORDER BY c.listed_at DESC NULLS LAST), '[]'::jsonb)
                FROM (SELECT * FROM cand WHERE cardinality(reasons) = 0 ORDER BY listed_at DESC NULLS LAST LIMIT 60) c
                JOIN card_json cj ON cj.id = c.card_id),
    'close', (SELECT coalesce(jsonb_agg(cj.j || jsonb_build_object('why', c.reasons[1]) ORDER BY c.listed_at DESC NULLS LAST), '[]'::jsonb)
              FROM (SELECT * FROM cand WHERE cardinality(reasons) = 1 ORDER BY listed_at DESC NULLS LAST LIMIT 12) c
              JOIN card_json cj ON cj.id = c.card_id),
    'saves', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id', sc.id, 'player_name', btrim(sc.player_name), 'year', nullif(btrim(sc.year), ''),
                'set_name', nullif(btrim(sc.card_details->>'set'), ''), 'price', sc.asking_price,
                'photo_front_url', CASE WHEN sc.photo_front_url LIKE '%/storage/v1/object/public/show_cards/%' THEN sc.photo_front_url END,
                'available', EXISTS (SELECT 1 FROM shop WHERE shop.id = sc.id),
                'sold', sc.status = 'sold') ORDER BY ps.saved_at DESC), '[]'::jsonb)
              FROM web_pc_saves ps JOIN show_cards sc ON sc.id = ps.card_id
              WHERE ps.collector_id = p_collector));
$$;

CREATE FUNCTION public.web_vault_save(p_collector uuid, p_card uuid, p_on boolean)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_on THEN
    IF NOT EXISTS (SELECT 1 FROM show_cards c JOIN web_collectors w ON w.owner_user_id = c.user_id
                   WHERE c.id = p_card AND w.id = p_collector) THEN RAISE EXCEPTION 'CARD_NOT_FOUND'; END IF;
    IF (SELECT count(*) FROM web_pc_saves WHERE collector_id = p_collector) >= 200 THEN RAISE EXCEPTION 'PC_FULL'; END IF;
    INSERT INTO web_pc_saves (collector_id, card_id) VALUES (p_collector, p_card) ON CONFLICT DO NOTHING;
    INSERT INTO web_vault_events (event, collector_id, card_id) VALUES ('pc_add', p_collector, p_card);
  ELSE
    DELETE FROM web_pc_saves WHERE collector_id = p_collector AND card_id = p_card;
    INSERT INTO web_vault_events (event, collector_id, card_id) VALUES ('pc_remove', p_collector, p_card);
  END IF;
  RETURN (SELECT count(*) FROM web_pc_saves WHERE collector_id = p_collector);
END; $$;

CREATE FUNCTION public.web_vault_update(p_collector uuid, p jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF jsonb_typeof(p->'criteria') = 'object' THEN
    PERFORM web_vault_apply_criteria(p_collector, p->'criteria');
    INSERT INTO web_vault_events (event, collector_id) VALUES ('criteria_changed', p_collector);
  END IF;
  IF jsonb_typeof(p->'digest') = 'string' AND p->>'digest' IN ('2d', 'weekly', 'off') THEN
    UPDATE web_collectors SET digest = p->>'digest',
      digest_consent_at = CASE WHEN p->>'digest' <> 'off' THEN coalesce(digest_consent_at, now()) ELSE digest_consent_at END
    WHERE id = p_collector;
  END IF;
  IF p ? 'name' THEN
    UPDATE web_collectors SET name = CASE WHEN jsonb_typeof(p->'name') = 'string' AND char_length(btrim(p->>'name')) BETWEEN 1 AND 60
                                          THEN btrim(p->>'name') END
    WHERE id = p_collector;
  END IF;
END; $$;

-- One-click unsubscribe from a digest email (no sign-in). Returns the email so the page can confirm it.
CREATE FUNCTION public.web_vault_unsubscribe(p_unsub text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid; v_email text;
BEGIN
  UPDATE web_collectors SET digest = 'off' WHERE unsub_token = p_unsub RETURNING id, email INTO v_id, v_email;
  IF v_id IS NULL THEN RAISE EXCEPTION 'LINK_INVALID'; END IF;
  INSERT INTO web_vault_events (event, collector_id) VALUES ('unsubscribed', v_id);
  RETURN v_email;
END; $$;

-- Anonymous measurement events from the site (signed-in ones carry the collector). Capped per anon id.
CREATE FUNCTION public.web_vault_event(p_event text, p_collector uuid, p_anon text, p_card uuid, p_detail text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_event NOT IN ('pc_add', 'pc_remove', 'prompt_shown', 'prompt_dismissed', 'vault_view', 'digest_click', 'wanted_click') THEN
    RAISE EXCEPTION 'BAD_EVENT';
  END IF;
  IF p_collector IS NULL AND (p_anon IS NULL OR (SELECT count(*) FROM web_vault_events
      WHERE anon_id = p_anon AND at > now() - interval '1 day') >= 300) THEN
    RETURN;
  END IF;
  INSERT INTO web_vault_events (event, collector_id, anon_id, card_id, detail)
  VALUES (p_event, p_collector, CASE WHEN p_collector IS NULL THEN p_anon END, p_card, left(p_detail, 120));
END; $$;

-- ---------------------------------------------------------------------
-- 5. DIGEST (vault-digest function, hourly; sends only 9am–9pm Eastern)
-- ---------------------------------------------------------------------
CREATE FUNCTION public.web_vault_digest_due()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(jsonb_agg(d), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('collector_id', w.id, 'email', w.email, 'name', w.name, 'unsub', w.unsub_token,
             'cards', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'player_name', s.player_name, 'year', s.year,
                                 'brand', s.brand, 'set_name', s.set_name, 'parallel', s.parallel, 'card_number', s.card_number,
                                 'price', s.price, 'photo_front_url', s.photo_front_url, 'rookie', s.rookie,
                                 'serial_number', s.serial_number, 'condition', s.condition) ORDER BY s.listed_at DESC)
                       FROM (SELECT c.card_id FROM web_pc_candidates(w.id) c
                             WHERE cardinality(c.reasons) = 0
                               AND NOT EXISTS (SELECT 1 FROM web_pc_alerted a WHERE a.collector_id = w.id AND a.card_id = c.card_id)
                             LIMIT 12) n
                       JOIN get_shop_cards() s ON s.id = n.card_id)) AS d
    FROM web_collectors w
    WHERE w.verified_at IS NOT NULL AND w.digest <> 'off' AND w.digest_consent_at IS NOT NULL
      AND extract(hour FROM now() AT TIME ZONE 'America/New_York') BETWEEN 9 AND 20
      AND (w.digest_last_sent_at IS NULL OR w.digest_last_sent_at <
           now() - CASE w.digest WHEN 'weekly' THEN interval '7 days' ELSE interval '2 days' END + interval '30 minutes')
    ORDER BY w.digest_last_sent_at NULLS FIRST
    LIMIT 200
  ) q WHERE (d->'cards') IS NOT NULL AND jsonb_typeof(d->'cards') = 'array';
$$;

CREATE FUNCTION public.web_vault_digest_mark(p_collector uuid, p_cards uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO web_pc_alerted (collector_id, card_id, how)
  SELECT p_collector, x, 'digest' FROM unnest(p_cards) x ON CONFLICT DO NOTHING;
  UPDATE web_collectors SET digest_last_sent_at = now() WHERE id = p_collector;
  INSERT INTO web_vault_events (event, collector_id, detail) VALUES ('digest_sent', p_collector, cardinality(p_cards)::text || ' cards');
END; $$;

CREATE FUNCTION public.web_vault_digest_tick() RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT net.http_post(url := 'https://dtfizpxtpsmqqzpactdh.supabase.co/functions/v1/vault-digest',
    body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 60000);
$$;
-- Scheduled after deploy: SELECT cron.schedule('vault-digest', '47 * * * *', 'select public.web_vault_digest_tick()');

-- ---------------------------------------------------------------------
-- 6. WANTED NOW (/sell). Replaces "On the Hunt": its items (website_hunt) become Wanted Now items; a photo is
--    now optional, and an item can name a player so collector demand attaches to it.
-- ---------------------------------------------------------------------
ALTER TABLE public.website_hunt ALTER COLUMN photo_url DROP NOT NULL;
ALTER TABLE public.website_hunt ADD COLUMN player_name text
  CHECK (player_name IS NULL OR char_length(btrim(player_name)) BETWEEN 1 AND 60);

CREATE FUNCTION public.get_wanted_now()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH owner AS (SELECT web_vault_owner() AS id),
       demand AS (
         SELECT cr.value_key AS k, min(cr.value) AS name, count(DISTINCT cr.collector_id) AS n
         FROM web_pc_criteria cr JOIN web_collectors w ON w.id = cr.collector_id
         WHERE cr.kind = 'player' AND w.verified_at IS NOT NULL AND w.owner_user_id = (SELECT id FROM owner)
         GROUP BY cr.value_key),
       -- the most-chosen flags among a player's collectors, for an automatic item's detail line
       demand_flags AS (
         SELECT d.k, string_agg(CASE f.value WHEN 'rookie' THEN 'Rookies' WHEN 'numbered' THEN 'Numbered'
                                              WHEN 'auto' THEN 'Autos' WHEN 'graded' THEN 'Graded' END, ' · '
                                ORDER BY f.cnt DESC, f.value) AS detail
         FROM demand d
         JOIN LATERAL (SELECT fl.value, count(*) AS cnt FROM web_pc_criteria pl
                       JOIN web_pc_criteria fl ON fl.collector_id = pl.collector_id AND fl.kind = 'flag'
                       WHERE pl.kind = 'player' AND pl.value_key = d.k
                       GROUP BY fl.value HAVING count(*) * 2 >= d.n) f ON true
         GROUP BY d.k),
       items AS (
         SELECT 1 AS grp, h.sort_order AS ord, h.created_at AS t, h.title, h.note AS detail, h.pay_up_to,
                h.photo_url AS photo, web_pc_player_key(coalesce(h.player_name, h.title)) AS k, h.title AS prefill
         FROM website_hunt h WHERE h.visible AND h.user_id = (SELECT id FROM owner)
         UNION ALL
         SELECT 2, -d.n::int, now(), d.name, coalesce(df.detail, 'Any of their cards'), NULL, NULL, d.k, d.name
         FROM demand d LEFT JOIN demand_flags df ON df.k = d.k
         WHERE d.n >= 2
         UNION ALL
         SELECT 3, w.top_rank, w.created_at, btrim(w.player_name), w.stamp, NULL, NULL,
                web_pc_player_key(w.player_name), btrim(w.player_name)
         FROM website_wanted w WHERE w.top_rank IS NOT NULL AND w.user_id = (SELECT id FROM owner)),
       picked AS (
         SELECT DISTINCT ON (i.k) i.* FROM items i ORDER BY i.k, i.grp, i.ord, i.t)
  SELECT coalesce(jsonb_agg(jsonb_build_object('title', p.title, 'detail', p.detail, 'pay_up_to', p.pay_up_to,
                                               'photo', p.photo, 'prefill', p.prefill,
                                               'waiting', CASE WHEN d.n >= 2 THEN d.n END)
                            ORDER BY p.grp, p.ord, p.t), '[]'::jsonb)
  FROM (SELECT * FROM picked ORDER BY grp, ord, t LIMIT 12) p
  LEFT JOIN demand d ON d.k = p.k;
$$;

-- ---------------------------------------------------------------------
-- 7. ENDZONE: owner/mentor summary (Website screen)
-- ---------------------------------------------------------------------
CREATE FUNCTION public.get_vault_summary()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_owner uuid := web_vault_owner();
BEGIN
  IF auth.uid() IS NULL OR NOT (auth.uid() = v_owner OR has_mentor_access(v_owner)) THEN RAISE EXCEPTION 'NOT_OWNER'; END IF;
  RETURN jsonb_build_object(
    'members', (SELECT count(*) FROM web_collectors WHERE owner_user_id = v_owner AND verified_at IS NOT NULL),
    'members_30d', (SELECT count(*) FROM web_collectors WHERE owner_user_id = v_owner AND verified_at > now() - interval '30 days'),
    'pending', (SELECT count(*) FROM web_collectors WHERE owner_user_id = v_owner AND verified_at IS NULL),
    'digest_on', (SELECT count(*) FROM web_collectors WHERE owner_user_id = v_owner AND verified_at IS NOT NULL AND digest <> 'off'),
    'saves_30d', (SELECT count(*) FROM web_vault_events WHERE event = 'pc_add' AND at > now() - interval '30 days'),
    'prompts_30d', (SELECT count(*) FROM web_vault_events WHERE event = 'prompt_shown' AND at > now() - interval '30 days'),
    'digests_30d', (SELECT count(*) FROM web_vault_events WHERE event = 'digest_sent' AND at > now() - interval '30 days'),
    'wanted_clicks_30d', (SELECT count(*) FROM web_vault_events WHERE event = 'wanted_click' AND at > now() - interval '30 days'),
    'top_players', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'collectors', n) ORDER BY n DESC, name), '[]'::jsonb)
                    FROM (SELECT min(cr.value) AS name, count(DISTINCT cr.collector_id) AS n
                          FROM web_pc_criteria cr JOIN web_collectors w ON w.id = cr.collector_id
                          WHERE cr.kind = 'player' AND w.verified_at IS NOT NULL AND w.owner_user_id = v_owner
                          GROUP BY cr.value_key ORDER BY 2 DESC, 1 LIMIT 15) t));
END; $$;

-- ---------------------------------------------------------------------
-- 8. GRANTS: the site reaches the web_vault_* functions only through the vault edge function (service role).
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.web_pc_player_key(text), public.web_pc_player_display(text), public.web_pc_cards(), public.web_pc_candidates(uuid), public.web_pc_suggest(uuid[]),
  public.web_vault_owner(), public.web_vault_apply_criteria(uuid, jsonb),
  public.web_vault_request_link(text, text, jsonb, text), public.web_vault_verify(text, text),
  public.web_vault_session(text), public.web_vault_signout(text), public.web_vault_get(uuid),
  public.web_vault_save(uuid, uuid, boolean), public.web_vault_update(uuid, jsonb), public.web_vault_unsubscribe(text),
  public.web_vault_event(text, uuid, text, uuid, text), public.web_vault_digest_due(),
  public.web_vault_digest_mark(uuid, uuid[]), public.web_vault_digest_tick(),
  public.get_wanted_now(), public.get_vault_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_pc_player_key(text), public.web_pc_player_display(text), public.web_pc_cards(), public.web_pc_candidates(uuid), public.web_pc_suggest(uuid[]),
  public.web_vault_owner(), public.web_vault_apply_criteria(uuid, jsonb),
  public.web_vault_request_link(text, text, jsonb, text), public.web_vault_verify(text, text),
  public.web_vault_session(text), public.web_vault_signout(text), public.web_vault_get(uuid),
  public.web_vault_save(uuid, uuid, boolean), public.web_vault_update(uuid, jsonb), public.web_vault_unsubscribe(text),
  public.web_vault_event(text, uuid, text, uuid, text), public.web_vault_digest_due(),
  public.web_vault_digest_mark(uuid, uuid[]), public.web_vault_digest_tick() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_wanted_now() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_vault_summary() TO authenticated;
