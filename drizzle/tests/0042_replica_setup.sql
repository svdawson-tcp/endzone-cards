-- Minimal scratch replica for 0042 (Show Planner): Supabase roles, auth.uid()/auth.role(), and the tables 0042
-- touches, with production RLS on tasks and website_shows. Run on an empty database, then 0042, then the tests:
--   psql -v ON_ERROR_STOP=1 -f drizzle/tests/0042_replica_setup.sql
--   psql -v ON_ERROR_STOP=1 -f drizzle/migrations/0042_show_planner.sql
--   psql -v ON_ERROR_STOP=1 -f drizzle/tests/0042_show_planner_tests.sql
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claims', true)::json->>'role', '') $$;
GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO anon, authenticated, service_role;
GRANT SELECT ON auth.users TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

CREATE TABLE public.mentor_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), mentor_user_id uuid NOT NULL, mentee_user_id uuid NOT NULL,
  access_level text, is_active boolean DEFAULT true, expires_at timestamptz);
CREATE FUNCTION public.has_mentor_access(_mentee_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.mentor_access WHERE mentor_user_id = auth.uid() AND mentee_user_id = _mentee_user_id
    AND is_active = true AND (expires_at IS NULL OR expires_at > now())) $$;

-- website_shows as in 0010 + 0036
CREATE TABLE public.website_shows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL, location text, start_date date NOT NULL, end_date date, kind text NOT NULL DEFAULT 'buying',
  start_time text, link text, approved boolean NOT NULL DEFAULT true, source text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.website_shows ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner or mentor can view website shows" ON public.website_shows FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR has_mentor_access(user_id));

-- tasks as in 0031 (table, RLS, guard)
CREATE TABLE public.tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  due_date date, urgent boolean NOT NULL DEFAULT false, done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner or mentor can view tasks" ON public.tasks
  FOR SELECT USING ((auth.uid() = user_id) OR has_mentor_access(user_id));
CREATE POLICY "Owner edits any task, mentor edits the ones he added" ON public.tasks
  FOR UPDATE USING ((auth.uid() = user_id) OR (has_mentor_access(user_id) AND created_by = auth.uid()))
  WITH CHECK ((auth.uid() = user_id) OR (has_mentor_access(user_id) AND created_by = auth.uid()));
CREATE FUNCTION public.tasks_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.title := btrim(NEW.title);
  NEW.notes := NULLIF(btrim(NEW.notes), '');
  IF TG_OP = 'INSERT' THEN
    IF NEW.done_at IS NOT NULL AND auth.uid() IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'Only % can mark a task done', 'the list owner';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.user_id <> OLD.user_id OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'A task cannot move to another list';
  END IF;
  IF NEW.done_at IS DISTINCT FROM OLD.done_at AND auth.uid() IS DISTINCT FROM NEW.user_id
     AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only % can mark a task done', 'the list owner';
  END IF;
  NEW.created_at := OLD.created_at;
  NEW.updated_at := now();
  RETURN NEW;
END; $$;
CREATE TRIGGER tasks_guard BEFORE INSERT OR UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION public.tasks_guard();

-- just the columns show_plan_context reads
CREATE TABLE public.show_cards (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, player_name text NOT NULL, sport text);
CREATE TABLE public.transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, transaction_type text NOT NULL,
  show_card_id uuid, revenue numeric, transaction_date timestamptz, deleted boolean DEFAULT false);
CREATE TABLE public.web_collectors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL, email text NOT NULL, verified_at timestamptz);
CREATE TABLE public.web_pc_criteria (collector_id uuid NOT NULL, kind text NOT NULL, value text NOT NULL, value_key text NOT NULL);
CREATE TABLE public.website_wanted (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, sport text, player_name text NOT NULL,
  top_rank integer, stamp text);
