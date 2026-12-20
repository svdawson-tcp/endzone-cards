-- =====================================================================
-- EndZone 0046 — Game Day prizes and play tracking (Dec 20 2026), step 1 of the Game Day launch
-- Plan: claude.ai/artifact/Kk6z4v3BUy4iNZPrBWrjjn (Scott approved Dec 20).
--
-- Prizes are one code per winner, locked to the winner's email, good for 14 days, one prize per email
-- per week (Monday to Sunday, Eastern) across all three games:
--   kind 'percent'   : 5% or 10% off cards, used in the cart's code box like CSTHANKS10 (web_check_discount /
--                      web_apply_discount). One code per order, as before.
--   kind 'free_card' : one Bargain Bin card free, up to $2 off it (a $2 card is free). Needs at least one
--                      other paid card in the order, so it never ships alone. It is applied by its own step
--                      (web_apply_game_free_card) after the bin deal, so it can sit in the same order as a
--                      % code (Scott, Dec 20).
-- Codes are issued only by the game functions (service role) through web_issue_game_prize. Nothing here is
-- visible to shoppers until a game hands out a code (step 2).
-- web_game_plays counts every game played, for the Game Day tracker in EndZone.
-- =====================================================================

CREATE TABLE public.web_game_prizes (
  code        text PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{3,20}$'),
  user_id     uuid NOT NULL,                       -- the shop owner (as web_discount_codes.user_id)
  email       text NOT NULL CHECK (email = lower(btrim(email))),
  game        text NOT NULL CHECK (game IN ('pickem', 'higher_lower', 'breakaway')),
  kind        text NOT NULL CHECK (kind IN ('percent', 'free_card')),
  percent     numeric(5,2) CHECK (percent IS NULL OR (percent > 0 AND percent <= 20)),
  won_at      timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  order_id    uuid REFERENCES public.web_orders(id),
  used_at     timestamptz,
  CHECK ((kind = 'percent') = (percent IS NOT NULL))
);
CREATE INDEX web_game_prizes_email ON public.web_game_prizes (email, won_at DESC);
ALTER TABLE public.web_game_prizes ENABLE ROW LEVEL SECURITY;   -- service role only

CREATE TABLE public.web_game_plays (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     uuid NOT NULL,
  game        text NOT NULL CHECK (game IN ('pickem', 'higher_lower', 'breakaway')),
  played_at   timestamptz NOT NULL DEFAULT now(),
  device      text,                                -- hashed device/network key, for daily limits
  outcome     text,                                -- e.g. 'streak 4', 'touchdown rookie', 'picks in'
  prize_code  text REFERENCES public.web_game_prizes(code)
);
CREATE INDEX web_game_plays_game_time ON public.web_game_plays (game, played_at DESC);
CREATE INDEX web_game_plays_device ON public.web_game_plays (device, played_at DESC);
ALTER TABLE public.web_game_plays ENABLE ROW LEVEL SECURITY;    -- service role only; EndZone reads through get_game_day_stats

