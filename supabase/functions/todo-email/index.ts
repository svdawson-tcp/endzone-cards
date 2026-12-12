// todo-email — EndZone To Do emails to Colton (0031, 0045). Runs hourly from pg_cron (todo_email_tick, at :31).
//  * Monday Game Plan from 7 am ET (0045; Colton picked Monday morning on 12 Dec 2026, was Sunday 6 pm):
//    this week's plays (up to 5, each with a button), last week's score, players selling fast that aren't on
//    Most Wanted, and a tip of the week about a feature he isn't using yet. Goes every week unless he switches it off.
//  * Urgent, as soon as it applies: an estimated tax payment due within 3 days, or a task marked urgent.
// The database decides what is due and which tip (todo_email_pending); this function only writes and sends.
// Each email is logged only after Resend accepts it, so a failed send is retried on the next run;
// the log's unique key means nothing is sent twice. Safe to call any time.
import { adminClient, button, COLTON, ENDZONE, esc, layout, money, pause, sendEmail } from "../_shop/shared.ts";

type Item = {
  key: string; period: string; kind: string; tier: "now" | "week" | "later";
  title: string; body: string; due: string | null; overdue?: boolean; urgent?: boolean; added_by_mentor?: boolean;
  link?: string; action?: string;
};
type Score = {
  start: string; end: string; revenue: number; sales: number; prev_revenue: number; prev_sales: number;
  lots: number; cards_added: number; web_orders: number;
};
type Pending = {
  kind: "digest" | "urgent"; period_key: string; send: boolean; checkup?: boolean; items: Item[];
  score?: Score; fast_sellers?: { player: string; sold: number }[]; tip?: string | null;
};

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const fmtDate = (d: string) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const fmtShort = (d: string) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const TEAL = "#1FA39A";
const MAX_PLAYS = 5;

/** Where an item's button goes in EndZone. */
function itemLink(i: Item): { href: string; label: string } {
  if (i.link) return { href: `${ENDZONE}${i.link}`, label: i.action || "Open" };
  switch (i.kind) {
    case "checkup": return { href: `${ENDZONE}/checkup/${i.period}`, label: "Start the checkup" };
    case "tax_transfer": return { href: `${ENDZONE}/todo`, label: "Mark it sent" };
    case "trip": return { href: `${ENDZONE}/todo`, label: "Log the drive" };
    case "reconcile": return { href: `${ENDZONE}/accounts`, label: "Check now" };
    default: return { href: `${ENDZONE}/todo`, label: "Open To Do" };
  }
}

function itemRow(i: Item): string {
  const when = i.due && i.kind !== "tax_transfer"
    ? `<span style="color:${i.overdue ? "#C0392B" : "#666"}">${i.overdue ? "Overdue · " : ""}${esc(fmtDate(i.due))}</span>`
    : "";
  const l = itemLink(i);
  return `<tr><td style="padding:12px 0;border-bottom:1px solid #eee">
<div style="font-weight:bold;font-size:16px">${esc(i.title)}</div>
${i.body ? `<div style="color:#444;margin-top:2px">${esc(i.body)}</div>` : ""}
${when ? `<div style="font-size:13px;margin-top:4px">${when}</div>` : ""}
<div style="margin-top:6px"><a href="${esc(l.href)}" style="color:${TEAL};font-weight:bold;text-decoration:none">${esc(l.label)} &rarr;</a></div>
</td></tr>`;
}

function heading(label: string): string {
  return `<h2 style="margin:24px 0 4px;font-size:15px;text-transform:uppercase;letter-spacing:1px;color:${TEAL}">${label}</h2>`;
}

function change(now: number, before: number): string {
  if (!before && !now) return "";
  if (!before) return ` <span style="color:#1E8449">(new)</span>`;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return ` <span style="color:#666">(same as the week before)</span>`;
  return pct > 0
    ? ` <span style="color:#1E8449">&#9650; ${pct}% vs the week before</span>`
    : ` <span style="color:#C0392B">&#9660; ${Math.abs(pct)}% vs the week before</span>`;
}

function scoreBlock(s: Score): string {
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#444">${label}</td><td style="padding:4px 0;font-weight:bold">${value}</td></tr>`;
  return heading(`Last week (${esc(fmtShort(s.start))}–${esc(fmtShort(s.end))})`) +
    `<table role="presentation" style="font-size:15px">
${row("Sales", `${esc(money(s.revenue))} from ${s.sales} sale${s.sales === 1 ? "" : "s"}${change(Number(s.revenue), Number(s.prev_revenue))}`)}
${row("Website orders", String(s.web_orders))}
${row("Cards added", String(s.cards_added))}
${row("Lots bought", String(s.lots))}
</table>`;
}

