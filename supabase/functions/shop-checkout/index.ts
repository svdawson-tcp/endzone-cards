// shop-checkout — cart checkout from cssportscards.com/cart.
// Holds the cards (all or nothing), prices them from EndZone, and returns a Stripe Checkout URL.
import { adminClient, dbError, fail, isEmail, isToken, isUuid, json, readJson, cors, siteFor } from "../_shop/shared.ts";
import { saveOrderSource } from "../_shop/source.ts";
import { createCheckoutSession, stripeClient } from "../_shop/stripe.ts";
import type Stripe from "npm:stripe@18.5.0";

const MAX_CARDS = 250; // same limit in web_create_order / web_create_cart_order (0043)
const CART_HOLD_MINUTES = 35; // Stripe session lasts 31–33 min; the hold outlasts it

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return fail(req, 405, "method_not_allowed", "Not allowed.");

  const stripe = stripeClient();
  if (!stripe) return fail(req, 503, "checkout_off", "Online checkout isn't open yet. Use Request to Buy instead.");

  const b = await readJson(req);

  // Buyer came back from Stripe with "cancel": give their cards back right away instead of in 30 min.
  if (isUuid(b?.release_order_id)) {
    const admin = adminClient();
    const { data: o } = await admin.from("web_orders").select("id, status, source, stripe_session_id")
      .eq("id", b!.release_order_id).maybeSingle();
    if (o && o.status === "pending" && o.source === "cart") {
      let closed = !o.stripe_session_id;
      if (o.stripe_session_id) {
        try {
          const sess = await stripe.checkout.sessions.retrieve(o.stripe_session_id);
          if (sess.status === "expired") closed = true;
          else if (sess.status === "open") closed = (await stripe.checkout.sessions.expire(sess.id)).status === "expired";
          // "complete" = already paid in another tab: leave it for the webhook
        } catch (e) {
          console.error("Could not close session; leaving hold in place", e);
        }
      }
      if (closed) await admin.rpc("web_release_order", { p_order_id: o.id, p_status: "canceled" });
    }
    return json(req, 200, { released: true });
  }

  // Cart "Apply" button: may this email use this code? (Checked again, for real, at checkout.)
  if (b?.check_code && typeof b.check_code === "object") {
    const cc = b.check_code as Record<string, unknown>;
    const { data, error } = await adminClient().rpc("web_check_discount", {
      p_code: String(cc.code ?? "").slice(0, 40), p_email: String(cc.email ?? "").slice(0, 200),
    });
    if (error) {
      console.error("web_check_discount failed", error);
      return fail(req, 500, "server_error", "We couldn't check that code just now. Please try again.");
    }
    return json(req, 200, { valid: !!data?.valid, code: data?.code ?? null, percent: data?.percent ?? null,
      kind: data?.kind ?? null, message: data?.message ?? null });
  }
  const code = typeof b?.code === "string" && b.code.trim() ? b.code.trim().slice(0, 40) : null;
  if (code && !isEmail(b?.email)) {
    return fail(req, 400, "code_email", "Enter the email you ordered with to use your code.");
  }
  // Game Day free-card prize (0046): its own field, so it can go with a % code. Same email as the code.
  const prizeCode = typeof b?.prize_code === "string" && b.prize_code.trim() ? b.prize_code.trim().slice(0, 40) : null;
  if (prizeCode && !isEmail(b?.email)) {
    return fail(req, 400, "code_email", "Enter the email your prize was sent to.");
  }

  const ids = Array.isArray(b?.card_ids) ? [...new Set(b!.card_ids as unknown[])] : [];
  // Accepted offers the buyer put in the cart (their pay-link tokens), paid at the offer price (0026).
  const offerTokens = Array.isArray(b?.offer_tokens) ? [...new Set(b!.offer_tokens as unknown[])] : [];
  if (!ids.length && !offerTokens.length) {
    return fail(req, 400, "bad_request", "Your cart looks empty. Please refresh and try again.");
  }
  // Up to 250 cards per order (0043; was 50, which turned two big carts away on 8 Dec 2026 with the message above).
  if (ids.length + offerTokens.length > MAX_CARDS) {
    return fail(req, 400, "cart_too_large",
      `Checkout takes up to ${MAX_CARDS} cards per order, and your cart has ${ids.length + offerTokens.length}. ` +
      `Remove ${ids.length + offerTokens.length - MAX_CARDS} and check out, then add the rest in a second order. ` +
      "Use the same email and address and the second order's shipping is refunded automatically.", { max_cards: MAX_CARDS });
  }
  if (!ids.every(isUuid) || offerTokens.length > 30 || !offerTokens.every(isToken)) {
    return fail(req, 400, "bad_request", "Something in your cart didn't load right. Please refresh and try again.");
  }

  const admin = adminClient();
  await admin.rpc("web_release_stale_holds"); // tidy up abandoned holds first (cheap)

  // Offers: look them up by token, and close any checkout already open for them (their own pay link, or an
  // earlier cart checkout) so only this one can be paid.
  let offerIds: string[] = [];
  let offerEmail: string | undefined;
  if (offerTokens.length) {
    const { data: offers } = await admin.from("web_offers")
      .select("id, pay_token, buyer_email, status, pay_expires_at").in("pay_token", offerTokens as string[]);
    const byToken = new Map((offers ?? []).map((o) => [o.pay_token as string, o]));
    const closed = (offerTokens as string[]).filter((t) => {
      const o = byToken.get(t);
      return !o || !["accepted", "countered"].includes(o.status) || !o.pay_expires_at || new Date(o.pay_expires_at) <= new Date();
    });
    if (closed.length) return offersUnavailable(req, closed);
    const emails = new Set((offers ?? []).map((o) => String(o.buyer_email).trim().toLowerCase()));
    if (emails.size > 1) {
      return fail(req, 400, "offers_mixed", "Offers made with different email addresses have to be paid separately.");
    }
    offerEmail = [...emails][0];
    if ((code || prizeCode) && String(b!.email).trim().toLowerCase() !== offerEmail) {
      return fail(req, 400, "code_email", `Your offers went to ${offerEmail}. Use that email with your code.`);
    }
    offerIds = (offers ?? []).map((o) => o.id as string);
    let stillOpen: boolean;
    try {
      stillOpen = await closeOtherCheckouts(stripe, admin, offerIds);
    } catch {
      return fail(req, 502, "server_error", "Checkout hit a snag. Please try again in a minute.");
    }
    if (stillOpen) {
      return fail(req, 409, "offer_paid_elsewhere",
        "One of your offers was just paid in another window. Refresh your cart to see what's left.");
    }
  }

  const { data: order, error } = offerIds.length
    ? await admin.rpc("web_create_cart_order", { p_card_ids: ids, p_offer_ids: offerIds, p_hold_minutes: CART_HOLD_MINUTES })
    : await admin.rpc("web_create_order", { p_card_ids: ids, p_source: "cart", p_hold_minutes: CART_HOLD_MINUTES });
  if (error) {
    const [code, detail] = dbError(error);
    if (code === "CARDS_UNAVAILABLE") {
      const gone = detail.split(",").filter(isUuid);
      return fail(req, 409, "cards_unavailable",
        gone.length === 1
          ? "One card in your cart was just sold or is in someone else's checkout. We took it out of your cart."
          : "Some cards in your cart were just sold or are in someone else's checkout. We took them out of your cart.",
        { card_ids: gone });
    }
    if (code === "OFFERS_UNAVAILABLE") {
      const bad = new Set(detail.split(",").filter(isUuid));
      const { data: rows } = await admin.from("web_offers").select("id, pay_token").in("id", [...bad]);
      return offersUnavailable(req, (rows ?? []).map((r) => r.pay_token as string));
    }
    if (code === "CART_TOO_LARGE") {
      return fail(req, 400, "cart_too_large", `Checkout takes up to ${MAX_CARDS} cards per order. Remove a few and try again.`,
        { max_cards: MAX_CARDS });
    }
    if (code === "OFFERS_MIXED_EMAIL") {
      return fail(req, 400, "offers_mixed", "Offers made with different email addresses have to be paid separately.");
    }
    console.error("web_create_order failed", error);
    return fail(req, 500, "server_error", "Checkout hit a snag. Please try again.");
  }

  await saveOrderSource(admin, order.id, b); // how the buyer found us (0037)

  // Combined shipping: a buyer who came through their "add to your order" link (or a stack link from Colton)
  // ships free. The link is checked here on the server; the cart only shows what to expect.
  let current = order;
  let shipLabel: string | undefined;
  if (isToken(b?.ship_token)) {
    const { data: applied, error: linkErr } = await admin.rpc("web_apply_ship_link", { p_order_id: order.id, p_token: b!.ship_token });
    if (linkErr) console.error("web_apply_ship_link failed (charging normal shipping)", linkErr);
    else if (applied?.applied) {
      const { data: fresh } = await admin.from("web_orders").select("*").eq("id", order.id).single();
      if (fresh) current = fresh;
      shipLabel = applied.kind === "stack"
        ? "Free shipping: added to your open stack"
        : `Free shipping: ships with order ${applied.order_number}`;
    }
  }

  // Bargain Bin deal: every 11th bin card is free (the cheapest ones). Before any code, so the code
  // takes its % off what's left. If it fails, stop rather than charge more than the cart showed.
  {
    const { data: deal, error: dealErr } = await admin.rpc("web_apply_bin_deal", { p_order_id: order.id });
    if (dealErr) {
      console.error("web_apply_bin_deal failed", dealErr);
      await admin.rpc("web_release_order", { p_order_id: order.id, p_status: "canceled" });
      return fail(req, 500, "server_error", "Checkout hit a snag. Please try again.");
    }
    if (Number(deal?.free) > 0) {
      const { data: fresh } = await admin.from("web_orders").select("*").eq("id", order.id).single();
      if (fresh) current = fresh;
    }
  }

  // Discount code (after free shipping and the bin deal, so the order total ends up right). If the code doesn't apply,
  // stop and say why rather than quietly charging full price. The email is locked in Stripe.
  let email: string | undefined = offerEmail; // offers: pay with the email they went to

  // Game Day free card (0046): after the bin deal, before any % code. If it doesn't apply, stop and say why.
  if (prizeCode) {
    const { data: fc, error: fcErr } = await admin.rpc("web_apply_game_free_card", {
      p_order_id: order.id, p_code: prizeCode, p_email: String(b!.email).trim(),
    });
    if (fcErr || !fc?.applied) {
      if (fcErr) console.error("web_apply_game_free_card failed", fcErr);
      await admin.rpc("web_release_order", { p_order_id: order.id, p_status: "canceled" });
      return fail(req, 400, "prize_invalid",
        fc?.message ?? "We couldn't apply your free card just now. Please try again.");
    }
    const { data: fresh } = await admin.from("web_orders").select("*").eq("id", order.id).single();
    if (fresh) current = fresh;
    email = String(b!.email).trim().toLowerCase();
  }

  if (code) {
    const { data: disc, error: discErr } = await admin.rpc("web_apply_discount", {
      p_order_id: order.id, p_code: code, p_email: String(b!.email).trim(),
    });
    if (discErr || !disc?.applied) {
      if (discErr) console.error("web_apply_discount failed", discErr);
      await admin.rpc("web_release_order", { p_order_id: order.id, p_status: "canceled" });
      return fail(req, 400, "code_invalid",
        disc?.message ?? "We couldn't apply that code just now. Please try again.");
    }
    const { data: fresh } = await admin.from("web_orders").select("*").eq("id", order.id).single();
    if (fresh) current = fresh;
    email = String(b!.email).trim().toLowerCase();
  }

  // Bonus card on bigger orders: just a flag for Colton's packing (nothing is charged), so a failure only logs.
  {
    const { data: bonus, error: bonusErr } = await admin.rpc("web_apply_bonus_card", { p_order_id: order.id });
    if (bonusErr) console.error("web_apply_bonus_card failed (order goes without the bonus flag)", bonusErr);
    else if (bonus?.bonus_card) current = { ...current, bonus_card: true };
  }

  try {
    const url = await createCheckoutSession(stripe, admin, current, {
      site: siteFor(req), cancelUrl: `${siteFor(req)}/cart?canceled=1&o={ORDER_ID}`, shipLabel, email,
    });
    return json(req, 200, { url });
  } catch (e) {
    console.error("Stripe session failed", e);
    await admin.rpc("web_release_order", { p_order_id: order.id, p_status: "canceled" });
    return fail(req, 502, "server_error", "Checkout hit a snag. Please try again in a minute.");
  }
});

