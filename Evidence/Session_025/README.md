# Session 025 — Game Day step 2: Higher or Lower and Breakaway Run at /games (20 Dec 2026)

Plan: claude.ai/artifact/Kk6z4v3BUy4iNZPrBWrjjn. Scott said "Proceed" to step 2 on 20 Dec ~16:51 ET.

## What was built
- `drizzle/migrations/0047_game_day_games.sql`: game on/off switches in website_settings, `web_game_runs`
  (server-side state of every run), `web_mailing_list` (opt-in "new drops and articles", unticked by default),
  service-role functions web_game_start / status / recent_cards / hl_deal / hl_photo / hl_pick / br_finish /
  choice / claim, and `get_game_day_stats` (owner or mentor) for EndZone.
- `supabase/functions/game-day/index.ts` (verify_jwt off): deals Higher or Lower pairs from get_shop_cards
  (6 Bargain Bin + 4 Case pairs, 15–60% apart, different players, cards this device saw in the last 3 days skipped),
  streams pair photos so the page never sees a card's storage address (the public card list ties that address
  to a price), Breakaway roster (6 football cards from the Case), emails prize codes (Resend, orders@mail.).
- cs-sportscards: `games.html`, `js/games.js`, GAME DAY link in every page's menu and footer, home-page tile,
  sitemap entry.
- EndZone: Website → Game Day tab (`GameDayPanel.tsx`): on/off per game, plays this week vs last and since
  launch, 28-day chart by game, wins, codes sent/used, latest 25 codes, email list size.

## Cheating limits (server side)
- HL: answers never leave the server before the pick; a pair's photos are served only once it's on the clock;
  12 s allowed per pick (8 s on the page + photo loading). Pick for a round that isn't on the clock is refused.
- Breakaway: touchdown refused if under 13 s after kickoff (2 s count + 82 yd at 7 yd/s = 13.7 s) or over 5 min.
  Not covered (accepted in the plan, version 2 if abuse shows): a script that waits 13 s and reports a touchdown.
- 3 runs/day per game per device; 15 per network (IP hashed with the date). One prize per email per week
  (0046). Claim within 1 hour. Codes by email only.

## Tests
- Rolled-back dry run on production (`dryrun_0047.sql`), all as expected:
  photo hidden before deal and for the next pair; 5 right → choice/5; risk + miss → banked 0, nothing to claim;
  pick after run over refused; claim → GAME5…; same email again returns it (resend); other email refused;
  opt-in on list; late pick (13 s) loses; 4th run refused; status 0/3 left; weekly limit across devices;
  10 in a row → GAME10…; 16th run from one network refused; fast TD refused; Rookie TD → choice/5;
  fast All-Pro TD refused and 5% lost; All-Pro TD → 10 → GAME10…; 4th Breakaway refused; tackle → 0;
  claim after 2 h refused; switch off → "off"; game code valid at checkout (percent 10);
  stats for owner, NOT_OWNER for a stranger; anon/authenticated cannot call any game function;
  authenticated can call stats, anon cannot. Win counts re-checked after switching them to the runs table.
- deno check game-day passes; EndZone tsc and vite build pass.
- Browser (Playwright, stand-in server) at 390 and 1280: full 10-in-a-row run with cash-out screen, risk,
  claim form with opt-in (request carries opt_in true), timer runs out → pick -1, Breakaway tackle → finish
  tackled, no page errors, no sideways scroll. Touchdown path with defenders removed: Rookie TD after 15.4 s
  (above the 13 s floor), cash/risk screen, All-Pro TD → 10% claim form. Screenshots in this folder.
- Not yet tested: the real function against the real database (needs 0047 applied), real emails, Colton on his phone.

## Go-live (20 Dec 2026, ~17:15 ET, Scott said yes)
- 0047 applied (apply_migration 0047_game_day_games). game-day deployed v1 (verify_jwt false).
- Real end-to-end against production through the function (pg_net): status 3/3 on; roster of 6 football Case
  cards; HL start dealt 10 pairs (6 bin + 4 Case, all 1.15–1.6 apart, same section, network hash set); deal
  returned photo links; photo of the pair on the clock 200 image/jpeg, next pair 404; a pick 14 s after the deal
  counted as late; a Breakaway TD 8.3 s after kickoff refused; a 14 s Rookie TD banked 5%; risk → All-Pro TD
  after 15 s banked 10%; claim → GAME10… emailed to svdawson@gmail.com (arrived, Promotions tab) and valid at
  checkout. The 3 test runs, their plays and the test code were then deleted (tables back to 0 rows).