function fastBlock(list: { player: string; sold: number }[]): string {
  if (!list.length) return "";
  return heading("Selling fast, not on Most Wanted") +
    `<p style="margin:4px 0">${list.map((f) => `<strong>${esc(f.player)}</strong> (${f.sold} sold)`).join(" &middot; ")}</p>
<p style="color:#444;margin:4px 0">Sellers check Most Wanted before they come to you.</p>
<p>${button(`${ENDZONE}/website?tab=wanted`, "Open Most Wanted", TEAL)}</p>`;
}

/** Tip of the week: one feature, about a minute. The database picks which (weekly_tip). */
const TIPS: Record<string, { title: string; why: string; steps: string[]; href: string; label: string }> = {
  featured: {
    title: "Feature your best cards",
    why: "The Featured row at the top of The Case shows up to 6 cards with a gold foil shine and a front/back flip. Nothing is featured yet, so the row is hidden.",
    steps: ["Open EndZone → Website → Featured.", "Tap up to 6 of your best case cards.", "They're live within a minute. A card that sells drops off by itself."],
    href: `${ENDZONE}/website?tab=featured`, label: "Pick Featured cards",
  },
  show_planner: {
    title: "Let Show Planner prep your table show",
    why: "It looks the show up and builds your checklist, reminders, and Facebook and Instagram posts in your voice.",
    steps: ["Open Show Planner from the menu and tap your show.", "Answer the quick questions (table number, giveaway prize…).", "Tap Build my plan, look it over, then Approve. The reminders land in To Do."],
    href: `${ENDZONE}/show-planner`, label: "Open Show Planner",
  },
  on_the_hunt: {
    title: "Post what you're hunting for",
    why: "The Got Cards? page can show photos of cards you want to buy and what you'll pay. Sellers who have them reach out.",
    steps: ["Open EndZone → Website → Wanted Now.", "Add a photo and what you'll pay up to.", "It shows on cssportscards.com/sell within a minute."],
    href: `${ENDZONE}/website?tab=hunt`, label: "Add a card you want",
  },
  welcome_cards: {
    title: "Hand out welcome cards",
    why: "CSWELCOME10 (new buyers) and CSTHANKS10 (in website orders) bring buyers back to the site. Neither has been used yet.",
    steps: ["Get your cards printed or handwritten.", "Hand one to every new show or Facebook buyer. EndZone reminds you after the sale.", "Tick \"Thank-you card in the box\" when you mark a website order shipped."],
    href: `${ENDZONE}/web-orders`, label: "Open Web Orders",
  },
  checkup: {
    title: "Do your monthly checkup",
    why: "About 5 minutes: fees, supplies, sales not entered yet, drives, and the bank check. It keeps your numbers right for taxes.",
    steps: ["Open To Do.", "Tap Start checkup.", "Answer each question with Yes or Nothing to add."],
    href: `${ENDZONE}/todo`, label: "Open To Do",
  },
  vault: {
    title: "Tell buyers about the Collector's Vault",
    why: "Shoppers save cards to their Vault and get alerts when matching cards come in. Only test accounts have joined so far.",
    steps: ["Mention it in your next Instagram drop: \"Save cards to your Vault at cssportscards.com.\"", "Tell buyers at your table.", "Each sign-up becomes part of your buy list."],
    href: "https://www.cssportscards.com", label: "See it on the site",
  },
  headliner: {
    title: "Keep the Weekly Headliner fresh",
    why: "The headliner is the first card on the home page. A new one each week gives people a reason to come back.",
    steps: ["Open EndZone → Website → Headliner.", "Pick a card and add one line about it.", "EndZone also asks when you add a strong card."],
    href: `${ENDZONE}/website?tab=headliner`, label: "Pick a headliner",
  },
};

function tipBlock(key: string | null | undefined): string {
  const t = key ? TIPS[key] : undefined;
  if (!t) return "";
  return heading("Tip of the week") +
    `<div style="background:#F3FAF9;border-left:4px solid ${TEAL};padding:12px 14px;border-radius:4px">
<div style="font-weight:bold;font-size:16px">${esc(t.title)}</div>
<p style="margin:6px 0;color:#333">${esc(t.why)}</p>
<ol style="margin:6px 0 8px 20px;padding:0;color:#333">${t.steps.map((s) => `<li style="margin:2px 0">${esc(s)}</li>`).join("")}</ol>
${button(t.href, t.label, TEAL)}
</div>`;
}

