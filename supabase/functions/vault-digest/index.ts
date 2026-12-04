// The Collector's Vault digest (migration 0041). pg_cron calls this hourly (web_vault_digest_tick). It emails each
// collector whose digest is due the matching cards listed since they last saw their Vault or got a digest, then
// marks those cards so they never come twice. web_vault_digest_due() only returns anyone 9am–9pm Eastern.
// Safe to call any time: with nothing due it does nothing. Deployed with verify_jwt false like todo-email.
import { COLTON, SITE, adminClient, esc, layout, money, pause, sendEmail } from "../_shop/shared.ts";

type Card = {
  id: string; player_name: string; year: string | null; brand: string | null; set_name: string | null;
  parallel: string | null; card_number: string | null; price: number; photo_front_url: string | null;
  rookie: boolean; serial_number: string | null; condition: string | null;
};
type Due = { collector_id: string; email: string; name: string | null; unsub: string; cards: Card[] };

function line(c: Card): string {
  return [c.year, c.brand, c.set_name, c.parallel, c.card_number ? "#" + String(c.card_number).replace(/^#/, "") : null]
    .filter(Boolean).join(" ");
}
function tags(c: Card): string {
  const t: string[] = [];
  if (c.rookie) t.push("RC");
  if (c.serial_number) t.push("#'d " + String(c.serial_number).replace(/^#/, ""));
  if (/^(PSA|BGS|BVG|SGC|CGC|TAG|HGA|CSG|ISA)\b/i.test(c.condition ?? "")) t.push(String(c.condition).toUpperCase());
  return t.join(" · ");
}

function digestHtml(d: Due): string {
  const vault = `${SITE}/vault?src=digest`;
  const rows = d.cards.map((c) => {
    const img = c.photo_front_url
      ? `<img src="${esc(c.photo_front_url)}" alt="" width="72" style="display:block;border-radius:4px;border:1px solid #eee">` : "";
    return `<tr><td style="padding:8px 12px 8px 0;vertical-align:top">${img}</td>
<td style="padding:8px 0;vertical-align:top"><div style="font-weight:bold;font-size:16px">${esc(c.player_name)}</div>
<div style="color:#555;font-size:14px">${esc(line(c))}</div>
${tags(c) ? `<div style="color:#1FA39A;font-size:13px;font-weight:bold">${esc(tags(c))}</div>` : ""}
<div style="font-size:16px;margin-top:4px">${money(c.price)}</div></td></tr>`;
  }).join("");
  const n = d.cards.length;
  return layout(`${n} new card${n === 1 ? "" : "s"} for your PC`,
    `<p>Hi${d.name ? " " + esc(d.name) : ""}, ${n === 1 ? "this just landed and fits" : "these just landed and fit"} what you're chasing.</p>
<table role="presentation" style="margin:4px 0 12px">${rows}</table>
<p><a href="${esc(vault)}" style="display:inline-block;padding:12px 20px;background:#1FA39A;color:#fff;font-weight:bold;text-decoration:none;border-radius:6px">OPEN MY VAULT</a></p>
<p style="color:#666;font-size:14px">First come, first served. Cards come off the site as soon as they sell.</p>
<p style="color:#888;font-size:12px">You're getting this because you saved a PC at cssportscards.com.
<a href="${esc(`${SITE}/vault?edit=1`)}" style="color:#1FA39A">Change how often</a> &middot;
<a href="${esc(`${SITE}/vault?u=${d.unsub}`)}" style="color:#1FA39A">Unsubscribe</a></p>`);
}

Deno.serve(async () => {
  const admin = adminClient();
  const { data, error } = await admin.rpc("web_vault_digest_due");
  if (error) {
    console.error("digest_due failed", error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
  const due = (data ?? []) as Due[];
  let sent = 0;
  for (const d of due) {
    if (!d.cards?.length) continue;
    if (sent) await pause();  // Resend allows ~2 sends a second
    const n = d.cards.length;
    const ok = await sendEmail({ to: d.email, subject: `${n} new card${n === 1 ? "" : "s"} for your PC`, html: digestHtml(d), replyTo: COLTON });
    if (!ok) continue;  // not marked: tried again next hour
    const { error: e2 } = await admin.rpc("web_vault_digest_mark", { p_collector: d.collector_id, p_cards: d.cards.map((c) => c.id) });
    if (e2) console.error("digest_mark failed", d.collector_id, e2.message);
    sent++;
  }
  return new Response(JSON.stringify({ due: due.length, sent }), { headers: { "Content-Type": "application/json" } });
});
