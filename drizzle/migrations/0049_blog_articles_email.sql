-- =====================================================================
-- EndZone 0049 — Blog (Dec 20 2026): cssportscards.com/blog and an email to subscribers for each new article.
-- Colton: "an email going out for each entry". Articles are static pages in the site repo; this keeps the
-- subscriber list and a record of which article was emailed.
--
-- Subscribers live in web_mailing_list (0047), shared with the Game Day "new drops and articles" checkbox.
--   * Sign-up on the blog asks for a click on a confirmation link before any article email (confirmed_at).
--   * Game Day opt-ins ticked the box themselves when claiming a prize, so they count as confirmed.
--   * Every email carries a one-click unsubscribe link (unsub_token) and a List-Unsubscribe header.
-- The blog-mail edge function does all writes (service role); anon/authenticated can't call these functions.
-- =====================================================================

ALTER TABLE public.web_mailing_list
  ADD COLUMN confirmed_at       timestamptz,
  ADD COLUMN confirm_token      text UNIQUE,
  ADD COLUMN confirm_sent_at    timestamptz,
  ADD COLUMN unsub_token        text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', '') || left(replace(gen_random_uuid()::text, '-', ''), 16);

UPDATE public.web_mailing_list SET confirmed_at = opted_in_at WHERE source = 'game_day' AND confirmed_at IS NULL;

-- Game Day opt-ins (web_game_claim) are confirmed when added.
CREATE OR REPLACE FUNCTION public.web_mailing_list_game_day_confirmed() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.source = 'game_day' AND NEW.confirmed_at IS NULL THEN NEW.confirmed_at := now(); END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER web_mailing_list_game_day_confirmed BEFORE INSERT OR UPDATE ON public.web_mailing_list
  FOR EACH ROW EXECUTE FUNCTION public.web_mailing_list_game_day_confirmed();

CREATE TABLE public.web_articles (
  slug         text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  user_id      uuid NOT NULL,
  title        text NOT NULL,
  summary      text NOT NULL,
  author       text NOT NULL DEFAULT 'Colton Williams',
  published_at timestamptz NOT NULL DEFAULT now(),
  emailed_at   timestamptz,
  email_count  int
);
ALTER TABLE public.web_articles ENABLE ROW LEVEL SECURITY;
CREATE POLICY web_articles_owner_read ON public.web_articles
  FOR SELECT TO authenticated USING (user_id = auth.uid() OR has_mentor_access(user_id));

-- Blog sign-up. Returns the token to email, or says why not. A confirmation email at most every 10 minutes per address.
CREATE OR REPLACE FUNCTION public.web_blog_subscribe(p_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, ''))); r web_mailing_list; v_owner uuid; v_token text;
BEGIN
  IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR length(v_email) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'email', 'message', 'Check your email address and try again.');
  END IF;
  SELECT owner_user_id INTO v_owner FROM website_settings LIMIT 1;
  SELECT * INTO r FROM web_mailing_list WHERE email = v_email FOR UPDATE;
  IF FOUND AND r.confirmed_at IS NOT NULL AND r.unsubscribed_at IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;
  IF FOUND AND r.confirm_sent_at > now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', true, 'recent', true);
  END IF;
  v_token := replace(gen_random_uuid()::text, '-', '') || left(replace(gen_random_uuid()::text, '-', ''), 16);
  INSERT INTO web_mailing_list (email, user_id, source, confirm_token, confirm_sent_at)
  VALUES (v_email, v_owner, 'blog', v_token, now())
  ON CONFLICT (email) DO UPDATE SET confirm_token = v_token, confirm_sent_at = now(), source = 'blog',
    confirmed_at = CASE WHEN web_mailing_list.unsubscribed_at IS NOT NULL THEN NULL ELSE web_mailing_list.confirmed_at END;
  RETURN jsonb_build_object('ok', true, 'token', v_token);
END; $$;

CREATE OR REPLACE FUNCTION public.web_blog_confirm(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_email text;
BEGIN
  UPDATE web_mailing_list SET confirmed_at = now(), unsubscribed_at = NULL, confirm_token = NULL
   WHERE confirm_token = p_token AND p_token ~ '^[0-9a-f]{48}$' AND confirm_sent_at > now() - interval '7 days'
  RETURNING email INTO v_email;
  RETURN jsonb_build_object('ok', v_email IS NOT NULL, 'email', v_email);
END; $$;

CREATE OR REPLACE FUNCTION public.web_blog_unsubscribe(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_email text;
BEGIN
  UPDATE web_mailing_list SET unsubscribed_at = coalesce(unsubscribed_at, now())
   WHERE unsub_token = p_token AND p_token ~ '^[0-9a-f]{48}$'
  RETURNING email INTO v_email;
  RETURN jsonb_build_object('ok', v_email IS NOT NULL, 'email', v_email);
END; $$;

-- Claim an article for its one email (a second call returns already_sent), and list who gets it.
CREATE OR REPLACE FUNCTION public.web_article_start_send(p_slug text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE a web_articles;
BEGIN
  SELECT * INTO a FROM web_articles WHERE slug = p_slug FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_article'); END IF;
  IF a.emailed_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'already_sent', 'emailed_at', a.emailed_at); END IF;
  UPDATE web_articles SET emailed_at = now() WHERE slug = p_slug;
  RETURN jsonb_build_object('ok', true, 'title', a.title, 'summary', a.summary, 'author', a.author,
    'to', (SELECT coalesce(jsonb_agg(jsonb_build_object('email', email, 'unsub', unsub_token) ORDER BY email), '[]')
             FROM web_mailing_list WHERE user_id = a.user_id AND confirmed_at IS NOT NULL AND unsubscribed_at IS NULL));
END; $$;

CREATE OR REPLACE FUNCTION public.web_article_sent(p_slug text, p_count int)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE web_articles SET email_count = p_count WHERE slug = p_slug;
$$;

REVOKE ALL ON FUNCTION public.web_blog_subscribe(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_blog_confirm(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_blog_unsubscribe(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_article_start_send(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_article_sent(text, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_mailing_list_game_day_confirmed() FROM PUBLIC, anon, authenticated;
