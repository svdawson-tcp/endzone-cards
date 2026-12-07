// Show Planner (0042): what the show-plan function asks Claude, and how the answer is checked before it is saved.
//
// Two calls:
//  1. Research: Claude with the web search tool looks the show up (promoter, venue, hours, setup, admission,
//     table size, parking, nearby shows). Only the URLs that the search tool actually returned count as sources.
//  2. Plan: Claude with structured output (no tools) turns the research, Colton's answers and EndZone's data into
//     a plan: facts with sources, questions for the promoter, checklist additions, popular buys, the giveaway,
//     and a timeline with Facebook + Instagram drafts in Colton's voice.
// Anything Claude says came from a URL that the search did not return loses its link and is marked unsure.

export const MODEL = "claude-sonnet-5-5";
export const MONTH_CAP = 40;   // AI runs per calendar month
export const SHOW_DAY_CAP = 3; // runs per show per day

export type Context = {
  today: string;
  show: { name: string; location: string | null; start_date: string; end_date: string | null; start_time: string | null; link: string | null; days_until: number };
  answers: Record<string, unknown>;
  checklist: { group: string; text: string }[];
  top_sellers: { player: string; sport: string | null; sales: number }[];
  vault_chased: { player: string; collectors: number }[];
  most_wanted_top: { player: string; sport: string | null; note: string | null }[];
};

export type Usage = { input: number; output: number; searches: number };

type Block = { type: string; text?: string; content?: unknown; citations?: { url?: string }[] };