function digest(p: Pending): { subject: string; html: string } {
  const checkup = p.items.find((i) => i.kind === "checkup");
  const plays = [...p.items].sort((a, b) => (a === checkup ? -1 : b === checkup ? 1 : 0));
  const shown = plays.slice(0, MAX_PLAYS);
  const more = plays.length - shown.length;
  const n = plays.length;
  const subject = checkup
    ? `Your Monday Game Plan: ${checkup.title} + ${n - 1} more`
    : n
      ? `Your Monday Game Plan: ${n} thing${n === 1 ? "" : "s"} this week`
      : "Your Monday Game Plan: last week's numbers";
  const lead = n
    ? `<p style="font-size:16px;margin:0 0 4px">Here's your week. Each one is a tap away.</p>`
    : `<p style="font-size:16px;margin:0 0 4px">Nothing waiting on you this week. Nice.</p>`;
  const playsHtml = n
    ? heading("This week's plays") +
      `<table role="presentation" width="100%">${shown.map(itemRow).join("")}</table>` +
      (more > 0 ? `<p style="margin:8px 0">+ ${more} more in ${button(`${ENDZONE}/todo`, "To Do", TEAL)}</p>` : "")
    : "";
  const html = layout("Your Monday Game Plan",
    lead + playsHtml +
    (p.score ? scoreBlock(p.score) : "") +
    fastBlock(p.fast_sellers ?? []) +
    tipBlock(p.tip) +
    `<p style="margin-top:24px">${button(`${ENDZONE}/todo`, "Open To Do")}</p>
<p style="font-size:13px;color:#666;margin-top:16px">You can turn this Monday email off at the bottom of the To Do screen.</p>`);
  return { subject, html };
}

function urgent(p: Pending): { subject: string; html: string } {
  const i = p.items[0];
  const subject = i.kind === "estimated_tax" ? `Reminder: ${i.title}` : `Urgent: ${i.title}`;
  const html = layout(esc(i.title),
    `${i.body ? `<p style="font-size:16px">${esc(i.body)}</p>` : ""}
${i.due ? `<p style="color:#444">Due ${esc(fmtDate(i.due))}.</p>` : ""}
${i.kind === "task" && i.added_by_mentor ? `<p style="color:#444">Scott added this to your To Do list.</p>` : ""}
<p>${button(`${ENDZONE}/todo`, "Open To Do")}</p>`);
  return { subject, html };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const admin = adminClient();

  // The business owner (the website's owner account) gets the emails.
  const { data: ws, error: wsErr } = await admin.from("website_settings").select("owner_user_id").limit(1).maybeSingle();
  if (wsErr || !ws?.owner_user_id) {
    console.error("No website owner", wsErr);
    return json({ error: "no_owner" }, 500);
  }
  const owner = ws.owner_user_id as string;

  const { data, error } = await admin.rpc("todo_email_pending", { p_user_id: owner });
  if (error) {
    console.error("todo_email_pending failed", error);
    return json({ error: "db" }, 500);
  }
  const results: unknown[] = [];
  for (const p of (data ?? []) as Pending[]) {
    if (!p.send) {
      await admin.rpc("todo_email_mark", { p_user_id: owner, p_kind: p.kind, p_period_key: p.period_key, p_status: "skipped", p_item_count: p.items.length });
      results.push({ kind: p.kind, key: p.period_key, skipped: true });
      continue;
    }
    const msg = p.kind === "digest" ? digest(p) : urgent(p);
    const ok = await sendEmail({ to: COLTON, subject: msg.subject, html: msg.html, from: "site" });
    if (ok) {
      const { error: mErr } = await admin.rpc("todo_email_mark", {
        p_user_id: owner, p_kind: p.kind, p_period_key: p.period_key, p_status: "sent", p_item_count: p.items.length,
        p_tip: p.kind === "digest" && p.tip && TIPS[p.tip] ? p.tip : null,
      });
      if (mErr) console.error("todo_email_mark failed", p.period_key, mErr);
    }
    results.push({ kind: p.kind, key: p.period_key, sent: ok });
    await pause();
  }
  return json({ ok: true, results });
});
