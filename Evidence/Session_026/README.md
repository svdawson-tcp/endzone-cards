# Session 026: a web page for every card on cssportscards.com (25 Dec 2026)

Scott approved the plan on 25 Dec: "On hold for another buyer" wording, sold cards show just "Sold", sold pages stay up
but leave Google after 90 days. Site code: cs-sportscards branch `card-pages`. Database: `0050_card_pages.sql` (one new
read-only public function, `get_card_page`; nothing existing changes).

The plan had two new functions. Only one was needed: the sitemap and the /cards list read `get_shop_cards`.

## Tests (nothing here touched the live database, Stripe or email)
- `drizzle/tests/0050_card_pages_tests.sql`, as the public role on a full local copy of the schema: available / held / sold /
  expired hold / unpublished / lost / unknown; exact field list; no cost, market price, offer floor, cert number, sale
  price or buyer in any answer; another account's card not shown. The copy's get_shop_cards matched live (same md5).
- `test_card_pages.py`: 203 browser checks at 1280 and 390 wide, with the real shop-checkout, shop-offer, shop-offer-pay
  and vault functions running against the local copy and a simulated Stripe (`stripe_fake.ts`). Covers cart, bin deal,
  offers, offer pay link, checkout hold/cancel, server refusing held and sold cards, saves, codes, old #card- links,
  Back/Forward/reload, JavaScript off, privacy, structured data, sitemap, database down (503).
- Netlify preview with made-up cards: https://cs-card-pages-preview.netlify.app/shop (own Netlify project and Supabase
  branch `card-pages-test`; delete both after release). schema.org validator: 0 errors, 0 warnings.

## Bugs the tests caught (fixed)
- Reload with the pop-up open, then Back: address changed but the card page stayed on screen.
- Phones: the save heart covered the pop-up's close button.

## Not tested
- Real cards through get_card_page (needs 0050 on live), a real payment, stripe-webhook and discount-code redemption
  (code unchanged), a real iPhone, and link previews inside Facebook/Instagram/iMessage.

## Never create a full Supabase branch by replaying all migrations
The history includes photo_convert_cron_oneoff (calls the live photo function every 15 seconds) and tick functions with
the live address written in. The test branch stopped at 0005 (no base tables) and got only hand-made tables.