async function callClaude(body: Record<string, unknown>, timeoutMs: number) {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, ...body }),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${out?.error?.message ?? "error"}`);
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 1. Research
// ---------------------------------------------------------------------------
const RESEARCH_SYSTEM = `You research a sports card show for a small card dealer (CS Sports Cards & Collectibles, Harrisburg PA area)
who has a table at it. Use web search to find, for THIS show and date only:
promoter/organizer and their website or social pages; venue name and address; indoor or outdoor; public hours; dealer
setup/load-in time; admission price; table size and price; number of tables or dealers (show size); parking; any rules
for dealers (e.g. no outside food, Wi-Fi, electricity); whether the promoter promotes dealers on social media; other card
shows in the region on the same weekend.
Rules: report only what a page you found actually says, and say which page. If pages disagree or are for a different year,
say so. If you cannot find something, say "not found". Never guess a date, time, fee or table count.
Finish with plain notes, one line per item: "<item>: <what the page says> (<url>)" or "<item>: not found".`;

export async function research(ctx: Context, usage: Usage): Promise<{ notes: string; urls: Map<string, string> }> {
  const show = ctx.show;
  const when = show.end_date && show.end_date !== show.start_date ? `${show.start_date} to ${show.end_date}` : show.start_date;
  const ask = `Show: ${show.name}\nDate: ${when}${show.start_time ? ` (${show.start_time})` : ""}\nWhere: ${show.location ?? "unknown"}` +
    (show.link ? `\nListing: ${show.link}` : "") + `\nToday is ${ctx.today}. Research this show.`;

  const messages: unknown[] = [{ role: "user", content: ask }];
  const urls = new Map<string, string>();
  const texts: string[] = [];
  if (show.link) urls.set(show.link, "Show listing");

  // pause_turn: the server paused a long search turn; send it back to let it continue (at most twice more).
  for (let round = 0; round < 3; round++) {
    const out = await callClaude({
      max_tokens: 3000,
      system: RESEARCH_SYSTEM,
      tools: [{
        type: "web_search_20250305",
        name: "web_search",
        max_uses: 6,
        user_location: { type: "approximate", city: "Harrisburg", region: "Pennsylvania", country: "US", timezone: "America/New_York" },
      }],
      messages,
    }, 100_000);
    usage.input += out.usage?.input_tokens ?? 0;
    usage.output += out.usage?.output_tokens ?? 0;
    usage.searches += out.usage?.server_tool_use?.web_search_requests ?? 0;
    for (const b of (out.content ?? []) as Block[]) {
      if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
        for (const r of b.content as { type?: string; url?: string; title?: string }[]) {
          if (r?.type === "web_search_result" && typeof r.url === "string" && /^https:\/\//.test(r.url)) {
            urls.set(r.url, (r.title ?? "").slice(0, 120));
          }
        }
      }
      if (b.type === "text" && b.text) texts.push(b.text);
    }
    if (out.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: out.content });
  }
  return { notes: texts.join("\n").slice(-8000), urls };
}

// ---------------------------------------------------------------------------
// 2. Plan
// ---------------------------------------------------------------------------
const str = (description: string) => ({ type: "string", description });
const PLAN_SCHEMA = {
  type: "object",
  properties: {
    summary: str("Two or three plain sentences on what this show is and what matters most for Colton's table."),
    facts: {
      type: "array",
      description: "What the research found about this show. Only facts from the research notes.",
      items: {
        type: "object",
        properties: {
          label: str("Short label, e.g. 'Venue', 'Hours', 'Dealer setup', 'Admission', 'Table size', 'Parking', 'Promoter'."),
          value: str("What the page says, briefly."),
          source_url: str("The URL from the research notes that says this, or an empty string."),
          sure: { type: "boolean", description: "true only if a page for this year's show clearly says it." },
        },
        required: ["label", "value", "source_url", "sure"],
        additionalProperties: false,
      },
    },
    ask_promoter: {
      type: "array",
      description: "Things the research did not find that Colton should confirm with the promoter (table size, setup time, etc.). Short questions.",
      items: { type: "string" },
    },
    checklist_additions: {
      type: "array",
      description: "Extra checklist items for THIS show only that are not already on his master checklist (e.g. canopy and weights for outdoor, extension cord if power is offered). Can be empty.",
      items: {
        type: "object",
        properties: { group: str("One of the master checklist's groups, or 'This show'."), text: str("The item, under 100 characters.") },
        required: ["group", "text"],
        additionalProperties: false,
      },
    },
    popular_buys: {
      type: "array",
      description: "3 to 5 short notes on what is popular right now for buying at the table, from his best sellers, what Collector's Vault members chase and his Most Wanted list. Name players.",
      items: { type: "string" },
    },
    giveaway: {
      type: "object",
      properties: {
        idea: str("How the follow-us giveaway works at the table, in one or two sentences, using his prize if he gave one."),
        sign_text: str("Short text for the table sign, e.g. 'Follow us on Facebook + Instagram, show us at the table, and you're entered to win!'"),
      },
      required: ["idea", "sign_text"],
      additionalProperties: false,
    },
    timeline: {
      type: "array",
      description: "His to-do list for this show, 5 to 9 items. Each becomes a task due days_before the show (-1 = the day after it ends).",
      items: {
        type: "object",
        properties: {
          days_before: { type: "integer", enum: [14, 7, 2, 1, 0, -1] },
          title: str("Task title, under 70 characters, starting with a verb, e.g. 'Post the show on Facebook and Instagram'."),
          notes: str("One or two sentences of detail, or an empty string."),
          facebook: str("A ready-to-post Facebook group post for this step in Colton's voice, or an empty string if this step has no post."),
          instagram: str("A ready-to-post Instagram caption for this step in Colton's voice, or an empty string if this step has no post."),
        },
        required: ["days_before", "title", "notes", "facebook", "instagram"],
        additionalProperties: false,
      },
    },
  },
  required: ["summary", "facts", "ask_promoter", "checklist_additions", "popular_buys", "giveaway", "timeline"],
  additionalProperties: false,
};

const PLAN_SYSTEM = `You build a show plan for Colton Williams, owner of CS Sports Cards & Collectibles (Harrisburg, PA): a young
card dealer who sells hand-picked singles (football, basketball, baseball; some Pokémon, Marvel, Disney), runs weekly
online drops and Facebook group sales, and buys cards at shows. His website is cssportscards.com (Shop the Case, the
$5–$20 Bargain Bin with buy 9 get 1 free, the Collector's Vault, and "Got Cards?" for selling to him). Instagram:
@cs.sportscards. Facebook group: "CS Sports Cards & Collectibles". He takes PayPal, Cash App, Venmo, cash and card
(Stripe Tap to Pay). He hands new buyers a welcome card with a discount code.

He chose, for every show: post drafts for BOTH Facebook and Instagram; a giveaway at the table for anyone who follows
the Facebook or Instagram pages (to grow local followers); a short note on popular buys (no buying budget); reminders
at 14 days, 7 days, 2 days and the night before, and a debrief the day after.

Facts: use only the research notes. A fact's source_url must be a URL that appears in the notes, or an empty string.
Never invent a date, time, fee, table count or table number. If he gave a table number in his answers, use it in posts;
otherwise write "my table" and add "Confirm table number" to ask_promoter.

Timeline: 5 to 9 items covering: 14 days (first announcement post with the giveaway; confirm details with the promoter;
order anything missing), 7 days (second post, e.g. a sneak peek of cards he's bringing; price cards), 2 days (last post,
"see you Saturday"; test Tap to Pay; charge lights and power bank), 1 = the night before (pack using the checklist;
change in the fanny pack), 0 = show day (an Instagram story/post from the table if there is something to say), -1 = the
day after (thank-you post, log sales and expenses in EndZone, debrief). Not every item needs a post.

Colton's voice for posts (from his own posts): upbeat and casual, short sentences, plenty of exclamation points.
Phrases he uses: "Let's go!", "Have at it!", "Go after it!", "some steals", "fresh drops", "Thanks everyone!".
He opens with energy ("This will be a fun one!") and closes with "Thanks everyone!". He gives concrete hooks (card
counts, players, "some SPs") and states terms plainly. He thanks supporters. Never use "We're buying" (he dislikes
it): say "Got Cards? Bring them by the table" instead. First person singular ("I", "my table") is fine; he also says
"you guys". Facebook posts: 2 to 5 sentences, no hashtags. Instagram captions: similar, may end with 3 to 5 relevant
hashtags (e.g. #cardshow #sportscards #thehobby plus the city). Always include the show name, day/date and town, and
mention the follow-us giveaway in the announcement posts. Don't promise specific cards or prices you weren't given.

Popular buys: name players from his best sellers, Vault demand and Most Wanted; keep each note under 120 characters.
Checklist additions: only items his master checklist does not already cover; empty is fine.`;

export async function buildPlan(ctx: Context, notes: string, urls: Map<string, string>, usage: Usage) {
  const urlList = [...urls.entries()].map(([u, t]) => `- ${u}${t ? ` (${t})` : ""}`).join("\n") || "(none)";
  const input = [
    `TODAY: ${ctx.today}`,
    `SHOW: ${JSON.stringify(ctx.show)}`,
    `COLTON'S ANSWERS: ${JSON.stringify(ctx.answers)}`,
    `MASTER CHECKLIST (already covered): ${JSON.stringify(ctx.checklist)}`,
    `BEST SELLERS, last 120 days: ${JSON.stringify(ctx.top_sellers)}`,
    `PLAYERS COLLECTOR'S VAULT MEMBERS CHASE: ${JSON.stringify(ctx.vault_chased)}`,
    `MOST WANTED TOP TARGETS: ${JSON.stringify(ctx.most_wanted_top)}`,
    `RESEARCH NOTES:\n${notes || "(the search found nothing)"}`,
    `URLS THE SEARCH RETURNED (the only allowed sources):\n${urlList}`,
  ].join("\n\n");

  const out = await callClaude({
    max_tokens: 6000,
    system: PLAN_SYSTEM,
    output_config: { format: { type: "json_schema", schema: PLAN_SCHEMA } },
    messages: [{ role: "user", content: input + "\n\nBuild the plan." }],
  }, 90_000);
  usage.input += out.usage?.input_tokens ?? 0;
  usage.output += out.usage?.output_tokens ?? 0;
  if (out.stop_reason !== "end_turn") throw new Error(`Unexpected stop_reason: ${out.stop_reason}`);
  const text = ((out.content ?? []) as Block[]).find((c) => c.type === "text")?.text;
  if (!text) throw new Error("No text in the plan response");
  return clean(JSON.parse(text), ctx, urls);
}

