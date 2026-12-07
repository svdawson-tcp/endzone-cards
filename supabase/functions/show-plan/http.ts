// show-plan's own copy of the small HTTP helpers that read-card uses (CORS for the EndZone app, JSON replies,
// the service-role client), so this function deploys on its own without importing another function's folder.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = [
  /^https:\/\/endzone-cards\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--endzone-cards\.netlify\.app$/,
  /^http:\/\/localhost:\d+$/,
];

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const ok = ALLOWED_ORIGINS.some((re) => re.test(origin));
  return {
    ...(ok ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

export function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json" },
  });
}

export function adminClient() {
  const url = Deno.env.get("SUPABASE_URL")!;
  let key: string | undefined;
  try {
    key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}")["default"];
  } catch { /* fall back to the legacy key */ }
  key ??= Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) throw new Error("No Supabase secret key in the function environment");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