function offersUnavailable(req: Request, tokens: string[]) {
  return fail(req, 409, "offers_unavailable",
    tokens.length === 1
      ? "One of your offers can't be paid anymore (its 24 hours ran out or it was closed). We took it out of your cart."
      : "Some of your offers can't be paid anymore (their 24 hours ran out or they were closed). We took them out of your cart.",
    { offer_tokens: tokens });
}

/** Expire any open Stripe checkout for these offers (their own pay link, or an earlier cart checkout that holds
 *  them) and release earlier cart orders, so only the new checkout can be paid. Returns true if one was
 *  already paid (then stop). */
// deno-lint-ignore no-explicit-any
async function closeOtherCheckouts(stripe: Stripe, admin: any, offerIds: string[]): Promise<boolean> {
  const { data: own } = await admin.from("web_orders").select("id, source, stripe_session_id")
    .in("offer_id", offerIds).eq("status", "pending");
  const { data: inCart } = await admin.from("web_order_items").select("order_id, web_orders!inner(id, source, status, stripe_session_id)")
    .in("offer_id", offerIds).eq("web_orders.status", "pending");
  const orders = new Map<string, { id: string; source: string; stripe_session_id: string | null }>();
  for (const o of own ?? []) orders.set(o.id, o);
  for (const r of inCart ?? []) orders.set(r.web_orders.id, r.web_orders);
  for (const o of orders.values()) {
    if (o.stripe_session_id) {
      try {
        const sess = await stripe.checkout.sessions.retrieve(o.stripe_session_id);
        if (sess.status === "complete") return true;
        if (sess.status === "open") await stripe.checkout.sessions.expire(sess.id);
      } catch (e) {
        console.error("Could not close an earlier checkout", o.id, e);
        throw e;
      }
    }
    // an earlier cart checkout: give its cards back (offer cards return to their offer hold)
    if (o.source === "cart") await admin.rpc("web_release_order", { p_order_id: o.id, p_status: "canceled" });
  }
  return false;
}
