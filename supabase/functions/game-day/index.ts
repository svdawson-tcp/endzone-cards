// game-day — the server side of cssportscards.com/games (Game Day step 2, migration 0047).
// The page only shows things; this function deals, keeps the clock (in the database), decides who won and emails
// the prize code. Actions (POST JSON {action, ...}):
//   status  {device}                     → which games are on, runs left today
//   roster  {}                           → 6 football cards from the Case to run with (Breakaway)
//   start   {game, device, runner?}      → a new run (Higher or Lower: 10 pairs dealt and kept in the database)
//   deal    {run}                        → put the current pair on the clock; returns photo links for it
//   pick    {run, round, side}           → right or wrong, with both cards' names and prices
//   finish  {run, result: td|tackled}    → Breakaway stage result (a too-fast touchdown is refused)
//   choice  {run, risk}                  → after 5 in a row / a Rookie TD: cash out or go for 10%
//   claim   {run, email, opt_in}         → issue the prize code (one per email per week) and email it
// GET ?img=<run>.<round>.<side> streams the photo of a pair on the clock, so the page never sees the card's
// storage address (which the public card list ties to its price).
import { adminClient, cors, dbError, esc, fail, isEmail, isUuid, json, layout, button, readJson, sendEmail, SITE, COLTON } from "../_shop/shared.ts";

const PHOTO_PREFIX = "/storage/v1/object/public/show_cards/";

type Shop = {
  id: string; player_name: string; year: string | null; brand: string | null; set_name: string | null;
  condition: string | null; sport: string | null; team: string | null; price: number; photo_front_url: string;
  rookie: boolean; autograph: boolean; parallel: string | null; serial_number: string | null; in_bin: boolean;
};
type Card = { id: string; n: string; line: string; tags: string; price: number; bin: boolean; img: string };

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cardOf(r: Shop): Card {
  const tags: string[] = [];
  if (r.rookie) tags.push("RC");
  if (r.autograph) tags.push("AUTO");
  if (r.serial_number && r.serial_number.indexOf("/") > 0) tags.push("#/" + r.serial_number.split("/")[1]);
  if (r.condition && /PSA|BGS|SGC|CGC/i.test(r.condition)) tags.push(r.condition);
  return {
    id: r.id, n: r.player_name, line: [r.year, r.set_name || r.brand, r.parallel].filter(Boolean).join(" "),
    tags: tags.join(" · "), price: Number(r.price), bin: !!r.in_bin, img: r.photo_front_url,
  };
}

function rand(n: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] % n;
}
function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** One pair from a section: different players, prices 15–60% apart, not used this run; skips recently seen
 *  cards first, then allows them. Same rules the preview was tested with (300 runs, 0 rule breaks). */
function findPair(list: Card[], used: Set<string>, seen: Set<string>): [Card, Card] | null {
  for (let pass = 0; pass < 2; pass++) {
    const pool = shuffle(list.filter((c) => !used.has(c.id) && (pass === 1 || !seen.has(c.id))));
    for (const a of pool) {
      for (const b of pool) {
        if (b === a || b.n === a.n || b.price === a.price) continue;
        const r = Math.max(a.price, b.price) / Math.min(a.price, b.price);
        if (r >= 1.15 && r <= 1.6) return rand(2) ? [a, b] : [b, a];
      }
    }
  }
  return null;
}

function dealRun(cards: Card[], seen: Set<string>) {
  const pools = { bin: cards.filter((c) => c.bin), cas: cards.filter((c) => !c.bin) };
  const plan = shuffle<"bin" | "cas">(["bin", "bin", "bin", "bin", "bin", "bin", "cas", "cas", "cas", "cas"]);
  const used = new Set<string>();
  const pairs = [];
  for (const k of plan) {
    const p = findPair(pools[k], used, seen) ?? findPair(pools[k === "bin" ? "cas" : "bin"], used, seen);
    if (!p) return null;
    used.add(p[0].id); used.add(p[1].id);
    pairs.push({ a: p[0], b: p[1], hi: p[0].price > p[1].price ? 0 : 1 });
  }
  return { pairs };
}

