-- 0050 card page tests. Run against a scratch copy with 0050 applied (never the live database):
--   psql -v ON_ERROR_STOP=1 -f drizzle/tests/0050_card_pages_tests.sql
-- Everything runs in one transaction and rolls back. A failed check stops the run.
BEGIN;
DO $$
DECLARE
  u uuid; l uuid; other uuid; base text := 'https://x.supabase.co/storage/v1/object/public/show_cards/t/';
  d jsonb := '{"brand":"Panini","set":"Prizm","card_number":"347","condition":"PSA 10","rookie":true,"cert_number":"SECRETCERT","notes":"SECRETNOTE"}';
  k text; r jsonb; keys text;
  ids uuid[] := ARRAY['aaaaaaaa-0100-4000-8000-000000000001','aaaaaaaa-0200-4000-8000-000000000002','aaaaaaaa-0300-4000-8000-000000000003',
    'aaaaaaaa-0400-4000-8000-000000000004','aaaaaaaa-0500-4000-8000-000000000005','aaaaaaaa-0600-4000-8000-000000000006',
    'aaaaaaaa-0700-4000-8000-000000000007','aaaaaaaa-0800-4000-8000-000000000008']::uuid[];
BEGIN
  SELECT owner_user_id INTO u FROM website_settings LIMIT 1;
  SELECT id INTO other FROM auth.users WHERE id <> u LIMIT 1;
  INSERT INTO lots (user_id, purchase_date, total_cost, source) VALUES (u, current_date, 100, 'test') RETURNING id INTO l;
  INSERT INTO show_cards (id, user_id, lot_id, player_name, year, card_details, cost_basis, asking_price, market_price, offer_floor, status, disposition_type, photo_front_url, photo_back_url, sport, team, show_on_website, held_until, in_bargain_bin) VALUES
   (ids[1], u, l, 'Test Player', '2024', d, 11.11, 85, 77.77, 66.66, 'available', null, base||'1f.jpg', base||'1b.jpg', 'football', 'Commanders', true, null, false),
   (ids[2], u, l, 'Held Player', '2024', d, 11.11, 85, 77.77, 66.66, 'available', null, base||'2f.jpg', null, 'football', 'Commanders', true, now() + interval '20 min', false),
   (ids[3], u, l, 'Sold Player', '2024', d, 11.11, 85, 77.77, 66.66, 'sold', null, base||'3f.jpg', null, 'football', 'Commanders', true, null, false),
   (ids[4], u, l, 'Unpublished', '2024', d, 11.11, 85, 77.77, 66.66, 'available', null, base||'4f.jpg', null, 'football', 'Commanders', false, null, false),
   (ids[5], u, l, 'Lost Card',   '2024', d, 11.11, 85, 77.77, 66.66, 'lost', 'lost', base||'5f.jpg', null, 'football', 'Commanders', true, null, false),
   (ids[6], u, l, 'Expired hold','2024', d, 11.11, 85, 77.77, 66.66, 'available', null, base||'6f.jpg', null, 'football', 'Commanders', true, now() - interval '1 min', false),
   (ids[7], u, l, 'Old Sale',    '2024', d, 11.11, 85, 77.77, 66.66, 'sold', null, base||'7f.jpg', null, 'football', 'Commanders', true, null, false),
   (ids[8], u, l, 'Poke Card',   '2024', d, 11.11, 4, null, null, 'available', null, base||'8f.jpg', null, 'pokemon', 'Base', true, null, true);
  INSERT INTO transactions (user_id, transaction_type, show_card_id, lot_id, quantity, revenue, buyer_name, transaction_date) VALUES
   (u, 'show_card_sale', ids[3], l, 1, 55.55, 'SECRETBUYER', now() - interval '3 days'),
   (u, 'show_card_sale', ids[7], l, 1, 55.55, 'SECRETBUYER', now() - interval '91 days');

  SET LOCAL ROLE anon;
  r := get_card_page('aaaaaaaa01');
  IF r->'card'->>'state' <> 'available' OR (r->'card'->>'price')::numeric <> 85 THEN RAISE EXCEPTION 'T1 FAIL %', r; END IF;
  SELECT string_agg(x, ',' ORDER BY x) INTO keys FROM jsonb_object_keys(r->'card') x;
  IF keys <> 'autograph,brand,card_number,condition,id,in_bin,offers_open,parallel,photo_back_url,photo_front_url,player_name,price,recently_sold,rookie,serial_number,set_name,shipping,sport,state,team,year'
    THEN RAISE EXCEPTION 'T2 FAIL unexpected card fields: %', keys; END IF;
  SELECT string_agg(DISTINCT x, ',' ORDER BY x) INTO keys FROM jsonb_array_elements(r->'similar') s, jsonb_object_keys(s) x;
  IF keys <> 'brand,card_number,id,parallel,photo_front_url,player_name,price,set_name,year' THEN RAISE EXCEPTION 'T2 FAIL similar fields: %', keys; END IF;

  r := get_card_page('aaaaaaaa02');
  IF r->'card'->>'state' <> 'held' OR (r->'card'->>'offers_open')::boolean THEN RAISE EXCEPTION 'T3 FAIL %', r->'card'; END IF;
  r := get_card_page('aaaaaaaa03');
  IF r->'card'->>'state' <> 'sold' OR r->'card'->>'price' IS NOT NULL OR (r->'card'->>'offers_open')::boolean
     OR NOT (r->'card'->>'recently_sold')::boolean THEN RAISE EXCEPTION 'T4 FAIL %', r->'card'; END IF;
  IF (get_card_page('aaaaaaaa07')->'card'->>'recently_sold')::boolean THEN RAISE EXCEPTION 'T5 FAIL old sale still recent'; END IF;
  IF get_card_page('aaaaaaaa06')->'card'->>'state' <> 'available' THEN RAISE EXCEPTION 'T6 FAIL expired hold'; END IF;
  FOREACH k IN ARRAY ARRAY['aaaaaaaa04','aaaaaaaa05','ffffffffff','AAAAAAAA01','aaaaaaaa0','aaaaaaaa01; drop','%','']::text[] LOOP
    IF get_card_page(k) IS NOT NULL THEN RAISE EXCEPTION 'T7 FAIL % should not be found', k; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['aaaaaaaa01','aaaaaaaa02','aaaaaaaa03','aaaaaaaa07'] LOOP
    IF get_card_page(k)::text ~ 'SECRET|11\.11|77\.77|66\.66|55\.55' THEN RAISE EXCEPTION 'T8 FAIL private value in %', k; END IF;
    IF jsonb_path_exists(get_card_page(k), '$.similar[*] ? (@.player_name == "Held Player" || @.player_name == "Sold Player" || @.player_name == "Unpublished" || @.player_name == "Poke Card")')
      THEN RAISE EXCEPTION 'T9 FAIL unbuyable or Pokémon card in similar for %', k; END IF;
  END LOOP;
  RESET ROLE;

  UPDATE show_cards SET user_id = other WHERE id = ids[1];
  IF get_card_page('aaaaaaaa01') IS NOT NULL THEN RAISE EXCEPTION 'T10 FAIL shows another account''s card'; END IF;
  RAISE NOTICE '0050: all checks passed';
END $$;
ROLLBACK;
