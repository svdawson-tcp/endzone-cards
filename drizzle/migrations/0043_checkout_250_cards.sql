-- =====================================================================
-- EndZone 0043 — website checkout takes up to 250 cards per order (was 50). Scott approved 8 Dec 2026.
-- Found 8 Dec: two buyers (about 55 and about 160 cards) were turned away with "Your cart looks empty",
-- because shop-checkout and these two functions stopped at 50 cards. shop-checkout v12 raises its own
-- limit, gives a real "too many cards" message, and groups Stripe lines past Stripe's 100-line limit.
-- Only the limit changes; both functions are otherwise exactly as live (0026 / 0013).
-- =====================================================================

CREATE OR REPLACE FUNCTION public.web_create_cart_order(p_card_ids uuid[], p_offer_ids uuid[], p_hold_minutes integer DEFAULT NULL::integer)
 RETURNS web_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  w        website_settings;
  v_order  web_orders;
  v_offers uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_offer_ids, '{}'::uuid[])) x WHERE x IS NOT NULL);
  v_ocards uuid[];
  v_ids    uuid[];
  v_held   uuid[];
  v_bad    uuid[] := '{}';
  v_email  text;
  v_sub    numeric(10,2);
  f        web_offers;
  oo       web_orders;
BEGIN
  SELECT * INTO w FROM website_settings LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Website settings missing'; END IF;
  SELECT array_agg(show_card_id) INTO v_ocards FROM web_offers WHERE id = ANY (v_offers);
  -- a card that's in the cart and also one of the buyer's offers is bought once, at the offer price
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_card_ids, '{}'::uuid[])) x
                 WHERE x IS NOT NULL AND NOT (x = ANY (coalesce(v_ocards, '{}'::uuid[]))));
  IF coalesce(array_length(v_ids, 1), 0) + coalesce(array_length(v_offers, 1), 0) = 0 THEN RAISE EXCEPTION 'EMPTY_CART'; END IF;
  IF coalesce(array_length(v_ids, 1), 0) + coalesce(array_length(v_offers, 1), 0) > 250 THEN RAISE EXCEPTION 'CART_TOO_LARGE'; END IF;

  IF array_length(v_offers, 1) > 0 THEN
    IF (SELECT count(DISTINCT lower(btrim(buyer_email))) FROM web_offers WHERE id = ANY (v_offers)) > 1 THEN
      RAISE EXCEPTION 'OFFERS_MIXED_EMAIL';
    END IF;
    v_bad := ARRAY(SELECT x FROM unnest(v_offers) x WHERE NOT EXISTS (SELECT 1 FROM web_offers WHERE id = x));
    FOR f IN SELECT * FROM web_offers WHERE id = ANY (v_offers) FOR UPDATE LOOP
      v_email := lower(btrim(f.buyer_email));
      IF f.user_id <> w.owner_user_id OR f.status NOT IN ('accepted','countered') OR f.pay_expires_at IS NULL
         OR f.pay_expires_at <= now() THEN
        v_bad := v_bad || f.id; CONTINUE;
      END IF;
      -- the offer's own order holds the card; (re)create it if it lapsed while the offer is still open
      BEGIN
        oo := web_hold_for_offer(f.id);
      EXCEPTION WHEN others THEN
        v_bad := v_bad || f.id; CONTINUE;
      END;
      IF NOT EXISTS (SELECT 1 FROM show_cards c WHERE c.id = f.show_card_id AND c.status = 'available'
                     AND c.held_for = oo.id AND c.held_until > now()) THEN
        v_bad := v_bad || f.id;
      END IF;
    END LOOP;
    IF array_length(v_bad, 1) > 0 THEN RAISE EXCEPTION 'OFFERS_UNAVAILABLE:%', array_to_string(v_bad, ','); END IF;
  END IF;

  INSERT INTO web_orders (user_id, source, subtotal, shipping, total, hold_expires_at, buyer_email)
  VALUES (w.owner_user_id, 'cart', 0, 0, 0,
          now() + make_interval(mins => coalesce(p_hold_minutes, w.hold_minutes)), v_email)
  RETURNING * INTO v_order;

  IF array_length(v_ids, 1) > 0 THEN
    WITH held AS (
      UPDATE show_cards c
      SET held_until = v_order.hold_expires_at, held_for = v_order.id
      WHERE c.id = ANY (v_ids)
        AND c.user_id = w.owner_user_id
        AND c.status = 'available'
        AND c.show_on_website
        AND (c.asking_price >= 10 OR (c.in_bargain_bin AND c.asking_price >= 2))
        AND (c.held_until IS NULL OR c.held_until < now())
      RETURNING c.id)
    SELECT array_agg(id) INTO v_held FROM held;
    IF coalesce(array_length(v_held, 1), 0) <> array_length(v_ids, 1) THEN
      RAISE EXCEPTION 'CARDS_UNAVAILABLE:%',
        array_to_string(ARRAY(SELECT unnest(v_ids) EXCEPT SELECT unnest(coalesce(v_held, '{}'::uuid[]))), ',');
    END IF;
  END IF;

  IF array_length(v_offers, 1) > 0 THEN
    -- move each offer card's hold from its offer order to this order (put back by web_release_order)
    UPDATE show_cards c
    SET held_until = v_order.hold_expires_at, held_for = v_order.id
    FROM web_offers wf JOIN web_orders wo ON wo.offer_id = wf.id AND wo.status = 'pending' AND wo.source = 'offer'
    WHERE wf.id = ANY (v_offers) AND c.id = wf.show_card_id AND c.held_for = wo.id;
    IF (SELECT count(*) FROM show_cards WHERE held_for = v_order.id) <>
       coalesce(array_length(v_ids, 1), 0) + array_length(v_offers, 1) THEN
      RAISE EXCEPTION 'OFFERS_UNAVAILABLE:%', array_to_string(v_offers, ',');
    END IF;
  END IF;

  INSERT INTO web_order_items (order_id, show_card_id, price, description, offer_id)
  SELECT v_order.id, c.id, coalesce(wf.final_amount, c.asking_price),
         btrim(concat_ws(' ', c.player_name, '—', c.year, c.card_details->>'brand', c.card_details->>'set',
               CASE WHEN c.card_details->>'card_number' IS NOT NULL
                    THEN '#' || ltrim(c.card_details->>'card_number', '#') END)),
         wf.id
  FROM show_cards c
  LEFT JOIN web_offers wf ON wf.id = ANY (v_offers) AND wf.show_card_id = c.id
  WHERE c.held_for = v_order.id;
  SELECT sum(price) INTO v_sub FROM web_order_items WHERE order_id = v_order.id;
  UPDATE web_orders
  SET subtotal = v_sub, shipping = w.shipping_flat, total = v_sub + w.shipping_flat
  WHERE id = v_order.id
  RETURNING * INTO v_order;
  RETURN v_order;