function initials(name: string): string {
  const w = name.replace(/[^A-Za-z .'-]/g, "").split(/\s+/).filter((x) => /^[A-Za-z]/.test(x) && !/^(jr|sr|ii|iii|iv)\.?$/i.test(x));
  return ((w[0]?.[0] ?? "") + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase() || "CS";
}

// deno-lint-ignore no-explicit-any
async function footballCase(admin: any): Promise<Shop[]> {
  const { data, error } = await admin.rpc("get_shop_cards");
  if (error) throw error;
  return ((data ?? []) as Shop[]).filter((r) => !r.in_bin && /football/i.test(r.sport ?? "") && r.photo_front_url && Number(r.price) > 0);
}

function rosterCard(r: Shop) {
  return { id: r.id, n: r.player_name, team: r.team ?? "", ini: initials(r.player_name),
    line: cardOf(r).line + (cardOf(r).tags ? " · " + cardOf(r).tags : ""), price: Number(r.price), img: r.photo_front_url };
}

const GAMES = new Set(["higher_lower", "breakaway"]);
const isDevice = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]{16,64}$/.test(v);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  const admin = adminClient();

  // ---- photo of the pair on the clock
  if (req.method === "GET") {
    const m = (new URL(req.url).searchParams.get("img") ?? "").match(/^([0-9a-f-]{36})\.(\d)\.([01])$/i);
    if (!m) return new Response("Not found", { status: 404 });
    const { data: url } = await admin.rpc("web_game_hl_photo", { p_run: m[1], p_round: Number(m[2]), p_side: Number(m[3]) });
    if (typeof url !== "string" || !url.includes(PHOTO_PREFIX)) return new Response("Not found", { status: 404 });
    // A smaller copy when the image service has it; the original otherwise.
    const small = url.replace("/storage/v1/object/public/", "/storage/v1/render/image/public/") + "?width=420&quality=75";
    let res = await fetch(small).catch(() => null);
    if (!res || !res.ok) res = await fetch(url).catch(() => null);
    if (!res || !res.ok || !res.body) return new Response("Not found", { status: 404 });
    return new Response(res.body, {
      headers: { "Content-Type": res.headers.get("content-type") ?? "image/jpeg", "Cache-Control": "private, no-store" },
    });
  }
  if (req.method !== "POST") return fail(req, 405, "method_not_allowed", "Not allowed.");

  const b = await readJson(req);
  const action = String(b?.action ?? "");
  const { data: settings } = await admin.from("website_settings").select("owner_user_id").limit(1).maybeSingle();
  if (!settings) return fail(req, 503, "off", "Game Day isn't open right now.");
  const owner = settings.owner_user_id as string;

  try {
    if (action === "status") {
      if (!isDevice(b?.device)) return fail(req, 400, "bad_request", "Please refresh the page.");
      const { data, error } = await admin.rpc("web_game_status", { p_user_id: owner, p_device: await sha256("cs-gd:" + b!.device) });
      if (error) throw error;
      return json(req, 200, data);
    }

    if (action === "roster") {
      const list = shuffle(await footballCase(admin));
      const seen = new Set<string>();
      const out = [];
      for (const r of list) {
        if (seen.has(r.player_name)) continue;
        seen.add(r.player_name);
        out.push(rosterCard(r));
        if (out.length === 6) break;
      }
      return json(req, 200, { runners: out });
    }

    if (action === "start") {
      const game = String(b?.game ?? "");
      if (!GAMES.has(game) || !isDevice(b?.device)) return fail(req, 400, "bad_request", "Please refresh the page.");
      const device = await sha256("cs-gd:" + b!.device);
      const ip = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
      const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const net = ip ? await sha256(`cs-gd-net:${day}:${ip}`) : null;

      let deal: Record<string, unknown>;
      let runner: ReturnType<typeof rosterCard> | null = null;
      if (game === "higher_lower") {
        const { data: rows, error } = await admin.rpc("get_shop_cards");
        if (error) throw error;
        const cards = ((rows ?? []) as Shop[]).filter((r) => r.photo_front_url?.includes(PHOTO_PREFIX) && Number(r.price) > 0).map(cardOf);
        const { data: recent } = await admin.rpc("web_game_recent_cards", { p_device: device });
        const d = dealRun(cards, new Set((recent ?? []) as string[]));
        if (!d) return fail(req, 503, "no_cards", "We couldn't deal a game right now. Please try again later.");
        deal = d;
      } else {
        if (!isUuid(b?.runner)) return fail(req, 400, "bad_request", "Pick a runner first.");
        const r = (await footballCase(admin)).find((x) => x.id === b!.runner);
        if (!r) return fail(req, 409, "runner_gone", "That card just left the Case. Pick another runner.");
        runner = rosterCard(r);
        deal = { seed: crypto.getRandomValues(new Uint32Array(1))[0], runner: runner.id };
      }
      const { data, error } = await admin.rpc("web_game_start", { p_user_id: owner, p_game: game, p_device: device, p_net: net, p_deal: deal });
      if (error) throw error;
      if (!data?.ok) return json(req, 200, data);
      return json(req, 200, { ok: true, run: data.run, left: data.left, ...(game === "breakaway" ? { seed: deal.seed, runner } : {}) });
    }

    if (!isUuid(b?.run)) return fail(req, 400, "bad_request", "Please refresh the page.");
    const run = b!.run as string;

    if (action === "deal") {
      const { data, error } = await admin.rpc("web_game_hl_deal", { p_run: run });
      if (error) throw error;
      const img = (side: number) => `${Deno.env.get("SUPABASE_URL")}/functions/v1/game-day?img=${run}.${data.round}.${side}`;
      return json(req, 200, { round: data.round, streak: data.streak, risking: data.risking, secs: 8, img: [img(0), img(1)] });
    }

    if (action === "pick") {
      const side = Number(b?.side);
      if (![-1, 0, 1].includes(side) || !Number.isInteger(Number(b?.round))) return fail(req, 400, "bad_request", "Please refresh the page.");
      const { data, error } = await admin.rpc("web_game_hl_pick", { p_run: run, p_round: Number(b!.round), p_side: side });
      if (error) throw error;
      return json(req, 200, data);
    }

    if (action === "finish") {
      const { data, error } = await admin.rpc("web_game_br_finish", { p_run: run, p_result: String(b?.result ?? "") });
      if (error) throw error;
      return json(req, 200, data);
    }

    if (action === "choice") {
      const { data, error } = await admin.rpc("web_game_choice", { p_run: run, p_risk: b?.risk === true });
      if (error) throw error;
      return json(req, 200, data);
    }

    if (action === "claim") {
      if (!isEmail(b?.email)) return fail(req, 400, "email", "Check your email address and try again.");
      const email = String(b!.email).trim().toLowerCase();
      const { data, error } = await admin.rpc("web_game_claim", { p_run: run, p_email: email, p_opt_in: b?.opt_in === true });
      if (error) throw error;
      if (!data?.issued) return json(req, 200, data);
      const { data: r } = await admin.from("web_game_runs").select("game").eq("id", run).single();
      const sent = await sendPrize(email, data.code, Number(data.percent), String(data.expires_at), r?.game ?? "");
      return json(req, 200, { issued: true, sent, percent: Number(data.percent), email,
        message: sent ? `Your code is on its way to ${email}.` : "We couldn't send the email just now. Tap Send again in a minute." });
    }

    return fail(req, 400, "bad_request", "Please refresh the page.");
  } catch (e) {
    const [code] = dbError(e as { message?: string });
    if (["NO_RUN", "RUN_OVER", "NOT_ON_CLOCK", "NO_CHOICE"].includes(code)) {
      return fail(req, 409, "run_over", "This run has ended. Start a new one.");
    }
    if (code === "BAD_REQUEST") return fail(req, 400, "bad_request", "Please refresh the page.");
    console.error("game-day failed", action, e);
    return fail(req, 500, "server_error", "Something went wrong. Please try again.");
  }
});

