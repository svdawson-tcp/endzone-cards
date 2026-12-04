// The Collector's Vault (migration 0041): every call from cssportscards.com for PC saves, sign-in and the Vault.
// POST JSON { action, ... }. Signed-in calls carry { session } (the token from "verify", kept in the browser).
// Collectors are not Supabase Auth users: links and sessions are random tokens, stored only as sha256 hashes.
// Deployed with verify_jwt false (public site; the publishable key is not a login).
import { COLTON, adminClient, button, cors, dbError, esc, fail, isEmail, isToken, isUuid, json, layout, newToken, readJson, sendEmail, siteFor } from "../_shop/shared.ts";

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const FLAGS = new Set(["rookie", "numbered", "auto", "graded"]);
const DIGESTS = new Set(["2d", "weekly", "off"]);
const PUBLIC_EVENTS = new Set(["pc_add", "pc_remove", "prompt_shown", "prompt_dismissed", "vault_view", "digest_click", "wanted_click"]);

const MESSAGES: Record<string, [number, string]> = {
  BAD_EMAIL: [400, "Please check your email address."],
  TOO_MANY: [429, "Too many sign-in links. Please wait a bit and try again."],
  LINK_INVALID: [400, "That link has already been used or isn't valid. Ask for a new one below."],
  LINK_EXPIRED: [400, "That link expired (links last 30 minutes). Ask for a new one below."],
  SESSION_INVALID: [401, "Please sign in again."],
  NEED_A_PLAYER: [400, "Pick at least one player you collect."],
  BAD_CRITERIA: [400, "Something was off with your choices. Please try again."],
  CARD_NOT_FOUND: [404, "That card isn't available any more."],
  PC_FULL: [400, "Your PC is full (200 cards). Remove a few first."],
  NOT_SET_UP: [503, "The Vault isn't open yet."],
};

function dbFail(req: Request, e: { message?: string } | null) {
  const [code] = dbError(e);
  const known = MESSAGES[code];
  if (!known) console.error("vault db error", e?.message);
  return fail(req, known?.[0] ?? 500, code.toLowerCase(), known?.[1] ?? "Something went wrong. Please try again.");
}

function cleanList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const s = x.replace(/\s+/g, " ").trim().slice(0, 60);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** Criteria from the browser → the shape web_vault_apply_criteria reads. null if no player. */
function cleanCriteria(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const players = cleanList(c.players, 12);
  if (!players.length) return null;
  const ceiling = typeof c.ceiling === "number" && c.ceiling >= 1 && c.ceiling <= 100000 ? Math.round(c.ceiling * 100) / 100 : null;
  return {
    players,
    sets: cleanList(c.sets, 8),
    flags: Array.isArray(c.flags) ? [...new Set(c.flags.filter((f) => typeof f === "string" && FLAGS.has(f)))] : [],
    ceiling,
  };
}

