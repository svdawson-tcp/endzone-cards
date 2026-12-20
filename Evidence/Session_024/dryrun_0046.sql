-- Dry run for 0046 (Dec 20 2026): run AFTER the migration text in the same statement batch.
-- Ends with RAISE EXCEPTION, so everything (migration included) is rolled back. Only the order-number
-- sequence moves; it is put back afterwards if nothing else used a number meanwhile.
DO $t$
DECLARE own uuid := '440df399-17c0-46c7-b5ff-d9f3a2d87858';
        b2 uuid; b2b uuid; b3 uuid; cs uuid; cs2 uuid; o web_orders; o2 web_orders; o3 web_orders;
        r jsonb := '{}'; p1 jsonb; p2 jsonb; p3 jsonb; x jsonb;
BEGIN
  SELECT id INTO b2 FROM show_cards WHERE status = 'available' AND show_on_website AND in_bargain_bin AND asking_price = 2
    AND held_until IS NULL ORDER BY id LIMIT 1;
  SELECT id INTO b2b FROM show_cards WHERE status = 'available' AND show_on_website AND in_bargain_bin AND asking_price = 2
    AND held_until IS NULL AND id <> b2 ORDER BY id LIMIT 1;
  SELECT id INTO b3 FROM show_cards WHERE status = 'available' AND show_on_website AND in_bargain_bin AND asking_price BETWEEN 3 AND 6
    AND held_until IS NULL ORDER BY asking_price, id LIMIT 1;
  SELECT id INTO cs FROM show_cards WHERE status = 'available' AND show_on_website AND NOT in_bargain_bin AND asking_price BETWEEN 20 AND 60
    AND held_until IS NULL ORDER BY id LIMIT 1;
  SELECT id INTO cs2 FROM show_cards WHERE status = 'available' AND show_on_website AND NOT in_bargain_bin AND asking_price BETWEEN 20 AND 60
    AND held_until IS NULL AND id <> cs ORDER BY id LIMIT 1;

  -- 1. issuing: one prize per email per week
  p1 := web_issue_game_prize(own, 'gamer@example.com', 'higher_lower', 'percent', 5);
  p2 := web_issue_game_prize(own, 'gamer@example.com', 'pickem', 'free_card');
  p3 := web_issue_game_prize(own, 'buyer@example.com', 'pickem', 'free_card');
  r := r || jsonb_build_object('1_issue_pct', p1, '1_same_week_again', p2, '1_issue_free', p3);
  BEGIN PERFORM web_issue_game_prize(own, 'x@example.com', 'pickem', 'percent', 7); r := r || '{"1_bad_percent":"ALLOWED (wrong)"}';
  EXCEPTION WHEN OTHERS THEN r := r || jsonb_build_object('1_bad_percent', SQLERRM); END;
  -- a second prize for buyer@ inserted directly (the weekly limit would block issuing it), to test combining
  INSERT INTO web_game_prizes (code, user_id, email, game, kind, percent, expires_at)
  VALUES ('GAME10TESTA', own, 'buyer@example.com', 'breakaway', 'percent', 10, now() + interval '14 days');

  -- 2. checks
  r := r || jsonb_build_object(
    '2_wrong_email', web_check_discount(p1->>'code', 'someone@else.com'),
    '2_right_email', web_check_discount(lower(p1->>'code'), ' Gamer@Example.com '),
    '2_welcome_regression', web_check_discount('CSWELCOME10', 'brand-new-buyer@example.com'),
    '2_unknown', web_check_discount('NOPE123', 'gamer@example.com'));

  -- 3. order A: $2 bin + $3-6 bin + case card, free card + 10% game code
  o := web_create_cart_order(ARRAY[b2, b3, cs], ARRAY[]::uuid[], 30);
  x := web_apply_bin_deal(o.id);
  r := r || jsonb_build_object('3_bin_deal', x);
  r := r || jsonb_build_object('3_pct_in_free_slot', web_apply_game_free_card(o.id, 'GAME10TESTA', 'buyer@example.com'));
  r := r || jsonb_build_object('3_free_card', web_apply_game_free_card(o.id, p3->>'code', 'buyer@example.com'));
  r := r || jsonb_build_object('3_free_in_pct_slot', web_apply_discount(o.id, p3->>'code', 'buyer@example.com'));
  r := r || jsonb_build_object('3_pct_code', web_apply_discount(o.id, 'GAME10TESTA', 'buyer@example.com'));
  SELECT * INTO o FROM web_orders WHERE id = o.id;
  r := r || jsonb_build_object('3_order', jsonb_build_object('subtotal', o.subtotal, 'deal', o.deal_discount, 'prize', o.prize_discount,
         'discount', o.discount, 'shipping', o.shipping, 'total', o.total, 'code', o.discount_code, 'prize_code', o.prize_code),
         '3_items', (SELECT jsonb_agg(jsonb_build_object('price', price, 'discount', discount, 'prize_free', prize_free,
                       'deal_free', deal_free) ORDER BY price) FROM web_order_items WHERE order_id = o.id),
         '3_items_sum_equals_total', (SELECT sum(price - discount) + o.shipping = o.total FROM web_order_items WHERE order_id = o.id));
  PERFORM web_complete_order(o.id, 'pi_dryrun', 1.00, now(), 'buyer@example.com', 'Dry Run', '{}'::jsonb);
  r := r || jsonb_build_object(
    '3_sale_notes', (SELECT jsonb_agg(t.notes || ' | gross ' || t.gross_amount ORDER BY t.gross_amount)
                     FROM transactions t JOIN web_order_items oi ON oi.transaction_id = t.id WHERE oi.order_id = o.id),
    '3_sale_gross_equals_total', (SELECT sum(t.gross_amount) = o.total
                     FROM transactions t JOIN web_order_items oi ON oi.transaction_id = t.id WHERE oi.order_id = o.id),
    '3_problem_note', (SELECT problem_note FROM web_orders WHERE id = o.id),
    '3_prizes_used', (SELECT jsonb_agg(code || ' used=' || (order_id = o.id)) FROM web_game_prizes WHERE code IN (p3->>'code', 'GAME10TESTA')),
    '3_reuse_after_paid', web_check_discount(p3->>'code', 'buyer@example.com'));

  -- 4. order B: free card with only one bin card (would ship alone) -> refused
  o2 := web_create_cart_order(ARRAY[b2b], ARRAY[]::uuid[], 30);
  PERFORM web_apply_bin_deal(o2.id);
  INSERT INTO web_game_prizes (code, user_id, email, game, kind, expires_at)
  VALUES ('GAMEBINTESTB', own, 'solo@example.com', 'pickem', 'free_card', now() + interval '14 days');
  r := r || jsonb_build_object('4_free_card_alone', web_apply_game_free_card(o2.id, 'GAMEBINTESTB', 'solo@example.com'));

  -- 5. order C: free card with no bin card in the cart -> refused; then expired prize -> refused
  o3 := web_create_cart_order(ARRAY[cs2], ARRAY[]::uuid[], 30);
  PERFORM web_apply_bin_deal(o3.id);
  r := r || jsonb_build_object('5_no_bin_card', web_apply_game_free_card(o3.id, 'GAMEBINTESTB', 'solo@example.com'));
  UPDATE web_game_prizes SET expires_at = now() - interval '1 minute' WHERE code = 'GAMEBINTESTB';
  r := r || jsonb_build_object('5_expired', web_check_discount('GAMEBINTESTB', 'solo@example.com'));

  -- 6. order totals of a plain order unchanged (no prize, no code)
  r := r || jsonb_build_object('6_plain_order', (SELECT jsonb_build_object('subtotal', subtotal, 'discount', discount, 'prize', prize_discount,
         'total', total) FROM web_orders WHERE id = o3.id));

  -- 7. who can call what
  r := r || jsonb_build_object('7_anon_can_issue', has_function_privilege('anon', 'public.web_issue_game_prize(uuid,text,text,text,numeric)', 'execute'),
    '7_anon_can_free_card', has_function_privilege('anon', 'public.web_apply_game_free_card(uuid,text,text)', 'execute'),
    '7_auth_can_issue', has_function_privilege('authenticated', 'public.web_issue_game_prize(uuid,text,text,text,numeric)', 'execute'));

  RAISE EXCEPTION 'DRYRUN_RESULT %', r;
END $t$;
