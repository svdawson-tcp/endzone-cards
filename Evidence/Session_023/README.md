# Session 023: Quick questions after save + Monday Game Plan email

**Branch:** `workflow-nudges` · **Engineer:** Claude · **Approver:** Scott Dawson · **Date:** 12 Dec 2026
**Scope:** project doc `claude/Workflow_Prompts_and_Weekly_Email_Scope.md`. Colton answered the 14-item email on 12 Dec; Scott said build it the same evening.

## Why
12 Dec usage check: Featured 0 picked, Show Planner never used by Colton, Monthly Checkup never opened, On the Hunt 0 photos, discount codes 0 uses, Headliner stuck on a card that sold 9 Dec, Most Wanted last edited 7 Nov — while Colton added ~1,100 cards and logged ~900 sales in 30 days. So the features come to him at moments he's already in the app.

## What was built
| Area | Pieces |
|---|---|
| Database (`drizzle/migrations/0045_workflow_nudges.sql`) | `nudge_log` (every question shown + what he did; owner writes only through functions, mentor reads). `get_nudges(event, ref)` and `nudge_act(...)`. `website_settings.headliner_set_at` (trigger-kept). `web_orders.thanks_card_at`. Helpers `headliner_issue`, `nudge_picks`, `fast_sellers` (names cleaned the Vault's way), `wanted_choices`. `get_todo` + `todo_upkeep`. Email: `weekly_tip`, `weekly_score`, `todo_email_pending` (Monday 7 am), `todo_email_mark` (+ tip), `todo_email_log.tip`. |
| App | `NudgeProvider` (one bottom sheet for the whole app; nothing in mentor view; closing = "Not now"). Hooked into: Add/Edit card, single-card sale, bulk sale, new lot (incl. Got Cards? Mark bought), Website → Shows save/approve. Web Orders: "Thank-you card in the box (CSTHANKS10)" tick when marking shipped. To Do: new `upkeep` items with a button. Website screen opens a tab from `?tab=`. To Do switch now reads "Monday Game Plan email". |
| Edge function `todo-email` | Monday Game Plan: up to 5 plays with a button each, last week's score vs the week before, players selling fast that aren't on Most Wanted, tip of the week (7 tips, picked by the database, not repeated for 3 weeks). Urgent emails unchanged. |

## The questions (Colton's answers in brackets)
- Card saved, case card **$100+** → **Feature this card?** (6-spot limit) [yes]
- Card saved, **$50+**, headliner sold/off site/14+ days/none → **Make this your Weekly Headliner?** (+ optional line; after "Not now", waits a day) [yes]
- Sale of the Headliner / a Featured card → **3 replacement picks** (listed in last 3 weeks first, then price) [yes]
- Show / in-person / Facebook sale to a **new** named buyer (or a show sale with no name, once a day) → **welcome card** reminder [yes]
- Sale of a player with **3+ sales in 30 days** not on Most Wanted → **Add to Most Wanted?** (tap his position; "Not now" waits 30 days) [yes]
- New lot not at a show and not a shipped Got Cards? buy → **Did you drive?** (opens the trip log; "No drive" also clears the To Do prompt) [yes]
- Marking an order shipped → **Thank-you card in the box** tick [yes]
- TABLE show saved/approved with no plan → **Plan it now?** → Show Planner [yes]
- Not built: Most Wanted check on card add [no]; Got Cards? question on lots [no — Mark bought already links the lot]; "Looking for more of anyone?" [maybe → later].

## Verification
- **Database tests** (`db_test_run.txt`, `drizzle/tests/0045_nudge_tests.sql`): 26/26 pass, run against production data inside one call that ended in an error so everything rolled back (checked afterwards: no table, no functions, no column, headliner unchanged, Most Wanted unchanged). Covers every question's rule, no repeats, actions, refusals, RLS (app can't write the log; mentor gets no questions and can't answer), To Do upkeep, Monday timing (6:40 no, 7:40 yes, Sunday evening no), tip rotation, headliner date trigger, grants.
  - After the run two link strings changed (`/website` → `/website?tab=headliner` and `?tab=wanted`); nothing else.
- **Type check:** clean (`tsc.txt`). **Build:** passes (`build.txt`). **Lint:** new files 0 errors (1 fast-refresh warning, same pattern as the existing contexts); edited pages keep their pre-existing design-lint errors, none added (52 before, 52 after).
- **Mobile (390px)** — real `NudgeProvider` in a throwaway page, database replies mocked (sample cards drawn as coloured placeholders): `nudge_card_saved_390.png`, `nudge_after_feature_390.png` (toast + card removed; `nudge_act` called with `{feature, done}`), `nudge_sale_saved_390.png`, `nudge_lot_saved_390.png`, `nudge_show_saved_390.png`, `nudge_welcome_390.png`. Two layout bugs found this way and fixed (clipped Headliner button label; long card names overflowing the pick rows).
- **Email:** `monday_email_390.png` — the real `digest()` rendered with the plays the database test returned; score and fast-seller numbers in the picture are sample values.
- **Not yet verified:** the sheet in the real app after a real save (needs the branch preview + migration), and a real Monday send.

## Release (Scott, 12 Dec 2026 ~6:10 pm ET: "Colton should test" — release so Colton tests in his normal app)
1. ✅ ~6:12 pm ET: 0045 applied to production (connector, migration `0045_workflow_nudges`; same text as tested except the two links). Checked: upkeep items for Colton (Got Cards? seller, 3 orders to ship, Headliner, Most Wanted, Harrisburg City plan), `nudge_log` empty, headliner date stamped, anon can't call `get_nudges`. New advisor notes only for `get_nudges` / `nudge_act` callable by signed-in users (intended: both act only for `auth.uid()`).
2. ✅ ~6:13 pm ET: `todo-email` deployed (version 2, JWT check off as before, with the repo's `_shop/shared.ts` → sends from mail.cssportscards.com). No Sunday digest on 13 Dec; first Game Plan Monday 14 Dec ~7:31 am ET.
   - Until the app is merged, the live app shows the new To Do items with the default icon and no button (checked: TodoList falls back to CalendarClock), and no quick questions yet.
3. Skipped: Scott chose Colton's own testing over a preview check.
4. Merge PR #7 → Netlify publishes. (Waiting: the merge was held for Scott's explicit OK.)
5. Short email to Colton: what he'll see and that every question can be skipped.
6. Review adoption in 30 days from `nudge_log` (shown / done / skip per question).
