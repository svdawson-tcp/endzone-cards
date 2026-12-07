-- =====================================================================
-- EndZone 0042 — Show Planner, build 1 (Scott approved 6 Dec 2026; Colton's answers 6 Dec)
-- When Colton has a TABLE show on the website's show list, Show Planner researches that show with Claude,
-- asks him a few questions, and builds a plan: a checklist, Facebook + Instagram post drafts in his voice,
-- a short "popular buys" note, and a timeline. When he approves the plan, its timeline becomes tasks in his
-- To Do list (due 14 / 7 / 2 days before, the night before, and the day after).
--
--  1. show_checklists       Colton's master checklist (one row per user); empty = the default list below
--  2. show_plans            one plan per website show (website_shows.kind = 'table')
--  3. show_plan_runs        every AI run (who, when, model, tokens, result); caps live in claim_show_plan_run
--  4. tasks.show_plan_id    approved plans put their timeline into the existing tasks table
--  5. functions             show_checklist_default, get_show_checklist, claim_show_plan_run, finish_show_plan_run,
--                           show_plan_context, save_show_plan_draft, approve_show_plan, set_show_plan_answers
--
-- Rules:
--  * Only the show's owner (Colton) builds, edits and approves a plan. The mentor (Scott) can read plans.
--  * The AI never writes to the database directly: the show-plan edge function (service role) saves a draft
--    through save_show_plan_draft. research and sources can only change that way.
--  * Approving is one transaction: the plan is saved, the plan's open tasks from an earlier approval are
--    replaced, and done tasks are kept.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. MASTER CHECKLIST
-- ---------------------------------------------------------------------
CREATE TABLE public.show_checklists (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  items      jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 150),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.show_checklists ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner or mentor can view show checklist" ON public.show_checklists FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR has_mentor_access(user_id));
CREATE POLICY "Owner can add show checklist" ON public.show_checklists FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
CREATE POLICY "Owner can edit show checklist" ON public.show_checklists FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "Owner can remove show checklist" ON public.show_checklists FOR DELETE TO authenticated
  USING (user_id = auth.uid());
REVOKE ALL ON public.show_checklists FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.show_checklists TO authenticated;
GRANT ALL ON public.show_checklists TO service_role;
CREATE TRIGGER update_show_checklists_updated_at BEFORE UPDATE ON public.show_checklists
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Each item: {"group": text, "text": text}. Bad items are refused rather than stored.
CREATE FUNCTION public.show_checklist_items_ok(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(p) = 'array' AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p) i
    WHERE jsonb_typeof(i) <> 'object'
       OR jsonb_typeof(i->'text') IS DISTINCT FROM 'string'
       OR length(btrim(i->>'text')) NOT BETWEEN 1 AND 120
       OR jsonb_typeof(i->'group') IS DISTINCT FROM 'string'
       OR length(btrim(i->>'group')) NOT BETWEEN 1 AND 40) $$;
ALTER TABLE public.show_checklists ADD CONSTRAINT show_checklists_items_ok CHECK (show_checklist_items_ok(items));

-- The starting list: what Colton said he brings (6 Dec), what he already owns, and the first-show shopping list.
CREATE FUNCTION public.show_checklist_default() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_agg(jsonb_build_object('group', g, 'text', t) ORDER BY ord) FROM (VALUES
    (1,  'Always bring',     'Price stickers and pens'),
    (2,  'Always bring',     'Laptop and charger'),
    (3,  'Always bring',     'Fanny pack with change (about $200 in small bills from Travel & Shows)'),
    (4,  'Always bring',     'Backpack'),
    (5,  'Always bring',     'Penny sleeves and toploaders'),
    (6,  'Always bring',     'Phone fully charged + power bank'),
    (7,  'Table and display','Branded tablecloth'),
    (8,  'Table and display','Retractable banner'),
    (9,  'Table and display','Display case with risers (Showcase cards)'),
    (10, 'Table and display','Acrylic card stands and risers for headliner cards'),
    (11, 'Table and display','Bargain Bin boxes with the $5–$20, buy 9 get 1 sign'),
    (12, 'Table and display','Battery clip lights'),
    (13, 'Table and display','Acrylic cleaner and cloth'),
    (14, 'Signs and handouts','Sign holders with the Vault QR, Got Cards? and payments signs'),
    (15, 'Signs and handouts','Business cards'),
    (16, 'Signs and handouts','New-buyer welcome cards with the discount code'),
    (17, 'Signs and handouts','Giveaway prize and a "Follow us to enter" sign'),
    (18, 'Payments',         'Payments sign: PayPal, Cash App, Venmo, cash, card'),
    (19, 'Payments',         'Stripe Tap to Pay tested on the phone'),
    (20, 'Before the show',  'Confirm table size, setup time and table number with the promoter'),
    (21, 'Before the show',  'Price every card going to the table')
  ) v(ord, g, t) $$;

