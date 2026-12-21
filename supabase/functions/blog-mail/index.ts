// blog-mail — email for cssportscards.com/blog (migration 0049).
//   POST {action: "subscribe", email, website?}  → sends a confirmation link (website = honeypot, must be empty)
//   POST {action: "confirm", token}              → confirms a sign-up
//   POST {action: "unsubscribe", token}          → unsubscribes
//   POST ?unsub=<token>                          → one-click unsubscribe from the mail app (RFC 8058)
//   POST {action: "send", slug}                  → emails an article to every confirmed subscriber, once.
//        Needs header x-blog-key = BLOG_SEND_KEY, and MAIL_POSTAL_ADDRESS set (required in marketing email).
import { adminClient, button, COLTON, cors, esc, fail, isEmail, json, layout, readJson, SITE, htmlToText } from "../_shop/shared.ts";

const FROM = "CS Sports Cards <articles@mail.cssportscards.com>";
const FN_URL = `${Deno.env.get("SUPABASE_URL")}/functions/v1/blog-mail`;
const isTok = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{48}$/.test(v);

async function resend(path: string, body: unknown): Promise<Response | null> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return null;
  return await fetch(`https://api.resend.com${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => null);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return fail(req, 405, "method_not_allowed", "Not allowed.");
  const admin = adminClient();

  // One-click unsubscribe from Gmail/Outlook (List-Unsubscribe-Post). Body is form data; the token is in the URL.
  const unsub = new URL(req.url).searchParams.get("unsub");
  if (unsub) {
    if (isTok(unsub)) await admin.rpc("web_blog_unsubscribe", { p_token: unsub });
    return new Response("Unsubscribed", { status: 200 });
  }

  const b = await readJson(req);
  const action = String(b?.action ?? "");

  if (action === "subscribe") {
    if (b?.website) return json(req, 200, { ok: true, sent: true }); // bots fill the hidden field
    if (!isEmail(b?.email)) return fail(req, 400, "email", "Check your email address and try again.");
    const { data, error } = await admin.rpc("web_blog_subscribe", { p_email: String(b!.email) });
    if (error) { console.error("subscribe failed", error); return fail(req, 500, "server_error", "Something went wrong. Please try again."); }
    if (!data?.ok) return json(req, 200, data);
    if (data.already) return json(req, 200, { ok: true, message: "You're already on the list. New articles will come to your inbox." });
    if (data.recent) return json(req, 200, { ok: true, message: "We just sent you a confirmation link. Check your inbox (and Junk or Promotions)." });
    const email = String(b!.email).trim().toLowerCase();
    const link = `${SITE}/blog/confirm?t=${data.token}`;
    const res = await resend("/emails", {
      from: FROM, to: [email], reply_to: COLTON, subject: "Confirm your CS Sports Cards article emails",
      html: layout("One click to confirm", `<p>Thanks for signing up for new articles from CS Sports Cards &amp; Collectibles. Tap the button to confirm:</p>
<p>${button(link, "YES, SEND ME NEW ARTICLES", "#1FA39A")}</p>
<p style="color:#555;font-size:13px">If you didn't sign up, ignore this email and you won't hear from us. The link works for 7 days.</p>`),
      text: `Confirm your CS Sports Cards article emails: ${link}\n\nIf you didn't sign up, ignore this email.`,
    });
    if (!res || !res.ok) {
      if (res) console.error("Resend confirm failed", res.status, await res.text());
      return fail(req, 502, "send_failed", "We couldn't send the email just now. Please try again in a minute.");
    }
    return json(req, 200, { ok: true, message: `Almost done. We sent a link to ${email}. Tap it to confirm (check Junk or Promotions if you don't see it).` });
  }

  if (action === "confirm" || action === "unsubscribe") {
    if (!isTok(b?.token)) return json(req, 200, { ok: false });
    const { data, error } = await admin.rpc(action === "confirm" ? "web_blog_confirm" : "web_blog_unsubscribe", { p_token: b!.token });
    if (error) { console.error(action, "failed", error); return fail(req, 500, "server_error", "Something went wrong. Please try again."); }
    return json(req, 200, { ok: !!data?.ok, email: data?.email ?? null });
  }

  if (action === "send") {
    const key = Deno.env.get("BLOG_SEND_KEY");
    if (!key || req.headers.get("x-blog-key") !== key) return fail(req, 403, "forbidden", "Not allowed.");
    const postal = Deno.env.get("MAIL_POSTAL_ADDRESS");
    if (!postal) return fail(req, 412, "no_postal_address", "Set MAIL_POSTAL_ADDRESS before sending article emails.");
    const slug = String(b?.slug ?? "");
    const { data, error } = await admin.rpc("web_article_start_send", { p_slug: slug });
    if (error) throw error;
    if (!data?.ok) return json(req, 200, data);
    const url = `${SITE}/blog/${slug}`;
    const to = (data.to ?? []) as { email: string; unsub: string }[];
    let sent = 0;
    for (let i = 0; i < to.length; i += 100) {
      const batch = to.slice(i, i + 100).map((r) => {
        const unsubPage = `${SITE}/blog/unsubscribe?t=${r.unsub}`;
        const html = layout(esc(data.title), `<p style="color:#555;margin-top:0">By ${esc(data.author)}</p>
<p style="font-size:17px">${esc(data.summary)}</p>
<p>${button(url, "READ THE ARTICLE")}</p>
<p style="color:#555;font-size:13px">Browse the Case and the Bargain Bin at <a href="${SITE}/shop" style="color:#1FA39A">cssportscards.com</a>.</p>
<p style="color:#888;font-size:12px;border-top:1px solid #eee;padding-top:12px">You're getting this because you signed up for new articles from CS Sports Cards &amp; Collectibles LLC, ${esc(postal)}.
<a href="${unsubPage}" style="color:#888">Unsubscribe</a></p>`);
        return {
          from: FROM, to: [r.email], reply_to: COLTON, subject: data.title, html, text: htmlToText(html),
          headers: { "List-Unsubscribe": `<${FN_URL}?unsub=${r.unsub}>, <${unsubPage}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        };
      });
      const res = await resend("/emails/batch", batch);
      if (res && res.ok) sent += batch.length;
      else console.error("Resend batch failed", res?.status, res ? await res.text() : "no key");
    }
    await admin.rpc("web_article_sent", { p_slug: slug, p_count: sent });
    return json(req, 200, { ok: true, recipients: to.length, sent });
  }

  return fail(req, 400, "bad_request", "Please refresh the page.");
});
