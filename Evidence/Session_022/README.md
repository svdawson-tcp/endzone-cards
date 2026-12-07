# Session 022: Show Planner, build 1

**Branch:** `show-planner` · **Engineer:** Claude · **Approver:** Scott Dawson · **Date:** 6 Dec 2026
**Scope:** project doc `claude/Show_Planning_Scope.md`. Colton answered the 9 design questions by email on 6 Dec; Scott said start build 1 the same evening.

## What was built
| Area | Pieces |
|---|---|
| Database (`drizzle/migrations/0042_show_planner.sql`) | `show_checklists` (Colton's master checklist; empty = the 21-item default from what he said he brings plus the first-show shopping list). `show_plans` (one per website show with kind TABLE: answers, research, plan, sources, draft/approved). `show_plan_runs` (every AI run with tokens and searches). `tasks.show_plan_id`. Functions: `get_show_checklist`, `set_show_plan_answers`, `approve_show_plan`, plus service-role-only `claim_show_plan_run` (40 runs a month, 3 per show per day), `finish_show_plan_run`, `show_plan_context`, `save_show_plan_draft`. |
| Edge function `show-plan` | Checks the caller owns the TABLE show, claims a run, then two Claude calls: (1) research with the web search tool (max 6 searches, located near Harrisburg); (2) the plan with structured output. A fact only keeps its link if that URL came back from the search; otherwise it is marked "CHECK THIS". Saves a draft through `save_show_plan_draft`. |
| App | **Show Planner** in the menu (`/show-planner`): upcoming TABLE shows with NO PLAN / DRAFT / PLAN READY, and the master checklist (add, remove, reset). **Plan page** (`/show-planner/:id`): quick questions (table number, paid, helper, what he's bringing, giveaway prize, notes) → "Build my plan" → summary, what was found with sources, ask-the-promoter list, checklist with ticks (saved as he ticks), follow-us giveaway with sign text, popular buys, timeline with editable Facebook + Instagram drafts and Copy buttons, Approve. **Website → Shows:** TABLE shows get a "Plan" button. |

## Colton's decisions carried into the build
- Name **Show Planner**; drafts for **both Facebook and Instagram** in his voice (from his three posts); **follow-us giveaway** at the table; short **popular buys** note (no buying budget); reminders at **14, 7, 2 days, night before, day after**; payments **PayPal, Cash App, Venmo, cash, card**; checklist starts from what he brings (price stickers, pens, laptop, fanny pack, backpack) and what he owns.
- Debrief (day after) and Show Mode are build 2. In build 1 the day-after step is a To Do task ("thank-you post, log sales, debrief").

## Rules enforced in the database
- Only the show's owner builds, edits and approves; the mentor reads plans and the tasks they create.
- The app can change plan wording, ticks and answers only. Research, sources, status and dates change only through the functions (guard trigger).
- Approving is one transaction: plan saved, open tasks from an earlier approval replaced, done tasks kept. Due date = show date − days before (the day after counts from the end date), never before today. A step with a post gets "Post drafts are in Show Planner." in its task notes.
- Regenerating a plan sends it back to draft; tasks from the last approval stay until he approves again.
- `show_plan_context` gives Claude counts and player names only: no collector names or emails.

## Verification
- **Replica tests** (`drizzle/tests/0042_replica_setup.sql` + `0042_show_planner_tests.sql`): 9 groups, all pass (`replica_test_run.txt`): default and saved checklist, bad items refused, owner/mentor/stranger rights, table-shows-only, guard on research/status, direct insert refused, approve dates (14 days, night before, day after, two-day show, past dates → today), re-approve keeps done tasks, regenerate → draft, run caps, context excludes deleted/old/other users' sales and unverified collectors and has no emails, service-role functions not callable from the app.
- **Plan clean-up** (`clean()` in `planner.ts`) checked with a local script: unknown URLs lose their link and become unsure, bad days default to the night before, empty timeline is refused, checklist additions go under "This show" unless they name an existing group.
- **Type check:** clean (`tsc.txt`). **Build:** passes (`build.txt`). **Lint:** 0 errors, 0 warnings in the new files. (The nav files keep their pre-existing design-lint errors; this change adds none.)
- **Mobile (390px, mocked data layer):** `planner_list_390.png`, `planner_questions_390.png`, `plan_top_390.png`, `plan_giveaway_390.png`, `plan_posts_390.png`. The plan in the screenshots is sample content, not a real AI run.
- **Not yet verified:** a live AI run. It needs the function deployed with `ANTHROPIC_API_KEY` (already set for `read-card`). First run should be on the test account with a real show.

## Release (each step with Scott's OK)
1. ✅ 6 Dec 2026 ~9:00 pm ET, with Scott's OK: 0042 applied to production (EndZone project) through the Supabase connector, plus two follow-ups now in the same file (section 7): removed the INSERT grant on `show_plans` from signed-in users (RLS already blocked it) and pinned `search_path` on the two helper functions after the security advisor flagged them. Checked: RLS on all three tables, `tasks.show_plan_id` present, default checklist has 21 items, the service-role functions can't be called by signed-in users or anon, anon can't read plans. The remaining new advisor notes (`approve_show_plan` and `set_show_plan_answers` callable by signed-in users) are intended: both check the caller is the show's owner, like `complete_checkup`. Existing data untouched (0 plans, existing tasks unchanged).
2. ✅ 6 Dec 2026 ~9:05 pm ET, with Scott's OK: `show-plan` deployed (version 1, ACTIVE), same settings as the other EndZone functions (JWT check off at the gateway; the function checks the signed-in user itself). It now carries its own small `http.ts` (CORS, JSON replies, service client) instead of importing from `read-card`, so it deploys on its own. Uses the existing `ANTHROPIC_API_KEY` secret. A live call couldn't be made from this workspace (outbound network is restricted), so the first real run is step 3.
3. ✅ 6 Dec 2026 ~9:15 pm ET: Scott tested on the PR #4 deploy preview with his test account (a test TABLE show, Harrisburg City Card Show, Jan 23, added for him in the database, since the Website screen only works for the site owner). First live run OK: 6 searches, ~102k input / 7.5k output tokens, 8 facts all linked to returned pages, conflicting hours flagged, 8 ask-the-promoter questions; posts used his table number and giveaway prize in Colton's voice. Approve created 7 To Do tasks dated Jan 9 (×2), 16, 21, 22, 23, 24. The test show, plan and tasks were deleted afterwards (cascade); the run log row stays.
4. ✅ 6 Dec 2026 ~9:19 pm ET: PR #4 merged (`48f16c6`); Netlify production deploy published 02:19 UTC.
5. Colton builds the plan for his January show once it is in Website → Shows.