-- The checklist the app shows: the saved one, or the default.
CREATE FUNCTION public.get_show_checklist(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT (auth.uid() = p_user_id OR has_mentor_access(p_user_id) OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;
  SELECT items INTO v FROM show_checklists WHERE user_id = p_user_id;
  RETURN jsonb_build_object('items', COALESCE(v, show_checklist_default()), 'is_default', v IS NULL);
END; $$;

-- ---------------------------------------------------------------------
-- 2. SHOW PLANS
-- ---------------------------------------------------------------------
CREATE TABLE public.show_plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  website_show_id uuid NOT NULL UNIQUE REFERENCES public.website_shows(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  answers         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object' AND length(answers::text) <= 4000),
  research        jsonb CHECK (research IS NULL OR jsonb_typeof(research) = 'object'),
  plan            jsonb CHECK (plan IS NULL OR (jsonb_typeof(plan) = 'object' AND length(plan::text) <= 60000)),
  sources         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sources) = 'array'),
  generated_at    timestamptz,
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX show_plans_user_idx ON public.show_plans (user_id);
ALTER TABLE public.show_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner or mentor can view show plans" ON public.show_plans FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR has_mentor_access(user_id));
CREATE POLICY "Owner can edit show plans" ON public.show_plans FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "Owner can remove show plans" ON public.show_plans FOR DELETE TO authenticated
  USING (user_id = auth.uid());
-- No INSERT policy: rows are made by set_show_plan_answers or the edge function.
REVOKE ALL ON public.show_plans FROM anon;
GRANT SELECT, UPDATE, DELETE ON public.show_plans TO authenticated;
GRANT ALL ON public.show_plans TO service_role;

-- Owner edits from the app may change plan (checklist ticks, post wording) and answers only.
CREATE FUNCTION public.show_plans_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' AND current_setting('endzone.show_plan_fn', true) IS DISTINCT FROM 'on' THEN
    IF NEW.user_id <> OLD.user_id OR NEW.website_show_id <> OLD.website_show_id
       OR NEW.status IS DISTINCT FROM OLD.status OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.research IS DISTINCT FROM OLD.research OR NEW.sources IS DISTINCT FROM OLD.sources
       OR NEW.generated_at IS DISTINCT FROM OLD.generated_at THEN
      RAISE EXCEPTION 'Only plan wording, checklist ticks and answers can be edited here';
    END IF;
  END IF;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  RETURN NEW;
END; $$;
CREATE TRIGGER show_plans_guard BEFORE UPDATE ON public.show_plans FOR EACH ROW EXECUTE FUNCTION public.show_plans_guard();

-- ---------------------------------------------------------------------
-- 3. AI RUNS (log + caps)
-- ---------------------------------------------------------------------
CREATE TABLE public.show_plan_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  website_show_id uuid REFERENCES public.website_shows(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  model           text,
  input_tokens    integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens   integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  web_searches    integer CHECK (web_searches IS NULL OR web_searches >= 0),
  ok              boolean,            -- NULL while running
  error           text
);
CREATE INDEX show_plan_runs_user_created ON public.show_plan_runs (user_id, created_at DESC);
ALTER TABLE public.show_plan_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view their own show plan runs" ON public.show_plan_runs FOR SELECT TO authenticated
  USING (user_id = auth.uid());
REVOKE ALL ON public.show_plan_runs FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.show_plan_runs FROM authenticated;
GRANT SELECT ON public.show_plan_runs TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.show_plan_runs TO service_role;

-- Start a run if under the caps: p_month_cap runs per calendar month (ET) and p_show_day_cap per show per day.
-- Returns the run id, or 'month' / 'show_day' text in limited. Service role only.
CREATE FUNCTION public.claim_show_plan_run(p_user uuid, p_show uuid, p_month_cap integer, p_show_day_cap integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_month_start timestamptz := date_trunc('month', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York';
  v_day_start   timestamptz := date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York';
  v_id uuid;
BEGIN
  IF p_user IS NULL OR p_show IS NULL OR p_month_cap < 1 OR p_show_day_cap < 1 THEN
    RAISE EXCEPTION 'claim_show_plan_run: bad arguments';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('show_plan_runs:' || p_user::text, 0));
  IF (SELECT count(*) FROM show_plan_runs WHERE user_id = p_user AND created_at >= v_month_start) >= p_month_cap THEN
    RETURN jsonb_build_object('limited', 'month');
  END IF;
  IF (SELECT count(*) FROM show_plan_runs WHERE user_id = p_user AND website_show_id = p_show AND created_at >= v_day_start) >= p_show_day_cap THEN
    RETURN jsonb_build_object('limited', 'show_day');
  END IF;
  INSERT INTO show_plan_runs (user_id, website_show_id) VALUES (p_user, p_show) RETURNING id INTO v_id;
  RETURN jsonb_build_object('run_id', v_id);
END; $$;

CREATE FUNCTION public.finish_show_plan_run(p_run uuid, p_ok boolean, p_model text, p_in integer, p_out integer,
                                             p_searches integer, p_error text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE show_plan_runs SET ok = p_ok, model = p_model, input_tokens = p_in, output_tokens = p_out,
         web_searches = p_searches, error = left(p_error, 500)
  WHERE id = p_run $$;

-- ---------------------------------------------------------------------
-- 4. TASKS FROM APPROVED PLANS
-- ---------------------------------------------------------------------
ALTER TABLE public.tasks ADD COLUMN show_plan_id uuid REFERENCES public.show_plans(id) ON DELETE CASCADE;
CREATE INDEX tasks_show_plan_idx ON public.tasks (show_plan_id) WHERE show_plan_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 5. FUNCTIONS
-- ---------------------------------------------------------------------
-- The app saves Colton's answers (and makes the plan row) before asking for a plan. Owner only.
CREATE FUNCTION public.set_show_plan_answers(p_show uuid, p_answers jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_show website_shows%ROWTYPE; v_id uuid;
BEGIN
  SELECT * INTO v_show FROM website_shows WHERE id = p_show;
  IF NOT FOUND OR v_show.user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF v_show.kind <> 'table' THEN RAISE EXCEPTION 'Show Planner is for shows where you have a table'; END IF;
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Answers must be an object'; END IF;
  INSERT INTO show_plans (user_id, website_show_id, answers) VALUES (v_show.user_id, p_show, p_answers)
  ON CONFLICT (website_show_id) DO UPDATE SET answers = EXCLUDED.answers
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

-- What the edge function gives Claude: the show, the answers, the checklist, and what sells and is wanted.
-- Service role only. Collector names and emails never leave the database: counts and player names only.
CREATE FUNCTION public.show_plan_context(p_user uuid, p_show uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_show website_shows%ROWTYPE; v_today date := (now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT * INTO v_show FROM website_shows WHERE id = p_show AND user_id = p_user;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'today', v_today,
    'show', jsonb_build_object('name', v_show.name, 'location', v_show.location, 'start_date', v_show.start_date,
                               'end_date', v_show.end_date, 'start_time', v_show.start_time, 'link', v_show.link,
                               'days_until', v_show.start_date - v_today),
    'answers', COALESCE((SELECT answers FROM show_plans WHERE website_show_id = p_show), '{}'::jsonb),
    'checklist', COALESCE((SELECT items FROM show_checklists WHERE user_id = p_user), show_checklist_default()),
    -- best-selling players over the last 120 days (show card sales, any channel)
    'top_sellers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('player', player, 'sport', sport, 'sales', n) ORDER BY n DESC, player)
      FROM (SELECT min(btrim(c.player_name)) AS player, min(c.sport) AS sport, count(*) AS n
            FROM transactions t JOIN show_cards c ON c.id = t.show_card_id
            WHERE t.user_id = p_user AND NOT COALESCE(t.deleted, false) AND t.transaction_type = 'show_card_sale'
              AND t.transaction_date >= now() - interval '120 days'
            GROUP BY lower(btrim(c.player_name)) ORDER BY 3 DESC LIMIT 10) s), '[]'::jsonb),
    -- players that Collector's Vault members chase (verified members only)
    'vault_chased', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('player', name, 'collectors', n) ORDER BY n DESC, name)
      FROM (SELECT min(cr.value) AS name, count(DISTINCT cr.collector_id) AS n
            FROM web_pc_criteria cr JOIN web_collectors w ON w.id = cr.collector_id
            WHERE cr.kind = 'player' AND w.verified_at IS NOT NULL AND w.owner_user_id = p_user
            GROUP BY cr.value_key ORDER BY 2 DESC, 1 LIMIT 10) v), '[]'::jsonb),
    -- his Most Wanted top targets on the website
    'most_wanted_top', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('player', player_name, 'sport', sport, 'note', stamp) ORDER BY top_rank)
      FROM website_wanted WHERE user_id = p_user AND top_rank IS NOT NULL), '[]'::jsonb));