END; $function$;

CREATE OR REPLACE FUNCTION public.web_create_order(p_card_ids uuid[], p_source text DEFAULT 'cart'::text, p_offer_id uuid DEFAULT NULL::uuid, p_prices jsonb DEFAULT NULL::jsonb, p_hold_minutes integer DEFAULT NULL::integer)
 RETURNS web_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  w        website_settings;
  v_order  web_orders;
  v_ids    uuid[] := ARRAY(SELECT DISTINCT unnest(p_card_ids));
  v_held   uuid[];
  v_sub    numeric(10,2);
  v_mins   integer;
BEGIN
  SELECT * INTO w FROM website_settings LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Website settings missing'; END IF;
  IF coalesce(array_length(v_ids, 1), 0) = 0 THEN RAISE EXCEPTION 'EMPTY_CART'; END IF;
  IF array_length(v_ids, 1) > 250 THEN RAISE EXCEPTION 'CART_TOO_LARGE'; END IF;
  v_mins := coalesce(p_hold_minutes, w.hold_minutes);
  INSERT INTO web_orders (user_id, source, offer_id, subtotal, shipping, total, hold_expires_at)
  VALUES (w.owner_user_id, p_source, p_offer_id, 0, 0, 0, now() + make_interval(mins => v_mins))
  RETURNING * INTO v_order;
  WITH held AS (
    UPDATE show_cards c
    SET held_until = v_order.hold_expires_at, held_for = v_order.id
    WHERE c.id = ANY (v_ids)
      AND c.user_id = w.owner_user_id
      AND c.status = 'available'
      AND c.show_on_website
      AND (c.asking_price >= 10 OR (c.in_bargain_bin AND c.asking_price >= 2))
      AND (c.held_until IS NULL OR c.held_until < now()
           OR (p_offer_id IS NOT NULL AND c.held_for IN (SELECT o.id FROM web_orders o WHERE o.offer_id = p_offer_id)))
    RETURNING c.id)
  SELECT array_agg(id) INTO v_held FROM held;
  IF coalesce(array_length(v_held, 1), 0) <> array_length(v_ids, 1) THEN
    RAISE EXCEPTION 'CARDS_UNAVAILABLE:%',
      array_to_string(ARRAY(SELECT unnest(v_ids) EXCEPT SELECT unnest(coalesce(v_held, '{}'::uuid[]))), ',');
  END IF;
  INSERT INTO web_order_items (order_id, show_card_id, price, description)
  SELECT v_order.id, c.id,
         coalesce((p_prices ->> c.id::text)::numeric(10,2), c.asking_price),
         btrim(concat_ws(' ', c.player_name, '—', c.year, c.card_details->>'brand', c.card_details->>'set',
               CASE WHEN c.card_details->>'card_number' IS NOT NULL
                    THEN '#' || ltrim(c.card_details->>'card_number', '#') END))
  FROM show_cards c WHERE c.id = ANY (v_ids);
  SELECT sum(price) INTO v_sub FROM web_order_items WHERE order_id = v_order.id;
  UPDATE web_orders
  SET subtotal = v_sub, shipping = w.shipping_flat, total = v_sub + w.shipping_flat
  WHERE id = v_order.id
  RETURNING * INTO v_order;
  RETURN v_order;
END; $function$;
