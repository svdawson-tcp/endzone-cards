# Session 024 — Game Day step 1: prize codes in checkout (Dec 20 2026)

Plan and decisions: claude.ai/artifact/Kk6z4v3BUy4iNZPrBWrjjn (Scott approved all suggestions Dec 20).

## What changes
- **Database (0046_game_day_prizes.sql):** `web_game_prizes` (one code per winner, email-locked, 14 days, one prize
  per email per Eastern week), `web_game_plays` (play counts for the EndZone tracker), `web_issue_game_prize`
  (service role only), `web_apply_game_free_card` (new), `web_check_discount` / `web_apply_discount` /
  `web_complete_order` extended. `web_orders.prize_code`, `prize_discount`; `web_order_items.prize_free`.
  The `web_orders.discount_code` foreign key to `web_discount_codes` is dropped (a game % prize is stored there too).
- **shop-checkout:** `check_code` answers with `kind`; new `prize_code` field applied after the bin deal and before
  the % code; refusal `prize_invalid` releases the order and says why.
- **_shop/stripe.ts:** prize card labelled "FREE with your Game Day prize" (or "$x, less $2.00 …").
- **stripe-webhook:** order emails show the prize line and the FREE (Game Day prize) tag; the code line no longer
  counts the prize amount.
- **EndZone Web Orders:** "Game Day prize CODE (free bin card)" line and a FREE · GAME DAY PRIZE tag.
- **Site cart (cs-sportscards):** a free-card slot next to the % code (same box, same email), totals mirror the server.

## Tests
### Database dry run on real cards (rolled back; order-number sequence put back to 1107)
| Check | Result |
| --- | --- |
| Issue 5% prize | GAME5xxxxx, 14 days |
| Second prize same email same week | refused: weekly_limit |
| 7% prize | refused: BAD_PRIZE |
| Wrong email / unknown / expired / already used | refused with the right message each |
| CSWELCOME10 for a new email | still valid (regression) |
| % prize in free-card slot, free card in % slot | both refused with a clear message |
| $2 bin + $3 bin + $30 case card, free card + 10% game code | $2 off the $2 card, 10% of the other $33 = $3.30, total $35.70 incl. $6 shipping; items sum = total; sale gross sum = total |
| Sale notes | "(Game Day prize GAMEBIN…, $2.00 off)", "(code GAME10TESTA, $x off)" |
| Prizes after payment | both marked used; reuse refused |
| Free card with only one card in the order | refused: "Your free card comes with an order…" |
| Free card with no bin card | refused: "Add a Bargain Bin card…" |
| Plain order (no codes) | subtotal 50, discount 0, total 56 (unchanged) |
| anon / authenticated can call issue or free-card functions | no |

First attempt found the discount_code foreign key; fixed in the migration and re-run.

### Functions and app
- `deno check` shop-checkout and stripe-webhook: pass. EndZone `tsc`: pass.
### Cart in a browser (390 and 1280 wide, stubbed server)
- $2 bin + $5 bin + $50 case, free card + 10% code: −$2.00 prize, −$5.50 code, total $55.50 (matches server math);
  FREE · PRIZE tag on the $2 card; checkout sends code, prize_code and one email.
- Server refusal of the free card: prize dropped, total recalculated ($57.30), message shown, nothing charged.
- No sideways scrolling, no script errors.

## Not yet done
- Not applied or deployed. Needs Scott's OK.
- Not yet tried with a real Stripe payment (first real prize comes with step 2).

## Go-live (20 Dec 2026, evening, Scott approved)
- 0046 applied to production; checked: 2 tables, CSWELCOME10 valid (kind percent), web_apply_game_free_card present, anon cannot issue prizes.
- shop-checkout v13 and stripe-webhook v14 deployed (verify_jwt false). Boot check via pg_net: CSWELCOME10 → valid/percent; GAMEBINZZZZZ → refused; webhook unsigned → 400.
- Webhook bundle now carries the current _shop/shared.ts (mail.cssportscards.com sender, plain-text part), matching the other shop functions.
- Site: Netlify deploy 6b284cec91f735fc3905e12f from cs-sportscards game-day-step1 (a69d32d) + preview page; cart.js?v=20261220a live.
- EndZone Web Orders change waits for the branch merge to main.