END; $$;

-- The edge function saves a fresh draft. Regenerating sends an approved plan back to draft; the tasks from the
-- earlier approval stay until he approves again.
CREATE FUNCTION public.save_show_plan_draft(p_user uuid, p_show uuid, p_research jsonb, p_plan jsonb, p_sources jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM website_shows WHERE id = p_show AND user_id = p_user) THEN RAISE EXCEPTION 'Not allowed'; END IF;
  INSERT INTO show_plans (user_id, website_show_id, status, research, plan, sources, generated_at)
  VALUES (p_user, p_show, 'draft', p_research, p_plan, COALESCE(p_sources, '[]'::jsonb), now())
  ON CONFLICT (website_show_id) DO UPDATE
    SET status = 'draft', research = EXCLUDED.research, plan = EXCLUDED.plan, sources = EXCLUDED.sources,
        generated_at = now(), approved_at = NULL
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

-- Approve: save the (possibly edited) plan and put its timeline into To Do. Owner only.
-- Timeline items: {"days_before": int (-1 = the day after), "title": text, "notes": text, "facebook": text, "instagram": text}.
-- A step with a post draft gets "Post drafts are in Show Planner." added to its task notes.
-- Due date = show start - days_before (the day after = end date + 1), never earlier than today.
CREATE FUNCTION public.approve_show_plan(p_plan uuid, p_content jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row   show_plans%ROWTYPE;
  v_show  website_shows%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'America/New_York')::date;
  v_item  jsonb;
  v_due   date;
  v_days  integer;
  v_n     integer := 0;
  v_notes text;