ALTER TABLE public.web_orders ADD COLUMN prize_code text, ADD COLUMN prize_discount numeric(10,2) NOT NULL DEFAULT 0;
-- discount_code can now hold a shared code (web_discount_codes) or a game % prize (web_game_prizes),
-- so the foreign key to web_discount_codes alone goes; both functions check the code before storing it.
ALTER TABLE public.web_orders DROP CONSTRAINT web_orders_discount_code_fkey;
ALTER TABLE public.web_order_items ADD COLUMN prize_free boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------
-- Issue a prize (game functions only). One per email per Eastern week, all games together.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_issue_game_prize(p_user_id uuid, p_email text, p_game text, p_kind text,
                                                       p_percent numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, '')));
        v_week timestamptz := date_trunc('week', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York';
        v_code text; v_prev web_game_prizes; v_alpha text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; i int;
BEGIN
  IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR length(v_email) > 200 THEN RAISE EXCEPTION 'BAD_EMAIL'; END IF;
  IF p_kind = 'percent' AND p_percent NOT IN (5, 10) THEN RAISE EXCEPTION 'BAD_PRIZE'; END IF;
  IF p_kind NOT IN ('percent', 'free_card') THEN RAISE EXCEPTION 'BAD_PRIZE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('game_prize:' || v_email));
  SELECT * INTO v_prev FROM web_game_prizes WHERE email = v_email AND won_at >= v_week ORDER BY won_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('issued', false, 'reason', 'weekly_limit',
      'message', 'You already won a prize this week. Play again Monday for another.');
  END IF;
  LOOP
    v_code := 'GAME' || CASE WHEN p_kind = 'free_card' THEN 'BIN' ELSE p_percent::int::text END;
    FOR i IN 1..5 LOOP v_code := v_code || substr(v_alpha, 1 + floor(random() * length(v_alpha))::int, 1); END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM web_game_prizes WHERE code = v_code)
          AND NOT EXISTS (SELECT 1 FROM web_discount_codes WHERE code = v_code);
  END LOOP;
  INSERT INTO web_game_prizes (code, user_id, email, game, kind, percent, expires_at)
  VALUES (v_code, p_user_id, v_email, p_game, p_kind, CASE WHEN p_kind = 'percent' THEN p_percent END, now() + interval '14 days');
  RETURN jsonb_build_object('issued', true, 'code', v_code, 'kind', p_kind, 'percent', p_percent,
                            'expires_at', now() + interval '14 days');
END; $$;
REVOKE ALL ON FUNCTION public.web_issue_game_prize(uuid, text, text, text, numeric) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- Code check: the shared codes as before, then game prizes.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_check_discount(p_code text, p_email text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE c web_discount_codes; g web_game_prizes; v_email text := lower(btrim(coalesce(p_email, '')));
        v_code text := upper(btrim(coalesce(p_code, '')));
BEGIN
  SELECT * INTO c FROM web_discount_codes WHERE code = v_code AND active;
  IF NOT FOUND THEN
    SELECT * INTO g FROM web_game_prizes WHERE code = v_code;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'unknown',
        'message', 'That code isn''t valid. Check the spelling and try again.');
    END IF;
    IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR length(v_email) > 200 THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'email', 'message', 'Enter the email your prize was sent to.');
    END IF;
    IF g.email <> v_email THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'not_eligible',
        'message', 'This Game Day prize only works with the email it was sent to.');
    END IF;
    IF g.order_id IS NOT NULL THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'used', 'message', 'This Game Day prize was already used.');
    END IF;
    IF g.expires_at < now() THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'expired',
        'message', 'This Game Day prize expired. Play again for a new one.');
    END IF;
    RETURN jsonb_build_object('valid', true, 'code', g.code, 'percent', g.percent, 'kind', g.kind, 'game', true);
  END IF;
  IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR length(v_email) > 200 THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'email', 'message', 'Enter the email you ordered with.');
  END IF;
  IF c.kind = 'repeat' THEN
    IF NOT EXISTS (SELECT 1 FROM web_orders WHERE user_id = c.user_id AND status = 'paid'
                   AND lower(buyer_email) = v_email AND paid_at > now() - make_interval(days => c.window_days)) THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'not_eligible',
        'message', 'This code is for repeat customers: use the email from an order in the last '
                   || c.window_days || ' days.');
    END IF;
    IF EXISTS (SELECT 1 FROM web_orders WHERE user_id = c.user_id AND status = 'paid' AND discount_code = c.code
               AND lower(buyer_email) = v_email AND paid_at > now() - make_interval(days => c.window_days)) THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'used',
        'message', 'This code was already used with that email. Your next order gets a new card with a new chance.');
    END IF;
  ELSE -- welcome: first website order only
    IF EXISTS (SELECT 1 FROM web_orders WHERE user_id = c.user_id AND status = 'paid' AND lower(buyer_email) = v_email) THEN
      RETURN jsonb_build_object('valid', false, 'reason', 'not_eligible',
        'message', 'This code is for a first website order, and that email has ordered before.');
    END IF;
  END IF;
  RETURN jsonb_build_object('valid', true, 'code', c.code, 'percent', c.percent, 'kind', 'percent');