function linkEmail(site: string, token: string, isNew: boolean): { subject: string; html: string } {
  const href = `${site}/vault?t=${encodeURIComponent(token)}`;
  if (isNew) {
    return {
      subject: "Confirm your Collector's Vault",
      html: layout("Your Collector's Vault is almost ready",
        `<p>Tap below to confirm your email and open your Vault. You'll see every card we have that fits your PC, and we'll let you know when new ones come in.</p>
<p>${button(href, "OPEN MY VAULT", "#1FA39A")}</p>
<p style="color:#666;font-size:14px">This link works once and lasts 30 minutes. If you didn't ask for it, just ignore this email and nothing happens.</p>`),
    };
  }
  return {
    subject: "Your Collector's Vault sign-in link",
    html: layout("Sign in to your Vault",
      `<p>Tap below to sign in on this device.</p>
<p>${button(href, "SIGN IN", "#1FA39A")}</p>
<p style="color:#666;font-size:14px">This link works once and lasts 30 minutes. If you didn't ask for it, you can ignore this email.</p>`),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return fail(req, 405, "method_not_allowed", "POST only.");
  const body = await readJson(req);
  if (!body || typeof body.action !== "string") return fail(req, 400, "bad_request", "Missing action.");
  const admin = adminClient();
  const action = body.action;

  // ---------- no sign-in needed
  if (action === "suggest") {
    const ids = Array.isArray(body.cards) ? body.cards.filter(isUuid).slice(0, 25) : [];
    if (!ids.length) return fail(req, 400, "bad_request", "No cards.");
    const { data, error } = await admin.rpc("web_pc_suggest", { p_cards: ids });
    return error ? dbFail(req, error) : json(req, 200, data);
  }

  if (action === "request_link") {
    if (!isEmail(body.email)) return fail(req, 400, "bad_email", MESSAGES.BAD_EMAIL[1]);
    let payload: Record<string, unknown> | null = null;
    if (body.criteria !== undefined || body.saves !== undefined) {
      const criteria = cleanCriteria(body.criteria);
      if (body.criteria !== undefined && !criteria) return fail(req, 400, "need_a_player", MESSAGES.NEED_A_PLAYER[1]);
      payload = {
        criteria,
        saves: Array.isArray(body.saves) ? body.saves.filter(isUuid).slice(0, 50) : [],
        digest: typeof body.digest === "string" && DIGESTS.has(body.digest) ? body.digest : "off",
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : null,
      };
    }
    const token = newToken();
    const ip = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
    const { data, error } = await admin.rpc("web_vault_request_link", {
      p_email: String(body.email).trim(), p_token_hash: await sha256(token), p_payload: payload,
      p_ip_hash: ip ? await sha256(`cs-vault:${ip}`) : null,
    });
    if (error) return dbFail(req, error);
    const r = data as { new: boolean; verified: boolean };
    const mail = linkEmail(siteFor(req), token, !r.verified);
    const sent = await sendEmail({ to: String(body.email).trim().toLowerCase(), subject: mail.subject, html: mail.html, replyTo: COLTON });
    if (!sent) return fail(req, 502, "email_failed", "We couldn't send the email just now. Please try again in a minute.");
    // Same answer for new and existing emails.
    return json(req, 200, { ok: true });
  }

  if (action === "verify") {
    if (!isToken(body.token)) return fail(req, 400, "link_invalid", MESSAGES.LINK_INVALID[1]);
    const session = newToken();
    const { data: id, error } = await admin.rpc("web_vault_verify", {
      p_token_hash: await sha256(String(body.token)), p_session_hash: await sha256(session),
    });
    if (error) return dbFail(req, error);
    const { data: vault, error: e2 } = await admin.rpc("web_vault_get", { p_collector: id });
    if (e2) return dbFail(req, e2);
    return json(req, 200, { session, vault });
  }

  if (action === "unsubscribe") {
    if (typeof body.u !== "string" || !/^[0-9a-f]{64}$/.test(body.u)) return fail(req, 400, "link_invalid", MESSAGES.LINK_INVALID[1]);
    const { data, error } = await admin.rpc("web_vault_unsubscribe", { p_unsub: body.u });
    if (error) return dbFail(req, error);
    const email = String(data);
    const masked = email.replace(/^(.)(.*)(@.*)$/, (_m, a: string, b: string, c: string) => a + "*".repeat(Math.min(b.length, 6)) + c);
    return json(req, 200, { ok: true, email: masked });
  }

  // ---------- events: signed in or anonymous
  let collector: string | null = null;
  if (isToken(body.session)) {
    const { data, error } = await admin.rpc("web_vault_session", { p_session_hash: await sha256(String(body.session)) });
    if (!error) collector = data as string;
    else if (action !== "event") return dbFail(req, error);
  }

  if (action === "event") {
    if (typeof body.event !== "string" || !PUBLIC_EVENTS.has(body.event)) return fail(req, 400, "bad_request", "Unknown event.");
    const anon = typeof body.anon === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(body.anon) ? body.anon : null;
    await admin.rpc("web_vault_event", {
      p_event: body.event, p_collector: collector, p_anon: anon,
      p_card: isUuid(body.card_id) ? body.card_id : null,
      p_detail: typeof body.detail === "string" ? body.detail.slice(0, 120) : null,
    });
    return json(req, 200, { ok: true });
  }

  // ---------- signed in only
  if (!collector) return fail(req, 401, "session_invalid", MESSAGES.SESSION_INVALID[1]);

  if (action === "vault") {
    const { data, error } = await admin.rpc("web_vault_get", { p_collector: collector });
    return error ? dbFail(req, error) : json(req, 200, data);
  }

  if (action === "save") {
    if (!isUuid(body.card_id)) return fail(req, 400, "bad_request", "No card.");
    const { data, error } = await admin.rpc("web_vault_save", { p_collector: collector, p_card: body.card_id, p_on: body.on !== false });
    return error ? dbFail(req, error) : json(req, 200, { ok: true, count: data });
  }

  if (action === "update") {
    const p: Record<string, unknown> = {};
    if (body.criteria !== undefined) {
      const c = cleanCriteria(body.criteria);
      if (!c) return fail(req, 400, "need_a_player", MESSAGES.NEED_A_PLAYER[1]);
      p.criteria = c;
    }
    if (typeof body.digest === "string" && DIGESTS.has(body.digest)) p.digest = body.digest;
    if (typeof body.name === "string") p.name = body.name.trim().slice(0, 60);
    const { error } = await admin.rpc("web_vault_update", { p_collector: collector, p });
    if (error) return dbFail(req, error);
    const { data, error: e2 } = await admin.rpc("web_vault_get", { p_collector: collector });
    return e2 ? dbFail(req, e2) : json(req, 200, data);
  }

  if (action === "signout") {
    await admin.rpc("web_vault_signout", { p_session_hash: await sha256(String(body.session)) });
    return json(req, 200, { ok: true });
  }

  return fail(req, 400, "bad_request", `Unknown action ${esc(action)}.`);
});