BEGIN
  SELECT * INTO v_row FROM show_plans WHERE id = p_plan FOR UPDATE;
  IF NOT FOUND OR v_row.user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF jsonb_typeof(p_content) IS DISTINCT FROM 'object' OR jsonb_typeof(p_content->'timeline') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'The plan has no timeline';
  END IF;
  IF jsonb_array_length(p_content->'timeline') > 30 THEN RAISE EXCEPTION 'Too many timeline items'; END IF;
  SELECT * INTO v_show FROM website_shows WHERE id = v_row.website_show_id;

  PERFORM set_config('endzone.show_plan_fn', 'on', true);
  UPDATE show_plans SET plan = p_content, status = 'approved', approved_at = now() WHERE id = p_plan;
  PERFORM set_config('endzone.show_plan_fn', 'off', true);

  DELETE FROM tasks WHERE show_plan_id = p_plan AND done_at IS NULL;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_content->'timeline') LOOP
    CONTINUE WHEN jsonb_typeof(v_item->'title') IS DISTINCT FROM 'string' OR btrim(v_item->>'title') = '';
    v_days := CASE WHEN jsonb_typeof(v_item->'days_before') = 'number' THEN (v_item->>'days_before')::numeric::integer ELSE 0 END;
    v_due := CASE WHEN v_days < 0 THEN COALESCE(v_show.end_date, v_show.start_date) - v_days
                  ELSE v_show.start_date - v_days END;
    IF v_due < v_today THEN v_due := v_today; END IF;
    v_notes := btrim(COALESCE(v_item->>'notes', ''));
    IF btrim(COALESCE(v_item->>'facebook', '')) <> '' OR btrim(COALESCE(v_item->>'instagram', '')) <> '' THEN
      v_notes := btrim(v_notes || ' Post drafts are in Show Planner.');
    END IF;
    INSERT INTO tasks (user_id, created_by, title, notes, due_date, show_plan_id)
    VALUES (v_row.user_id, auth.uid(), left(btrim(v_item->>'title'), 120), NULLIF(left(v_notes, 1000), ''), v_due, p_plan);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END; $$;

-- ---------------------------------------------------------------------
-- 6. GRANTS
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.claim_show_plan_run(uuid, uuid, integer, integer), public.finish_show_plan_run(uuid, boolean, text, integer, integer, integer, text),
  public.show_plan_context(uuid, uuid), public.save_show_plan_draft(uuid, uuid, jsonb, jsonb, jsonb),
  public.set_show_plan_answers(uuid, jsonb), public.approve_show_plan(uuid, jsonb), public.get_show_checklist(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_show_plan_run(uuid, uuid, integer, integer), public.finish_show_plan_run(uuid, boolean, text, integer, integer, integer, text),
  public.show_plan_context(uuid, uuid), public.save_show_plan_draft(uuid, uuid, jsonb, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_show_plan_answers(uuid, jsonb), public.approve_show_plan(uuid, jsonb),
  public.get_show_checklist(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.show_checklist_default(), public.show_checklist_items_ok(jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. FOLLOW-UPS (applied to production 6 Dec 2026 right after the above, as 0042b and 0042c)
-- ---------------------------------------------------------------------
-- Supabase's default privileges also granted INSERT/TRUNCATE on show_plans to authenticated. RLS already blocked
-- inserts (no INSERT policy); take the grant away so plans are only made by the functions.
REVOKE INSERT, TRUNCATE, REFERENCES, TRIGGER ON public.show_plans FROM authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.show_checklists FROM authenticated;
-- Pin search_path on the two helper functions (security advisor 0011).
ALTER FUNCTION public.show_checklist_default() SET search_path = public;
ALTER FUNCTION public.show_checklist_items_ok(jsonb) SET search_path = public;