END; $function$;

-- ---------------------------------------------------------------------
-- % codes on the order (shared codes and game % prizes). Free-card prizes go through
-- web_apply_game_free_card instead, which runs first.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_apply_discount(p_order_id uuid, p_code text, p_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE o web_orders; chk jsonb; v_base numeric(10,2); v_total numeric(10,2); v_left numeric(10,2);
        v_share numeric(10,2); it record; n integer; i integer := 0; v_owner uuid;
BEGIN
  SELECT * INTO o FROM web_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.status <> 'pending' OR o.source <> 'cart' THEN RAISE EXCEPTION 'ORDER_NOT_PENDING'; END IF;
  chk := web_check_discount(p_code, p_email);
  IF NOT (chk->>'valid')::boolean THEN RETURN chk || jsonb_build_object('applied', false); END IF;
  IF chk->>'kind' = 'free_card' THEN
    RETURN jsonb_build_object('applied', false, 'valid', false,
      'message', 'That''s a free-card prize. Add it as your free card, not as a % code.');
  END IF;
  SELECT coalesce((SELECT user_id FROM web_discount_codes WHERE code = chk->>'code'),
                  (SELECT user_id FROM web_game_prizes WHERE code = chk->>'code')) INTO v_owner;
  IF v_owner IS DISTINCT FROM o.user_id THEN
    RETURN jsonb_build_object('applied', false, 'valid', false, 'message', 'That code isn''t valid.');
  END IF;
  IF o.prize_code IS NOT NULL AND lower(btrim(p_email)) <> lower(btrim(coalesce(o.buyer_email, ''))) THEN
    RETURN jsonb_build_object('applied', false, 'valid', false,
      'message', 'Use the same email for your code and your free card.');
  END IF;

  SELECT coalesce(sum(price), 0), count(*) INTO v_base, n
  FROM web_order_items WHERE order_id = o.id AND NOT deal_free AND NOT prize_free AND offer_id IS NULL;
  IF n = 0 THEN
    RETURN jsonb_build_object('applied', false, 'valid', false,
      'message', 'Codes don''t apply to offer prices. Add a card at its listed price to use your code.');
  END IF;
  v_total := round(v_base * (chk->>'percent')::numeric / 100, 2);
  v_left := v_total;
  FOR it IN SELECT id, price FROM web_order_items
            WHERE order_id = o.id AND NOT deal_free AND NOT prize_free AND offer_id IS NULL
            ORDER BY price, id LOOP
    i := i + 1;
    v_share := CASE WHEN i = n THEN v_left
                    ELSE coalesce(round(v_total * it.price / nullif(v_base, 0), 2), 0) END;
    v_share := least(v_share, it.price);
    v_left := v_left - v_share;
    UPDATE web_order_items SET discount = v_share WHERE id = it.id;
  END LOOP;
  UPDATE web_orders
  SET discount_code = chk->>'code', discount = deal_discount + prize_discount + v_total,
      total = subtotal - deal_discount - prize_discount - v_total + shipping, buyer_email = lower(btrim(p_email))
  WHERE id = o.id;
  RETURN jsonb_build_object('applied', true, 'code', chk->>'code', 'percent', (chk->>'percent')::numeric,
                            'discount', v_total);
END; $function$;

-- ---------------------------------------------------------------------
-- Free-card prize on the order: the cheapest Bargain Bin card not already free, up to $2 off.
-- Runs after the bin deal and before any % code.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_apply_game_free_card(p_order_id uuid, p_code text, p_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o web_orders; chk jsonb; v_item record; v_off numeric(10,2); v_paid integer;
BEGIN
  SELECT * INTO o FROM web_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.status <> 'pending' OR o.source <> 'cart' THEN RAISE EXCEPTION 'ORDER_NOT_PENDING'; END IF;
  IF o.discount_code IS NOT NULL THEN RAISE EXCEPTION 'FREE_CARD_AFTER_CODE'; END IF;
  chk := web_check_discount(p_code, p_email);
  IF NOT (chk->>'valid')::boolean THEN RETURN chk || jsonb_build_object('applied', false); END IF;
  IF chk->>'kind' IS DISTINCT FROM 'free_card' THEN
    RETURN jsonb_build_object('applied', false, 'valid', false, 'message', 'That isn''t a free-card prize.');
  END IF;
  IF (SELECT user_id FROM web_game_prizes WHERE code = chk->>'code') <> o.user_id THEN
    RETURN jsonb_build_object('applied', false, 'valid', false, 'message', 'That code isn''t valid.');
  END IF;
  SELECT oi.id, oi.price INTO v_item FROM web_order_items oi JOIN show_cards c ON c.id = oi.show_card_id
  WHERE oi.order_id = o.id AND c.in_bargain_bin AND NOT oi.deal_free AND oi.offer_id IS NULL
  ORDER BY oi.price, oi.id LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'valid', false,
      'message', 'Add a Bargain Bin card to your cart to use your free card.');
  END IF;
  SELECT count(*) INTO v_paid FROM web_order_items
  WHERE order_id = o.id AND id <> v_item.id AND NOT deal_free;
  IF v_paid = 0 THEN
    RETURN jsonb_build_object('applied', false, 'valid', false,
      'message', 'Your free card comes with an order. Add at least one more card to use it.');
  END IF;
  v_off := least(v_item.price, 2.00);
  UPDATE web_order_items SET prize_free = true, discount = v_off WHERE id = v_item.id;
  UPDATE web_orders SET prize_code = chk->>'code', prize_discount = v_off,
         discount = deal_discount + v_off, total = subtotal - deal_discount - v_off + shipping,
         buyer_email = lower(btrim(p_email))
  WHERE id = o.id;
  RETURN jsonb_build_object('applied', true, 'code', chk->>'code', 'discount', v_off);
END; $$;
REVOKE ALL ON FUNCTION public.web_apply_game_free_card(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- Order completion: sale-row notes for the free card, prizes marked used, email check covers prizes.
-- (Same as 0026/0032 otherwise.)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.web_complete_order(p_order_id uuid, p_payment_intent text, p_stripe_fee numeric, p_paid_at timestamp with time zone, p_buyer_email text, p_buyer_name text, p_shipping_address jsonb)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  o          web_orders;
  it         record;
  n          integer;
  i          integer := 0;
  ship_left  numeric(10,2);
  fee_left   numeric(10,2);
  ship_share numeric(10,2);
  fee_share  numeric(10,2);
  v_txn      uuid;
  v_problems text[] := '{}';
  v_used     text;
  v_sale_day timestamptz := ((coalesce(p_paid_at, now()) AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'UTC';
BEGIN
  SELECT * INTO o FROM web_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF o.status = 'paid' THEN RETURN false; END IF;
  SELECT count(*) INTO n FROM web_order_items WHERE order_id = o.id;
  ship_left := o.shipping;
  fee_left  := coalesce(p_stripe_fee, 0);
  FOR it IN
    SELECT oi.*, c.status AS card_status, c.user_id AS card_owner, c.lot_id AS card_lot, c.held_for AS card_held_for
    FROM web_order_items oi JOIN show_cards c ON c.id = oi.show_card_id
    WHERE oi.order_id = o.id ORDER BY oi.price, oi.id
  LOOP
    i := i + 1;
    IF i = n THEN
      ship_share := ship_left; fee_share := fee_left;
    ELSE
      ship_share := round(o.shipping * it.price / nullif(o.subtotal, 0), 2);
      fee_share  := round(coalesce(p_stripe_fee, 0) * it.price / nullif(o.subtotal, 0), 2);
      ship_share := coalesce(ship_share, 0); fee_share := coalesce(fee_share, 0);
      ship_left := ship_left - ship_share; fee_left := fee_left - fee_share;
    END IF;
    IF it.card_status <> 'available' THEN
      v_problems := v_problems || (it.description || ' was already ' || it.card_status || ' in EndZone');
    ELSIF o.status <> 'pending' AND it.card_held_for IS DISTINCT FROM o.id THEN
      v_problems := v_problems || (it.description || ' was paid after this checkout closed; check it isn''t sold twice');
    END IF;
    INSERT INTO transactions (user_id, transaction_type, lot_id, show_card_id, quantity, revenue, gross_amount,
                              sales_channel, transaction_date, notes)
    VALUES (it.card_owner, 'show_card_sale', it.card_lot, it.show_card_id, 1,
            greatest(it.price - it.discount + ship_share - fee_share, 0), it.price - it.discount + ship_share,
            'website', v_sale_day,
            'Website order ' || o.order_number
            || CASE WHEN it.deal_free THEN ' (free: Bargain Bin deal, ' || to_char(it.price, 'FM$999990.00') || ' off)'
                    WHEN it.prize_free THEN ' (Game Day prize ' || coalesce(o.prize_code, '?') || ', '
                                            || to_char(it.discount, 'FM$999990.00') || ' off)'
                    WHEN it.offer_id IS NOT NULL THEN ' (accepted offer)'
                    WHEN it.discount > 0 THEN ' (code ' || coalesce(o.discount_code, '?') || ', '
                                              || to_char(it.discount, 'FM$999990.00') || ' off)'
                    ELSE '' END)
    RETURNING id INTO v_txn;
    UPDATE web_order_items SET transaction_id = v_txn WHERE id = it.id;
  END LOOP;
  IF (o.discount_code IS NOT NULL OR o.prize_code IS NOT NULL) AND p_buyer_email IS NOT NULL
     AND lower(btrim(p_buyer_email)) <> lower(btrim(coalesce(o.buyer_email, ''))) THEN
    v_problems := v_problems || ('Code ' || concat_ws(' + ', o.discount_code, o.prize_code) || ' was checked for '
                                 || coalesce(o.buyer_email, '?') || ' but paid as ' || p_buyer_email);
  END IF;
  -- Game Day prizes: mark used (a prize already used by another paid order is flagged, not refused: they paid)
  FOR v_used IN SELECT unnest(ARRAY[o.discount_code, o.prize_code]) LOOP
    CONTINUE WHEN v_used IS NULL;
    IF EXISTS (SELECT 1 FROM web_game_prizes WHERE code = v_used AND order_id IS NOT NULL AND order_id <> o.id) THEN
      v_problems := v_problems || ('Game Day prize ' || v_used || ' was already used on another order');
    ELSE
      UPDATE web_game_prizes SET order_id = o.id, used_at = coalesce(p_paid_at, now()) WHERE code = v_used;
    END IF;
  END LOOP;
  UPDATE web_orders
  SET status = 'paid', paid_at = p_paid_at, stripe_payment_intent_id = p_payment_intent,
      stripe_fee = p_stripe_fee,
      buyer_email = coalesce(p_buyer_email, buyer_email), buyer_name = coalesce(p_buyer_name, buyer_name),
      shipping_address = coalesce(p_shipping_address, shipping_address),
      problem_note = CASE WHEN array_length(v_problems, 1) > 0 THEN array_to_string(v_problems, '; ') END
  WHERE id = o.id;
  UPDATE show_cards SET held_until = NULL, held_for = NULL WHERE held_for = o.id;
  IF o.offer_id IS NOT NULL THEN UPDATE web_offers SET status = 'paid' WHERE id = o.offer_id; END IF;
  UPDATE web_offers f SET status = 'paid', order_id = o.id
  FROM web_order_items oi WHERE oi.order_id = o.id AND oi.offer_id = f.id;
  UPDATE web_orders oo SET status = 'canceled'
  WHERE oo.status = 'pending' AND oo.source = 'offer' AND oo.id <> o.id
    AND oo.offer_id IN (SELECT offer_id FROM web_order_items WHERE order_id = o.id AND offer_id IS NOT NULL);
  RETURN true;
END; $function$;
