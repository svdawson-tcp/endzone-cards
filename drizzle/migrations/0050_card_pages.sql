-- =====================================================================
-- EndZone 0050 — One public page per card on cssportscards.com (/cards/<name>-<key>) (25 Dec 2026, Scott approved).
-- * get_card_page(p_key): the one public read behind a card page. p_key is the first 10 characters of the card's id
--   without the dash. Returns {card, similar}, or null when there's no such card or it isn't on the website (the
--   site answers 404). Read-only. Adds no tables or columns and changes no existing function.
-- * Same rules as get_shop_cards for what's on the website, plus cards that are on hold or sold:
--     available  exactly the cards get_shop_cards lists
--     held       in someone's checkout, or waiting on an accepted offer (which one is never said)
--     sold       price is left out (an offer buyer may have paid something else); recently_sold = sold in the last
--                90 days, after which the site asks Google to drop the page
-- * Never returned: cost, lot, market price, offer floor, cert number, sale date or price, buyer, offer or order
--   details, hold times. The field list is fixed below; drizzle/tests/0050_card_pages_tests.sql checks it.
-- Undo: DROP FUNCTION public.get_card_page(text);  (publish the website without card pages first)
-- =====================================================================

CREATE OR REPLACE FUNCTION public.get_card_page(p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id    uuid;
  v_card  jsonb;
  v_state text;
  v_similar jsonb;
BEGIN
  IF p_key IS NULL OR p_key !~ '^[0-9a-f]{10}$' THEN RETURN NULL; END IF;

  -- The key is the start of the id, so this is a range on the primary key. 10 characters = about a trillion keys;
  -- if two cards ever shared one, the older card keeps the address.
  SELECT c.id,
         CASE WHEN c.status = 'sold' THEN 'sold'
              WHEN c.held_until >= now() THEN 'held'
              ELSE 'available' END
    INTO v_id, v_state
  FROM show_cards c
  JOIN website_settings w ON w.owner_user_id = c.user_id
  WHERE c.id BETWEEN (left(p_key, 8) || '-' || right(p_key, 2) || '00-0000-0000-000000000000')::uuid
                 AND (left(p_key, 8) || '-' || right(p_key, 2) || 'ff-ffff-ffff-ffffffffffff')::uuid
    AND c.show_on_website
    AND c.status IN ('available', 'sold')
    AND (c.status = 'sold' OR c.asking_price >= 10 OR (c.in_bargain_bin AND c.asking_price >= 2))
    AND c.photo_front_url LIKE '%/storage/v1/object/public/show_cards/%'
  ORDER BY c.created_at, c.id
  LIMIT 1;
  IF v_id IS NULL THEN RETURN NULL; END IF;

  SELECT jsonb_build_object(
    'id', c.id,
    'state', v_state,
    'player_name', btrim(c.player_name),
    'year', nullif(btrim(c.year), ''),
    'brand', nullif(btrim(c.card_details->>'brand'), ''),
    'set_name', nullif(btrim(c.card_details->>'set'), ''),
    'card_number', nullif(btrim(c.card_details->>'card_number'), ''),
    'parallel', nullif(btrim(c.card_details->>'parallel'), ''),
    'serial_number', nullif(btrim(c.card_details->>'serial_number'), ''),
    'condition', nullif(btrim(c.card_details->>'condition'), ''),
    'rookie', coalesce(c.card_details->'rookie' = 'true'::jsonb, false),
    'autograph', coalesce(c.card_details->'autograph' = 'true'::jsonb, false),
    'sport', c.sport,
    'team', nullif(btrim(c.team), ''),
    'price', CASE WHEN v_state <> 'sold' THEN c.asking_price END,
    'shipping', CASE WHEN v_state <> 'sold' THEN w.shipping_flat END,
    'offers_open', v_state = 'available' AND w.offers_enabled AND NOT c.in_bargain_bin AND c.asking_price >= 10,
    'in_bin', c.in_bargain_bin,
    'photo_front_url', c.photo_front_url,
    'photo_back_url', CASE WHEN c.photo_back_url LIKE '%/storage/v1/object/public/show_cards/%' THEN c.photo_back_url END,
    'recently_sold', CASE WHEN v_state = 'sold' THEN
      coalesce((SELECT max(t.transaction_date) FROM transactions t
                WHERE t.show_card_id = c.id AND NOT coalesce(t.deleted, false)), c.updated_at) > now() - interval '90 days' END
  ) INTO v_card
  FROM show_cards c
  JOIN website_settings w ON w.owner_user_id = c.user_id
  WHERE c.id = v_id;

  -- Up to 6 cards that can be bought right now: same player first, then team, then sport, closest in kind and price.
  -- Pokémon cards only go with Pokémon cards, as everywhere else on the site.
  SELECT coalesce(jsonb_agg(to_jsonb(x) - 'rn' ORDER BY x.rn), '[]'::jsonb) INTO v_similar
  FROM (
    SELECT s.id, s.player_name, s.year, s.brand, s.set_name, s.card_number, s.parallel, s.price, s.photo_front_url,
           row_number() OVER (ORDER BY
             (lower(s.player_name) = lower(v_card->>'player_name')) DESC,
             (s.team IS NOT DISTINCT FROM v_card->>'team') DESC,
             (s.sport = v_card->>'sport') DESC,
             (s.in_bin = (v_card->>'in_bin')::boolean) DESC,
             abs(s.price - coalesce((v_card->>'price')::numeric, s.price)), s.listed_at DESC, s.id) AS rn
    FROM get_shop_cards() s
    WHERE s.id <> v_id
      AND (s.sport = 'pokemon') = (v_card->>'sport' = 'pokemon')
    ORDER BY rn LIMIT 6
  ) x;

  RETURN jsonb_build_object('card', v_card, 'similar', v_similar);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_card_page(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_card_page(text) TO anon, authenticated, service_role;