async function sendPrize(email: string, code: string, pct: number, expires: string, game: string): Promise<boolean> {
  const until = new Date(expires).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
  const what = game === "breakaway" ? (pct === 10 ? "an All-Pro touchdown" : "a touchdown") : `${pct === 10 ? 10 : 5} in a row`;
  return await sendEmail({
    to: email, from: "orders", replyTo: COLTON,
    subject: "Your CS Sports Cards Game Day code",
    html: layout("Your Game Day code", `<p>Nice work on ${esc(what)}. Here's your code for ${pct}% off:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:3px;background:#f4f4f4;border:2px dashed #1FA39A;border-radius:8px;display:inline-block;padding:10px 18px">${esc(code)}</p>
<p>It takes <strong>${pct}% off the cards</strong> in your next order (not shipping or offer prices). Enter it in the code box in your cart with <strong>${esc(email)}</strong>, the email it's locked to.</p>
<p>Good through <strong>${esc(until)}</strong>.</p>
<p>${button(`${SITE}/shop`, "SHOP THE CASE")} ${button(`${SITE}/bargain-bin`, "DIG THROUGH THE BIN", "#1FA39A")}</p>
<p style="color:#555;font-size:13px">Add orders@mail.cssportscards.com to your contacts so our emails reach your inbox. Play again next week at <a href="${SITE}/games" style="color:#1FA39A">cssportscards.com/games</a>. One prize per email each week.</p>`),
  });
}
