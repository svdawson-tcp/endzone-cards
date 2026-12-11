-- =====================================================================
-- EndZone 0044 — Featured cards on Shop the Case, picked by Colton (10 Dec 2026, Scott approved).
-- * show_cards.website_featured_at: set when Colton features a card (EndZone > Website > Featured), cleared when
--   he takes it off. The website shows the featured case cards in the order he picked them (up to 6) in the
--   animated Featured row at the top of /shop. A card that sells, leaves the website or moves to the Bargain Bin
--   drops out of the row on its own (get_shop_cards only lists available case cards).
-- * get_shop_cards gains featured_at (last column). Otherwise exactly as live (0034 + Bargain Bin $2 minimum).
--   Same grants as before. Callers (web_pc_cards, web_pc_suggest, web_vault_get, big-games) read columns by name.
-- =====================================================================

ALTER TABLE public.show_cards ADD COLUMN IF NOT EXISTS website_featured_at timestamptz;

DROP FUNCTION IF EXISTS public.get_shop_cards();
CREATE FUNCTION public.get_shop_cards()
 RETURNS TABLE(id uuid, player_name text, year text, brand text, set_name text, card_number text, condition text, sport text, team text, price numeric, photo_front_url text, photo_back_url text, listed_at timestamp with time zone, offers_open boolean, rookie boolean, autograph boolean, parallel text, serial_number text, in_bin boolean, vintage boolean, homefield text, featured_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT c.id, btrim(c.player_name), nullif(btrim(c.year), ''),
         nullif(btrim(c.card_details->>'brand'), ''), nullif(btrim(c.card_details->>'set'), ''),
         nullif(btrim(c.card_details->>'card_number'), ''), nullif(btrim(c.card_details->>'condition'), ''),
         c.sport, nullif(btrim(c.team), ''), c.asking_price,
         c.photo_front_url,
         CASE WHEN c.photo_back_url LIKE '%/storage/v1/object/public/show_cards/%' THEN c.photo_back_url END,
         c.website_listed_at,
         w.offers_enabled AND NOT c.in_bargain_bin AND c.asking_price >= 10,
         coalesce(c.card_details->'rookie' = 'true'::jsonb, false),
         coalesce(c.card_details->'autograph' = 'true'::jsonb, false),
         nullif(btrim(c.card_details->>'parallel'), ''),
         nullif(btrim(c.card_details->>'serial_number'), ''),
         c.in_bargain_bin,
         coalesce(public.web_card_year(c.year) <= 1999, false),
         public.web_homefield_of(c.homefield, c.team, c.sport, c.year),
         CASE WHEN NOT c.in_bargain_bin THEN c.website_featured_at END
  FROM public.show_cards c
  JOIN public.website_settings w ON w.owner_user_id = c.user_id
  WHERE c.show_on_website
    AND c.status = 'available'
    AND (c.asking_price >= 10 OR (c.in_bargain_bin AND c.asking_price >= 2))
    AND c.photo_front_url LIKE '%/storage/v1/object/public/show_cards/%'
    AND (c.held_until IS NULL OR c.held_until < now())
  ORDER BY c.website_listed_at DESC NULLS LAST, c.id;
$function$;

REVOKE ALL ON FUNCTION public.get_shop_cards() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shop_cards() TO anon, authenticated, service_role;
