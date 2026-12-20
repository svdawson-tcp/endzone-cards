-- EndZone 0048 (Dec 20 2026): the Big Games ticker list in Website → Ticker opens in mentor view (read-only).
-- get_big_games_admin allowed only the website owner, so Scott's mentor view showed "Couldn't load the ticker
-- lines". Hiding a line (web_hide_big_game) stays owner-only.
CREATE OR REPLACE FUNCTION public.get_big_games_admin()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM website_settings WHERE owner_user_id = auth.uid() OR has_mentor_access(owner_user_id)) THEN
    RAISE EXCEPTION 'NOT_OWNER';
  END IF;
  RETURN (
    WITH shop AS (
      SELECT s.sport, s.in_bin, ' ' || web_name_key(s.player_name) || ' ' AS k FROM get_shop_cards() s
    ), hits AS (
      SELECT g.id, g.league, g.player, g.line, g.opponent, g.game_at, g.score, g.hidden,
             count(*) FILTER (WHERE NOT shop.in_bin) AS case_cards,
             count(*) FILTER (WHERE shop.in_bin) AS bin_cards
      FROM web_big_games g
      JOIN shop ON shop.sport = g.sport AND shop.k LIKE '% ' || g.name_key || ' %'
      WHERE g.game_at > now() - interval '8 days'
      GROUP BY g.id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', id, 'league', league, 'player', player, 'line', line, 'opponent', opponent,
             'game_at', game_at, 'hidden', hidden, 'case_cards', case_cards, 'bin_cards', bin_cards)
           ORDER BY game_at DESC, score DESC), '[]'::jsonb)
    FROM hits);
END; $function$;
