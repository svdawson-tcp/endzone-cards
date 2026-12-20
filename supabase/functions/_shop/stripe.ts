// Stripe Checkout for cssportscards.com orders. Needs STRIPE_SECRET_KEY (Colton's account; test key first).
import Stripe from "npm:stripe@18.5.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { SITE } from "./shared.ts";

export function stripeClient(): Stripe | null {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  return key ? new Stripe(key, { apiVersion: "2025-08-27.basil" }) : null;
}

type Item = { price: number; discount: number | null; deal_free?: boolean | null; prize_free?: boolean | null; offer_id?: string | null; description: string; show_cards: { photo_front_url: string | null } | null };

type Order = {
  id: string; order_number: string; shipping: number; hold_expires_at: string; stripe_session_id: string | null;
  discount_code?: string | null;
};

// Stripe Checkout takes at most 100 line items. Up to that, one line per card (as before). Past it (orders of
// 101–250 cards, 0043), cards that cost the same are put on one line with a quantity ("12 cards at $3.00"),
// and the card names go in that line's description. The total is unchanged; the full card list stays in the
// order, EndZone and the emails.
export const STRIPE_MAX_LINES = 100;
// deno-lint-ignore no-explicit-any
type Line = any;

export function lineItems(items: Item[], discountCode: string | null): Line[] {
  const cents = (it: Item) => Math.round((Number(it.price) - Number(it.discount ?? 0)) * 100);
  if (items.length <= STRIPE_MAX_LINES) {
    return items.map((it) => ({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: cents(it),
        product_data: {
          name: it.description.slice(0, 250),
          ...(it.deal_free
            ? { description: `FREE with the Bargain Bin deal (was $${Number(it.price).toFixed(2)})` }
            : it.prize_free
            ? { description: cents(it) === 0
                ? `FREE with your Game Day prize (was $${Number(it.price).toFixed(2)})`
                : `$${Number(it.price).toFixed(2)}, less $${Number(it.discount).toFixed(2)} with your Game Day prize` }
            : it.offer_id
            ? { description: "Your accepted offer price" }
            : Number(it.discount ?? 0) > 0 && discountCode
            ? { description: `$${Number(it.price).toFixed(2)}, less $${Number(it.discount).toFixed(2)} with code ${discountCode}` }
            : {}),
          ...(it.show_cards?.photo_front_url ? { images: [it.show_cards.photo_front_url] } : {}),
        },
      },
    }));
  }
  const names = (list: Item[]) => {
    const all = list.map((it) => it.description).join(" · ");
    return all.length > 480 ? all.slice(0, 477) + "…" : all;
  };
  const groups = new Map<string, Item[]>();
  for (const it of items) {
    const key = it.deal_free ? `free:${cents(it)}` : it.prize_free ? `prize:${cents(it)}` : it.offer_id ? `offer:${cents(it)}` : `card:${cents(it)}`;
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  if (groups.size <= STRIPE_MAX_LINES) {
    return [...groups.entries()].map(([key, list]) => {
      const each = cents(list[0]);
      const n = list.length;
      const name = key.startsWith("free:")
        ? `${n} FREE card${n === 1 ? "" : "s"} with the Bargain Bin deal`
        : key.startsWith("prize:")
        ? (each === 0 ? "1 FREE card with your Game Day prize" : `1 card at ${money(each)} after your Game Day prize`)
        : key.startsWith("offer:")
        ? `${n} card${n === 1 ? "" : "s"} at your accepted offer price of ${money(each)}`
        : `${n} card${n === 1 ? "" : "s"} at ${money(each)}${discountCode && list.some((it) => Number(it.discount ?? 0) > 0) ? ` (after code ${discountCode})` : ""}`;
      return { quantity: n, price_data: { currency: "usd", unit_amount: each, product_data: { name, description: names(list) } } };
    });
  }
  // Almost every card a different price: split the cards into up to 100 lines, each line's price the sum of its cards.
  const size = Math.ceil(items.length / STRIPE_MAX_LINES);
  const lines: Line[] = [];
  for (let i = 0; i < items.length; i += size) {
    const list = items.slice(i, i + size);
    lines.push({ quantity: 1, price_data: { currency: "usd", unit_amount: list.reduce((t, it) => t + cents(it), 0),
      product_data: { name: `Cards ${i + 1}–${i + list.length} of ${items.length}`, description: names(list) } } });
  }
  return lines;
}

/** Create the Stripe Checkout session for a pending order and remember its id on the order. */
export async function createCheckoutSession(
  stripe: Stripe, admin: SupabaseClient, order: Order,
  opts: { email?: string; cancelUrl: string; successUrl?: string; site?: string; shipLabel?: string },
): Promise<string> {
  const { data: items, error } = await admin.from("web_order_items")
    .select("price, discount, deal_free, prize_free, offer_id, description, show_cards(photo_front_url)").eq("order_id", order.id);
  if (error || !items?.length) throw new Error("Order has no items");

  // Stripe sessions must live 30 min–24 h. The hold always outlasts the session by a few minutes.
  const now = Math.floor(Date.now() / 1000);
  const holdEnds = Math.floor(new Date(order.hold_expires_at).getTime() / 1000);
  const expiresAt = Math.min(holdEnds - 120, now + 23 * 3600);
  if (expiresAt < now + 30 * 60) throw new Error("Hold too short for a Stripe session"); // caller extends holds first

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    payment_method_types: ["card"], // no delayed methods (ACH etc.): payment must be final when the hold ends
    // A discount code lowers each card's price by its share (web_apply_discount) and a Bargain Bin deal card is $0
    // (web_apply_bin_deal); shipping is never discounted.
    line_items: lineItems(items as unknown as Item[], order.discount_code ?? null),
    shipping_address_collection: { allowed_countries: ["US"] },
    shipping_options: [{
      shipping_rate_data: {
        type: "fixed_amount",
        display_name: opts.shipLabel ?? "Flat-rate shipping (one per order)",
        fixed_amount: { amount: Math.round(Number(order.shipping) * 100), currency: "usd" },
      },
    }],
    ...(opts.email ? { customer_email: opts.email } : {}),
    expires_at: expiresAt,
    client_reference_id: order.id,
    metadata: { cs_order_id: order.id, cs_order_number: order.order_number },
    payment_intent_data: {
      description: `CS Sports Cards order ${order.order_number}`,
      metadata: { cs_order_id: order.id, cs_order_number: order.order_number },
    },
    success_url: opts.successUrl ?? `${opts.site ?? SITE}/cart?paid=${encodeURIComponent(order.order_number)}`,
    cancel_url: opts.cancelUrl.replace("{ORDER_ID}", order.id),
  }, { idempotencyKey: `cs-${order.id}-${expiresAt}` });

  // Point the order at the new session FIRST, so the webhook ignores the "expired" event of the old one.
  await admin.from("web_orders").update({ stripe_session_id: session.id }).eq("id", order.id);
  // An offer order can get a new session each time the buyer clicks PAY; close the previous one so
  // only one can ever be paid. (If both somehow get paid, the webhook refunds the extra one.)
  if (order.stripe_session_id && order.stripe_session_id !== session.id) {
    try { await stripe.checkout.sessions.expire(order.stripe_session_id); } catch { /* already closed */ }
  }
  return session.url!;
}
