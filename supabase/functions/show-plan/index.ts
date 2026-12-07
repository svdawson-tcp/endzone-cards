// EndZone "show-plan" Edge Function (0042 Show Planner) — see planner.ts for what Claude is asked and how answers are checked.
//
// Called by Show Planner with the signed-in user's session, after the app saves Colton's answers:
//   POST { show_id: <website_shows.id> }
//   → 200 { plan_id, plan, sources }   | 401 | 400 | 403 | 429 { error: "month_limit" | "show_day_limit" } | 502
//
// Only the show's owner can build a plan (the mentor reads plans in the app). Every run is logged in
// show_plan_runs through claim_show_plan_run(), which also enforces the caps. Secrets: ANTHROPIC_API_KEY.
import { adminClient, cors, json } from "../read-card/card_reader.ts";
import { buildPlan, type Context, MODEL, MONTH_CAP, research, SHOW_DAY_CAP, type Usage } from "./planner.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { error: "method_not_allowed" });

  const admin = adminClient();
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(req, 401, { error: "not_signed_in" });
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) return json(req, 401, { error: "not_signed_in" });
  const userId = userData.user.id;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(req, 400, { error: "bad_request" });
  }
  const showId = typeof body.show_id === "string" && UUID.test(body.show_id) ? body.show_id : null;
  if (!showId) return json(req, 400, { error: "bad_request" });

  // The show must be the caller's own TABLE show.
  const { data: show } = await admin.from("website_shows").select("id, user_id, kind").eq("id", showId).maybeSingle();
  if (!show || show.user_id !== userId) return json(req, 403, { error: "not_allowed" });
  if (show.kind !== "table") return json(req, 400, { error: "not_a_table_show" });

  const { data: claim, error: claimErr } = await admin.rpc("claim_show_plan_run", {
    p_user: userId, p_show: showId, p_month_cap: MONTH_CAP, p_show_day_cap: SHOW_DAY_CAP,
  });
  if (claimErr) {
    console.error("claim_show_plan_run failed:", claimErr.message);
    return json(req, 502, { error: "plan_failed" });
  }
  if (claim?.limited === "month") return json(req, 429, { error: "month_limit" });
  if (claim?.limited === "show_day") return json(req, 429, { error: "show_day_limit" });
  const runId = claim?.run_id as string;

  const usage: Usage = { input: 0, output: 0, searches: 0 };
  try {
    const { data: ctx, error: ctxErr } = await admin.rpc("show_plan_context", { p_user: userId, p_show: showId });
    if (ctxErr || !ctx) throw new Error(`context: ${ctxErr?.message ?? "no show"}`);
    const context = ctx as Context;

    const found = await research(context, usage);
    const plan = await buildPlan(context, found.notes, found.urls, usage);
    const sources = [...found.urls.entries()].slice(0, 25).map(([url, title]) => ({ url, title }));

    const { data: planId, error: saveErr } = await admin.rpc("save_show_plan_draft", {
      p_user: userId, p_show: showId, p_research: { notes: found.notes }, p_plan: plan, p_sources: sources,
    });
    if (saveErr) throw new Error(`save: ${saveErr.message}`);

    await admin.rpc("finish_show_plan_run", {
      p_run: runId, p_ok: true, p_model: MODEL, p_in: usage.input, p_out: usage.output, p_searches: usage.searches, p_error: null,
    });
    return json(req, 200, { plan_id: planId, plan, sources });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("show-plan failed:", msg);
    await admin.rpc("finish_show_plan_run", {
      p_run: runId, p_ok: false, p_model: MODEL, p_in: usage.input, p_out: usage.output, p_searches: usage.searches, p_error: msg,
    });
    return json(req, 502, { error: "plan_failed" });
  }
});