// ---------------------------------------------------------------------------
// Check and bound what came back
// ---------------------------------------------------------------------------
const s = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[ \t]+/g, " ").trim().slice(0, max) : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const DAYS = new Set([14, 7, 2, 1, 0, -1]);

export function clean(raw: Record<string, unknown>, ctx: Context, urls: Map<string, string>) {
  const facts = arr(raw.facts).slice(0, 14).map((f) => {
    const o = (f ?? {}) as Record<string, unknown>;
    const url = s(o.source_url, 400);
    const known = url !== "" && urls.has(url);
    return { label: s(o.label, 40), value: s(o.value, 300), source_url: known ? url : null, sure: known && o.sure === true };
  }).filter((f) => f.label && f.value);

  const groups = new Set(ctx.checklist.map((c) => c.group));
  const additions = arr(raw.checklist_additions).slice(0, 10).map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const g = s(o.group, 40);
    return { group: groups.has(g) ? g : "This show", text: s(o.text, 120) };
  }).filter((c) => c.text);
  const checklist = [...ctx.checklist, ...additions].map((c) => ({ group: c.group, text: c.text, done: false }));

  const timeline = arr(raw.timeline).slice(0, 12).map((t) => {
    const o = (t ?? {}) as Record<string, unknown>;
    const d = typeof o.days_before === "number" && DAYS.has(o.days_before) ? o.days_before : 1;
    return { days_before: d, title: s(o.title, 120), notes: s(o.notes, 600), facebook: s(o.facebook, 2000), instagram: s(o.instagram, 2200) };
  }).filter((t) => t.title).sort((a, b) => b.days_before - a.days_before);
  if (timeline.length === 0) throw new Error("The plan came back with no timeline");

  const g = (raw.giveaway ?? {}) as Record<string, unknown>;
  return {
    summary: s(raw.summary, 600),
    facts,
    ask_promoter: arr(raw.ask_promoter).map((q) => s(q, 200)).filter(Boolean).slice(0, 8),
    checklist,
    popular_buys: arr(raw.popular_buys).map((p) => s(p, 160)).filter(Boolean).slice(0, 6),
    giveaway: { idea: s(g.idea, 400), sign_text: s(g.sign_text, 200) },
    timeline,
  };
}
