# Status

## In review 2026-12-31: SI metrics lose their target labels (branch `hannah/remove-target-labels`, from `master` `8dd9f44`; not merged)

- The review's SI cards no longer show "At target", "Near target" or "Off target" beside each metric. The label
  compared today's value with the final target and ignored the timeline, so an SI its lead marked On track could
  also read Off target. The lead's status is now the only one on the card.
- Each metric keeps its progress bar, percent, value and target. Pillar statuses are unchanged.
- The rule behind the label (`measureRag`) had no other use and is removed with its tests. No schema, data or
  percent complete change.

## In review 2026-12-30: the charter form can set the working team (branch `hannah/working-team`, from `master` `cebac53`; not merged)

- The charter page has always shown "Working team", but the simplified form (`1d66061`) dropped the field, so
  no one could fill it in. The new and edit forms now have a people picker for it, under SI lead.
- It is a label only: team members get no Inbox tasks and no edit access. The same people can edit it as before
  (admins and editors), and the save is audited with the rest of the charter.
- **No schema change:** it uses the existing `Initiative.supports` column. A team that can't be read is refused.
- Renaming someone in People also renames them in working teams.
- While the plan draft holds an SI the form shows the team read-only: the draft and the published plan format
  don't carry it. MCP can't set it either. Both are possible follow-ups.
- Saving was tested with a mocked database only.

## In review 2026-12-30: an SI's lead can enter % complete themselves (branch `hannah/own-percent-complete`, from `master` `7fe932a`; not merged)

- A charter's Progress, Value, & KPIs section now asks how % complete is set: calculated from a chosen
  metric (or the SI's dollars), or entered by the lead as a whole percent. This replaces "Use for % complete".
- The metric form has two parts: the wording people read, then optional numbers (unit, start, target,
  stretch). Turning the numbers off clears them; past values stay.
- The monthly update (Inbox and the SI page) saves in one go. It asks for each metric that has numbers
  (optional) and for % complete when the lead enters it (required). Metrics without numbers are no longer
  asked for. Values are dated today, or the month's last day once it has passed.
- **No schema change.** The lead's percent is a row in `InitiativeMeasure` with kind `OWN_PCT` whose
  readings are the monthly percents; its target is 100 while it sets the percent and null otherwise. Lists,
  Inbox and MCP leave it out of the metrics. Published months show their own entry.
- Existing SIs are unchanged until someone switches them. Enablers (NON_VALUE) still follow their status.
- MCP: `get_initiative` says who sets the percent, and `add_si_update` takes an optional `pctComplete`.
- **Changes how % complete is calculated and an MCP write: needs engineering review (AGENTS.md).** Saving
  was tested with a mocked database only.

## In review 2026-12-28: renaming someone in People also renames their login (branch `hannah/rename-updates-login-name`, from `master` `35032aa`; not merged)

- A person's name is stored twice: on the roster (People page, name suggestions) and on the login. Editing
  People changed only the roster, but the Inbox and an SI lead's edit rights go by the login name, so a
  renamed lead could stop seeing their SIs. Saving a person in People now sets the login with the same
  email to the same name, and audits it (`people/roster/actions.ts`).
- A rename also carries over milestones and action items that name only that person. Items listing several
  owners are left alone.
- It runs on every save, so opening a person whose names already differ and saving corrects them. No
  script, schema or data change. A signed-in person sees the new name within about a minute (session cache).
- **Admin-only as before, but the login name decides what a lead may edit: needs engineering review
  (AGENTS.md).**

## In review 2026-12-28: a month loaded from a review brief shows its own figures (branch `hannah/november-review-figures`, from `master` `40eb825`; not merged)

- November 2026 was loaded by brief, and its headline EBITDA and NOI cards were blank:
  `review-report-data.ts` read only `USER_REVIEWED_REPORT` rows, and a brief writes `REVIEW_BRIEF`.
  Both are now read, on the headline cards, scorecards, reviewed tables and charts. Hand-entered
  (`MANUAL`) values are still left out.
- A pillar card's month line and its second basis (ex-OTA beside reported) took the first stored row of
  any month, so November showed October's 330 adds, 12.2% churn, etc. Both now match the review month
  (`review-data.ts`). The Download deck reads the same data.
- The "Oct Adj. EBITDA" and "Oct Shop NOI" card titles now name the review's own month.
- **Changes which KPI rows the review reads: needs engineering review (AGENTS.md).** No schema, auth or
  data change, and no script to run. Not checked against production data before merge.

## In review 2026-12-28: Grow New Units goal line without October budgets (branch `hannah/grow-goal-line`, from `master` `da84521`; not merged, not run)

- A goal line is stored once per measure, so October's "YTD budget 2,608 (+28%) · full-year budget 3,152"
  also showed on November's card. `prisma/configure-grow-goal-line-2026-12.ts` sets
  `user_review:bd_unit_adds` to "2026 goal +3,148 units · FY27 22% gross adds (30% stretch)".
  3,148 is the BD 2026 Master's full-year budget, read 2026-12-28 (October read 3,152 from the same live file).
- Dry run by default; it refuses to write if the stored line has changed. **Production content change:
  engineering runs it after merge, with approval.** No schema, auth, figure, mapping or status change.
- Every month's card changes, October included. The line now states a 2026 goal in units, so a month with
  no approved status is rated YTD against 3,148 (October would read On track; its approved status stands).
  2027 months have only the FY27 percentages, which a unit count cannot be rated against.

## In review 2026-12-15: the review's Financials section drops the reviewed report tables (branch `hannah/drop-report-tables`, from `master` `25e6f28`, master `29fcac5` merged in; PR #62, not merged)

- Hannah asked to remove "Base Business P&L" and "Operating, unit economics and other reviewed KPIs"
  from the Strategy Review's Financials section. `review-view.tsx` no longer renders them (nor their
  Edit Mode table editor, nor the "No user-reviewed report tables" note). The charts and financial
  so-whats stay.
- Display only: the report data, its loaders, `ReportSectionTable` and `TableCellsEditor` are untouched,
  so the tables can come back by restoring the block. No schema, data or auth change.

## Merged 2026-12-15: a status-only SI update keeps the month's words (branch `hannah/si-update-keeps-text`, from `master` `25e6f28`; PR #61)

- The review shows each SI's newest update for the month whole, so an update through MCP
  (`add_si_update`, e.g. Claude asked to "set it to On track") that gave only a status used to show
  the progress and what next as TBD. Now a field left out keeps what the month's newest update says;
  null or blank still clears it. Each save is still a new `InitiativeUpdate` row, so history is unchanged.
- Edit Mode always sends all three fields, so it behaves as before. The Inbox's own update dialog does
  not go through `addSiUpdate`. The `add_si_update` description tells Claude the rule.
- **Changes an MCP write's behaviour: needs engineering review (AGENTS.md).** No schema, auth or data
  change. New test in `review-edits.test.ts`.

## Merged 2026-12-09: a shorter Download deck (branch `hannah/concise-deck`, from `master` `41e35c0`; PR #60, live)

- **Download deck** now builds a short deck (about 6 slides) instead of one slide per area and per SI:
  a **strategy house** (mission and goal, the summary cards, the summary headlines, a column per pillar
  with its measure, targets and status, and the enablers along the foundation), then the areas **two to
  a slide**, each SI one **scorecard row**: status, % complete with a bar, the first KPI's reading against
  its target, a dot per milestone (done, past due, upcoming) with the next one's date, open and past-due
  dependencies, and the month's update or a "No <month> update" chip. An area with more than nine SIs
  runs over slides of its own. The cover, the standings table slide and the per-SI slides are gone.
- The longer words move to **speaker notes**: summary and area so-what bodies, the reading notes, each
  SI's objective, every KPI, the update in full, and past-due milestones and dependencies by name.
- `src/lib/review-deck.ts` adds per-SI milestone and dependency counts (past due = open with a day
  before the day the deck is built), the first KPI and % complete as shares, and each area's standings
  lines. Same data the page already loads; nothing stored. No schema, auth, dependency or data change.
- Typecheck, lint, build and the deck tests pass. The same four tests as before fail on Windows
  (`app-entry-guards`, `primary-measure`, path separators) in files this change does not touch. Checked by
  rendering the October content through the new renderer and exporting it from PowerPoint; **the button
  itself was not clicked in a browser** (no local database).

## Merged 2026-12-08: Download deck on the Strategy Review (branch `hannah/download-deck`, from `master` `26498c4`; PR #57 with PR #58)

- **Download deck** in the review's header builds the month as a PowerPoint on the Awayday template:
  cover, summary cards and so-whats, Where the pillars stand with the month's reading notes, then each
  pillar and enabler (status, measure, target, objective, so-whats) followed by a slide per SI (status,
  lead, sponsor, % complete, metrics, next three milestones, latest progress, what next).
- Every word and figure comes from the plan, period and report the page already loads
  (`src/lib/review-deck.ts`), with the page's own statuses and fallbacks; nothing is stored. The file
  is built in the browser (`src/lib/review-deck-pptx.ts`), loading pptxgenjs only on click.
- **New dependency, needs engineering review (AGENTS.md):** `pptxgenjs` 4.0.1, which brings jszip,
  image-size, https and its own @types/node. `npm audit` flags image-size 1.x (denial of service in
  its JXL/HEIF/ICNS parsers); the browser build used here does not import image-size.
- No schema, migration, auth, role or data change. Typecheck, lint, build and the new tests pass; four
  tests fail on Windows (`app-entry-guards`, `primary-measure`) on path separators, in files this
  change does not touch. The renderer was checked in PowerPoint with the October content; **the
  button itself was not clicked in a browser** (no local database).

### Engineering review follow-up

The follow-up to PR #57 carries the executive KPI scope and reporting basis into
the deck and splits long standings tables across slides with repeated headings.
The parity test now reads badge props directly. A scoped npm override pins
PptxGenJS's unused image-size dependency to 2.3.0, which contains fixes for both
advisories. The dependency and export remain subject to engineering review.

## Pushed to `master` 2026-12-02 (no PR): Back goes to the last screen (branch `fix/back-to-last-screen`, from `master` `20508ad`)

- The page header's **Back** returns to the last screen visited in this tab (kept in
  `sessionStorage`), skipping a form once it is left. With no last screen it uses its fixed link.
- Opening the **full charter** from the review's charter dialog and going back, by Back or the
  browser's, reopens that charter. No schema, auth or data change. Not checked in a browser.

## Pushed to `master`: SI P3 to P7, the full review and the October edit tools (2026-12-02, no PR)

- Angel asked for this push to live **without a PR**, after a backup. It overrides the PR and
  engineering review rules in AGENTS.md for this push only; **engineering review is still owed** on
  P6, B-2, B-3, the publish and AI paths, and the chart and table overlays.
- No schema, migration, dependency, CI or Wrangler change. `plan.draft` stays **off** on live.
- Backup: Neon branch `pre-si-live-2026-12-02` and a `pg_dump`, taken before the push.
- The October 2026 review content (so-whats, data as of, meeting date, chart points, Financials
  cells) is copied from the local review to live in a separate audited step; other months, KPI
  rows and live's own data are untouched. October stays a draft on live.
- Code checks before the push: typecheck, lint, build, unit and Postgres tests, OpenNext build, and
  a smoke run of the pages on a copy of live. **Not checked in a browser; no real AI call made.**

## Pushed to `master` 2026-12-02: review assistant and Edit Mode (2026-12-02, branch `feat/review-assistant-edit-mode`, from `fix/review-nav-and-sources` `3ad0862`)

- **AI assistant** button (sparkles) in the review's header; it turns Edit Mode on and opens the
  assistant. Same people as before: admins, with AI features on and a key.
- **Clear chat** in the assistant, confirmed in the page. A marker row hides what was said before
  from the panel and from Claude; nothing is deleted, and suggestions and staged changes stay.
- **Suggest** on each section the server takes suggestions for: details, reading notes, summary,
  financials, each pillar and enabler, data notes. It sends one message through the existing chat
  (same route, rate limit, AI switch); the suggestion still waits for Accept. The request asks for a
  suggestion to decide (rewording when the facts are right; details change only when a Resource
  states another value), and the panel shows each open suggestion with Accept and Reject under the
  conversation. **Not covered:** the
  strategy house and SI updates, which a review brief cannot state; that needs server work.
- **Plan draft** left the sidebar; its pages and `plan.draft` work as before. SI leads (not editors)
  now reach it only from an SI's draft notice or by URL.
- **History and changes** in Edit Mode: the draft's Changes and Versions lists in a panel, for
  editors and admins while `plan.draft` is on. Undo and redo there stay on the review.
- No schema, migration, dependency, auth, role or rate-limit change. Engineering should review the
  assistant change (`review-chat.ts`, `assistant-reads.ts`, `review-chat-actions.ts`) and the draft
  actions' new `stay` (`plan/draft/actions.ts`). Not checked in a browser; no real AI call made.

## Pushed to `master` 2026-12-02: review header and section links (2026-12-02, branch `fix/review-nav-and-sources`, from `review/si-full` `c8cded4`)

- The review's header no longer lists the finance files; they stay in **Sources** at the bottom.
- The section links match the reviewed report: Summary, Financials, M&A, New Units, Retention,
  TRevPAR, Margin, Guest, Sources. The other sections stay on the page without a link.
- The month's details (plan, prepared by, meeting, data as of) moved into the page header, under
  the lead. Long status wording wraps inside its strategy house column instead of overflowing.
- **Trend charts can be edited by hand** (Edit Mode, editors and admins): a month by series table
  adds or changes points, blank takes a typed point off. Points are stored per review month in
  `Setting` (`review.chartPoints.<month>`), audited, and carried into later months' reviews; they are
  never a KpiObservation, so tables, scorecards, headlines and statuses don't read them, and the
  loaded figure stays stored and shows again when the typed one is cleared. A published month, and a
  month before a published one, is locked. Typed points are marked on the chart (†, with who).
  They are not recorded as a Manual resource or in Ask.
- **The Financials tables can be edited by hand** the same way (`review.tableCells.<month>`): the
  text is shown as typed, with the colour the person picked, for that month only. A typed actual
  hides the comparisons calculated from the loaded one. Budgets and prior years are never worked
  back from a typed percentage. **For engineering review:** it changes
  what a KPI chart shows.
- No schema or auth change; KPI values and calculations are unchanged.

## Pushed to `master` 2026-12-02: full review of the project, two rounds (2026-12-02, branch `review/si-full`, from `stable/si-p7` `bd79ba5`)

- **Pushed without a PR** (see the top entry): not reviewed by engineering, no data step
  run. No schema, migration, dependency, CI or Wrangler change. `session.ts` and the
  other auth internals are untouched; access checks are **stricter** in their callers
  (below), which engineering should review with the rest of the chain.
- **What it was:** eleven fresh-context reviews over two rounds (the plan draft's
  storage and publish; decks and AI fill; edits, access and MCP; the assistant; how the
  steps work together; every other entry point; documents and dead code; then the fix
  commits themselves, every screen as each kind of person, a second security pass, and
  the review's numbers and statuses), each followed by fixes with tests.
- **Fixed, the ones that matter most:**
  - **The draft could lock itself for good.** Undone changes were never cleared, and at
    5,000 unpublished rows every load, save and publish refused. Now a publish settles
    every change made so far (`PlanRelease.throughSeq`), undone ones don't count, and a
    write is refused before the limit.
  - **`/quadrant` had no access check of its own**, and server actions checked the role
    but not app access, so a person whose access was withdrawn could still save. Every
    page and action under `(app)` now calls `requireApp`, `requireAppEditor`
    (`src/lib/app-guards.ts`) or `requireAdmin`; `tests/app-entry-guards.test.ts`
    checks every page and every exported action.
  - **A publish that waited for the draft's lock** could go through for an admin demoted
    meanwhile, or after the setting went off. It now locks the admin's row and the
    setting row; a real-Postgres test covers it.
  - **An SI with unpublished edits could be retired in the draft**, leaving a draft
    that couldn't be published. Refused now, naming the fields.
  - **A month that hasn't started** could be opened by any editor or lead (an update, a
    pillar value, a sent brief), and became everyone's home month. Only an admin starts
    a future month now.
  - **The charter form could delete rows**: a table it couldn't read, or one over 50
    rows, was saved as fewer rows. Refused now; table edits are audited in the same
    transaction.
  - **The assistant:** a change's reason can't name a Resource or state its own basis
    (checked in code); a draft turn is ended at 15 minutes.
  - **AI fill:** an answer that can't be read no longer stops every later run.
  - Documents corrected where the code said otherwise (README, ARCHITECTURE, SETUP,
    DEPLOYMENT, RUNBOOK, ADR 0008 and the status lines of ADR 0004 to 0007).
- **Left open, for a decision or for engineering** (the full list with reasons is in
  the review report kept with the project's plans):
  - Single milestones, dependencies and retirement on the SI page and through MCP
    still save **live** while the draft holds the SI (ADR 0008, Consequences).
  - **KPI status rules** on the scorecard: a lower-is-better measure whose target has
    no "<" is judged as higher-is-better; the scorecard and the headline use different
    rules; "this year" is fixed at 2026; a month's figure isn't limited to that month.
    Changes to KPI calculation need engineering review (AGENTS.md §1), so none was made.
  - Ask sends the admin-entered EBITDA build to every role.
  - Better Auth's own admin and consent endpoints, and localhost in the trusted
    origins (engineering-owned).
- **Checks at the last commit:** `npm run typecheck`, `npm run lint`, `npm run build`
  pass; `npm test` **1704 passed** (153 files), three runs in a row, with the
  real-Postgres tests on a disposable database (`PLAN_DRAFT_TEST_DATABASE_URL`).
  No real AI call was made (the model is mocked in every test).

## Pushed to `master` 2026-12-02: P7, the plan draft's documents and cleanup (2026-12-02, branch `feat/plan-draft-docs`)

- **Pushed without a PR** (see the top entry): not reviewed by engineering, no data step
  run. No schema, migration, dependency, auth, rate-limit, CI or Wrangler change. One
  permission check is stricter (below).
  Builds on B-3 (`stable/si-b3`, review round 2 approved). The model is mocked in
  every test.
- **Documents (proposed, from the code and designs):** ADR 0008; `ARCHITECTURE.md`
  with a glossary; `SETUP.md`; `DEPLOYMENT.md`; one plan-draft section in `RUNBOOK.md`.
  What the repository can't show is marked for engineering.
- **Documents still missing a fact:** owners and contacts, backups and recovery, what
  watches the Worker, and which checks GitHub enforces on `master` (this branch has no
  `.github`). Listed in `ARCHITECTURE.md`.
- **Carried-in B-3 round-2 lows:**
  - A long table cell is cut from its stored text and then quoted, and rows and cells
    are compared unquoted (`assistant-draft-tools.ts`, `assistant-diff.ts`).
  - A variation selector is allowed only after an emoji, or as part of a keycap
    (`1` + U+FE0F + U+20E3). After a bare digit, `#`, `*`, a skin tone or a flag letter
    it is refused.
  - The draft panel gives back the text and attachments when a send fails before the
    message is saved (409, 429, an error, a dropped connection; L7 and L8 below). The
    month panel is unchanged.
  - **Two sends by one person at the same instant can both be charged** to their hourly
    limit: both pass the 409 check, then one is refused in `startTurn`. The order is
    deliberate and unchanged.
  - **Stop or closing a panel may not reach the server on Cloudflare** without the
    `enable_request_signal` compatibility flag. Unverified; the Wrangler change is
    engineering's. Such a turn still runs and is billed.
- **Review round 1 fixes** (one code gap, four wrong statements in the documents, and
  lows):
  - **Code change for the build review (M2): publish and restore check the person's own
    row.** They trusted the session's role, which can be up to 60 seconds old, so a
    demoted admin could still publish live. Both, and their previews, now also read the
    row in their own transaction (the writes after the draft's lock), as the deck review
    does (`plan-publish-db.ts`). It only narrows who may. Real-Postgres tests: a session
    that says admin whose row is an editor, a user, without the app or gone is refused
    all four; so is an admin demoted while a restore waits for the lock.
  - **Documents corrected:** accounts and first Microsoft sign-ins (M1), outside
    services and the staging copy (M3), the rollback order (M4), which migration was
    checked as additive (M5), the data steps' limits (L1, L2), the AI budget (L3), file
    routes and the proxy (L4), and smaller ones (L5, L6).
  - **L7:** a failed send gives back its text and attachments together or not at all, so
    its attachments can't join a message typed meanwhile.
  - **L8:** the draft's stream says when the message is saved (`started`); a turn that
    fails after that doesn't put it back in the box. A connection lost after the message
    was saved but before the browser read that still gives it back, so check the
    conversation before sending it again.
- **Dead code:** the only unreachable deck Apply code was an unused type re-export in
  `deck-extraction.ts`, removed. **Kept, because `plan.draft` off reaches it:**
  `applyDeck`, `applyAction`, the live deck review page and its mapping, `planDeck`,
  `loadStoredPlan`, `onlyApproved`, `importerDecisions`, `buildDecisionsFrom`,
  `discardDeck`, and the live branches of `refreshDeckItems`, `setDeckMapping` and
  `decideDeckItems`. **Follow-up:** remove them once `plan.draft` has been on in
  production and nobody needs to go back.
- **Known flake:** `plan-publish-db.pg.test.ts` setup can hit a serializable write
  conflict when the pg files run in parallel; a rerun passes.

### The plan draft chain, in short

Design approved 2026-12-02 (ADR 0008). Entries below have each step's detail.

| Step | What | Where it is |
| --- | --- | --- |
| P1 (#42), P2 (#43), A-1 (#44), B-1 (#45) | Core, database layer and migration, AI fill rules, assistant core | Merged to `master`; migration in production |
| P3 | Version 1 backfill, Versions tab | Local, `stable/si-p3` |
| P4 | Publish and restore | Local, `stable/si-p4` |
| P5 | Deck proposals into the draft, v3 data step | Local, `stable/si-p5` |
| A-2 | Fill gaps with AI | Local, `stable/si-a2` |
| P6 | Everyone edits through the draft | Local, `stable/si-p6` |
| B-2 | The assistant stages changes | Local, `stable/si-b2` |
| B-3 | The draft's own assistant | Local, `stable/si-b3` |
| P7 | Documents and cleanup | Local, this branch |

- **Needs engineering review (AGENTS.md §1):** P6, B-2 and B-3, the publish and
  restore path (P4, and its own-row admin check added in P7), whether a first Microsoft
  sign-in should read the draft, the AI paths (A-2, B-2, B-3), the two data steps and the
  migration's hand-kept check constraint.
- **Production:** no step of the chain has set `plan.draft` or run a data step there
  (from the build record; production itself wasn't read for P7).
- **Open, not fixed:** nothing sets an SI's `ownerUserId`, so no lead has draft rights
  yet; A-2's two lows (an always-unreadable first batch stops every run; an old live
  approval of a blank is dropped when the blank yields to a fill); step back has no
  check for an SI retired in the draft; the Changes list's one-line summary and the
  form's conflict message join table cells without column names; the month thread's
  first opens at once can fail, and the month assistant has no one-turn rule.

## Pushed to `master` 2026-12-02: B-3, the assistant for everyone who edits the draft (2026-12-02, branch `feat/assistant-for-everyone`)

- **Needs engineering review under AGENTS.md §1** (who may use the assistant's
  draft tools, a new streaming route, permission checks). Built locally for Angel
  to test first; no push, PR or production step, no schema change (the thread per
  draft is M1's), no new dependency. Builds on B-2 (`stable/si-b2`). The model is
  mocked in every test: no real API call was made. Review round 1 held on access,
  thread isolation and the write path, and found one read exposure (M1) and seven
  lows; all are fixed (below). Round 2 approved it at `eb775af`; its lows are
  fixed or documented in P7.
- **With `plan.draft` or the AI features off, nothing new shows** and the route,
  actions and tools refuse. **The month's assistant in Edit Mode stays admins'**,
  with its suggestion tools and its own thread.
- **An AI button** on `/plan/draft/changes` and on an SI's page (for who may edit
  that charter in the draft) opens one private conversation per person per draft,
  the same on both (`src/lib/assistant-draft-chat.ts`, `POST /api/assistant/draft`,
  `src/components/review/draft-assistant.tsx`). Each surface, month or draft,
  works on its own threads only.
- **Who:** admins, editors, and an SI's lead by its linked account (`ownerUserId`,
  never a name), from the person's own row when the panel opens, at each turn, at
  each tool call and again at Add to draft. Not plain users, nor anyone without
  the app. What each may stage and add is P6's per-change rule: a lead, their own
  SIs' charter fields and tables; an editor, also every SI and pillar wording; an
  admin, every draft field. Nobody adds, retires or brings back an SI with it.
- **Reads:** the draft and live plan for all of them. `read_resource` and
  `read_review` for editors and admins, as the app lets them; a lead has app data
  only, gets no Resource list, can attach nothing, and learns nothing from a
  guessed Resource id. There is no deck tool.
- **Cost grows with access:** more people can now start model calls. Each call is
  still charged to that person's hourly AI limit, and the monthly budget still caps
  the total. Telemetry: feature `draft-assistant`.
- **Text given to the model** can't open or close the tags data comes in: documents,
  `read_review` (now a `<document>`), and the month prompt's review, checklist,
  Resource titles and suggestions.
- **Carried fixes (B-2 round 2).** N1: the card wraps anywhere; runs of 10 or more
  wide blanks and more than three blank lines in a row are refused. N2: a cut diff
  shows the first difference and says what was cut. N3: hidden characters in labels,
  names and the basis are spelled out; a Resource as basis is quoted (its id and title
  were still in the change's note, see M1 below). N4: a cell that could pass for another column is quoted. N5:
  text that reads "(blank)" is quoted. N6: tests for named columns in `list_changes`
  and the Changes list, and for an Add mixing two plans.
- **Found and fixed:** messages saved in one millisecond could swap order in the
  history the model gets (both assistants); ties are now broken by id.
- **Defaults taken:** the button is on the Changes tab, not Versions or publish; a
  lead's basis is "user asked" only; no file upload in this panel; the two panels
  decide their own threads' rows, through separate actions; someone who loses a
  right keeps their past conversation text, without its attachments (so on the panel
  and to the model only since round 1); the limits in N1.
- **Review round 1 fixes.**
  - M1: a change's note said which Resource it relied on, by title and id, and
    everyone with the app reads that note (Changes list, its text search, MCP
    `get_plan_draft`). It now says "a Resource"; the staged row keeps the whole basis,
    by `changeId`. On the Changes list, editors and admins (who may read documents, by
    their own row) see the title, without the id, and their search finds it; nobody
    does in `get_plan_draft`. The card of someone who lost that right says "a Resource"
    too. The reason is still the model's own text in that public note: the card says
    who reads it, and both prompts say never to quote or name a document in it
    (a rule for the model, not a check).
  - L1: first opens at once share one thread; a load that fails says so. L2:
    attachments of someone who lost the right are dropped on the panel and for the
    model. L3: a long table cell is cut around its first difference, against the row
    it most likely was. L4: both prompts say the Resource list is data. L5: closing a
    panel stops its turn (both panels); in a draft thread a second turn is refused,
    uncharged (409), while one runs. L6: an emoji's variation selector only right
    after it, once; the null notehead, the hieroglyph and Khitan blanks and the object
    replacement character are refused. L7: a round runs at most 12 tool calls and stops
    running more once its results pass 400,000 characters (both assistants).
  - Defaults taken: those two limits; a running turn touches its thread every 10
    seconds and counts as gone after 30 without (a stopped server); a redone change
    keeps the neutral note and shows no title.
  - No data step: nothing has shipped. A local database with assistant changes added
    before this fix still holds titles and ids in those changes' notes.
  - Pre-existing, left: the month thread's first opens at once can fail the same way
    (`review-chat.ts`), and the month's assistant has no one-turn-at-a-time check.

## Pushed to `master` 2026-12-02: B-2, the assistant stages draft changes (2026-12-02, branch `feat/assistant-into-draft`)

- **Needs engineering review under AGENTS.md §1** (a new write path into the
  plan draft, and its permission checks). Built locally for Angel to test first;
  no push, PR or production step, no schema change (the tables are M1's), no new
  dependency. Builds on P6 (`stable/si-p6`). The model is mocked in every test:
  no real API call was made. Review round 1 found no write without the click; its
  findings are fixed (below). Round 2 approved it at `db35964`.
- **With `plan.draft` or the AI features off, the assistant is as it was:** same
  tools, prompt, telemetry and panel. Pinned by tests.
- **With both on, for admins** (unchanged: the assistant is admin-only; B-3
  opens it), the review assistant gets `read_draft`, `read_initiative` (live and
  draft), `list_changes` and `propose_draft_changes`
  (`src/lib/assistant-draft-tools.ts`). Results are data inside `<document>` tags;
  every list is bounded.
- **Nothing reaches the draft without a click.** `propose_draft_changes` fills the
  **Staged changes** card (`ReviewChatStagedChange`: target, before, after,
  reason, basis); **Add to draft** (all or one row) writes one batch through
  `addChangesIn`, source ASSISTANT, as the signed-in person, with
  `assistantMessageId` and an audit row `{via: "assistant", thread, batch}`. No
  tool adds, publishes, restores, undoes, or adds, retires or brings back an SI.
- **Checks** (`src/lib/assistant-draft.ts`): the person's rights from their own
  row (`plan-draft-access.ts`) and the same per-change check, at staging and again
  at Add to draft. Targets and values only (any other property refuses the item);
  plain text and the charter rules; a basis that is "user asked" or an existing
  Resource version; at most 50 staged a turn and 100 open; not on an SI the draft
  holds retired. A row is bound to its plan. A field that moved on refuses the add
  (409), is marked stale and audited, and the card shows the newer value and who
  set it.
- **Carried fixes.** B-1: the forged-trace strip takes only the bracket and catches
  look-alikes; `valueDiff` is a multiset; `read_resource` never starts inside a
  surrogate pair; Stop in the last round's tools says stopped. P6: the edit page
  and the SI page show draft values and Edit by the person's own rights alone; an
  undo that would leave an unpublishable edit on a retired SI is refused; deck
  review and AI fill check the admin in the person's own row; an MCP save with
  values from the wrong side says what to read and send (no "form").
- **Defaults taken:** admins may stage every field the draft holds (scope B1), not
  only charters; the chat stays the month's thread (a thread per draft is B-3); an
  assistant change needs no tick at publish; one stale row refuses the whole add.
- **Review round 1 fixes.** The card, a refused add and the tool's diff show a
  table row with every column named, in one order (blank `—`, a line break `⏎`,
  look-alike text quoted); values are compared whole and only then cut, saying so;
  the Changes list's "Show in full" reads the same. The forged-trace strip repeats
  until stable, sees line breaks and is linear. Add and Reject touch only rows
  still open, so one row can't be both. Turns staging at once into one
  conversation queue: one waiting row per field, at most 100. `read_draft` reads
  the draft's fields only. A stale add no longer moves the draft's revision. A
  label never loses its field; invisible and text-direction characters in an
  assistant value or reason are refused. `read_resource` can't be closed by the
  document's own text. Rows replaced are audited by id.
- **Pre-existing, left:** step back has no retired-SI check (undo and redo do);
  (`read_review`'s escaping is fixed in B-3); the charter
  form's "It is now: …" and the Changes list's one-line summary still join a
  row's cells without column names.

## Pushed to `master` 2026-12-02: P6, the plan draft for everyone (2026-12-02, branch `feat/plan-draft-everyone`)

- **Needs engineering review under AGENTS.md §1** (it changes MCP write
  behaviour, edit paths and the draft's permission checks). Built locally for
  Angel to test first; no push, PR or production step, no schema change, no new
  dependency. Builds on A-2 (`stable/si-a2`).
- **With `plan.draft` off nothing changes:** every form and MCP
  `update_initiative` writes live as before, and the new pages, navigation item,
  notices and MCP tool are hidden. Pinned by tests.
- **With it on,** the charter form, the pillar form (name, owner, objective) and
  MCP `update_initiative` write changes into the active plan's draft through
  `addChangesIn` (its lock, stale check, charter rules and audit) and nothing
  live (`src/lib/plan-draft-edits.ts`, `plan-draft-form.ts`). A form carries the
  values it showed: only what the person changed is written, and a field someone
  else changed since is refused, in the form, with the person's edits kept. The
  edit page says when the live tables differ from the draft's. The pillar form
  says which part is live (the month's measure) and which went to the draft. A form filled with draft values is never saved
  live, or the reverse, when the setting flips while it is open.
- **Who may write** (`src/lib/plan-draft-access.ts`, checked in the write
  transaction, from the person's own row, not the session): admins anything;
  editors an SI's charter and a pillar's name, objective and owner; an SI's own
  lead that SI's charter, when the live SI's linked account (`ownerUserId`) is
  theirs; nobody else, and no one without app access. A name gives no right in
  the draft, because people can change their own. Undo: your own change (editors)
  or any you could make, at most 500 at once; redo: what you could make, a
  restore's or a deck's only by admins (an admin's redo of a deck's change audits
  what the deck item said before), and never an edit to an SI the draft holds
  retired; step back: only if every change after the point is yours to undo.
  MCP stays editors and admins. Publish, restore and the deck review stay admin.
- **Plan draft › Changes** (`/plan/draft/changes`): the list with filters,
  Undo, Step back to here (confirmed, exactly what was listed) and Redo, and a
  banner when someone else changed the draft (checked every 30 s while in view).
- **MCP `update_initiative` with `expected`** (draft values) is refused when the
  save would go live.
- **Review round 1** (3 mediums, 8 lows) is fixed; round 2 is next.
- **Defaults taken:** editors can't change a pillar's KPI name or target in the
  draft (narrower than design §9): no form gives editors those today.
- **To know:** nothing in the app or the scripts sets an SI's `ownerUserId`, so
  no lead has draft rights until engineering links their account to the SI.
- **Pre-existing:** live measure edits by an SI's lead match by name; engineering
  should disable `/update-user` or move to ownerUserId. (The same name match
  covers the lead's other live rights: the month's update and marking items done.)
- **MCP `get_plan_draft`:** read access, hidden while the setting is off; pages
  of at most 50 changes, long values cut.
- **Still live, by design or left:** SI status, updates, progress, measures,
  ELT asks, the month's pillar value; adding and removing single milestones,
  dependencies and action items on the SI page and over MCP; creating, retiring
  and deleting SIs; plan mission, goal and values; and any SI the draft doesn't hold
  (made in the app, or of another plan). The publish preview flags live
  changes to what the draft holds.

## Pushed to `master` 2026-12-02: Fill gaps with AI on the deck review, A-2 (2026-12-02, branch `feat/deck-ai-draft`)

- **Built locally for Angel to test first;** no push, PR or production step, no
  schema change, no new dependency. Builds on P5 (`stable/si-p5`) and A-1
  (`deck-ai-fill.ts`; only its batching changed). The model is mocked in every
  test: no real API call was made. Review round 1 (1 medium, 3 lows) is fixed;
  so is round 2's medium (a rejection after a hand edit didn't stick) and two of
  its lows (the data step reads the AI switch; a refused store says what earlier
  calls saved).
- **Fill gaps with AI** (admins, `plan.draft` on, AI features on; never on
  upload): Claude is asked only about charter fields the parser left blank,
  up to ten slides and 30 blank fields a call, from the stored .pptx read again
  (its hash must match). What passes A-1's checks (a word-for-word quote from the same slide)
  is stored as a deck item with origin AI and its quote, slide, model and time
  (`src/lib/deck-ai-fill-db.ts`). One count of the shared AI limit (40 an hour)
  before each call; budget and telemetry through `complete()` (`deck-ai-fill`);
  each call's fills are stored before the next call, with one audit row per call
  (counts only), written even when they can't be stored. A run that stops early (an answer that can't be
  read stops it too) keeps what it found; another run asks only about the gaps
  still open.
- **Own keys (`ai:…`):** AI items never mix with the parser's, whose output is
  unchanged. But the slide's blank ("clear this") isn't proposed beside a fill
  for the same field: not while the draft holds the fill's value, published or
  not, nor while the fill is open. Reject the fill and the blank is a proposal
  again; with AI off, Compare with the draft again lists it as before. AI items
  survive every refresh, follow their slide when it is mapped again, and keep a rejection while value and quote are the same,
  also when the value was accepted, then edited away by hand and then rejected
  (any deck item: a rejection made after its standing change stands). The page's
  token covers the target, slide and quote too; a target that moved (a pillar
  renamed in the draft) answers "compare again", as it does for a new SI.
- **Accept** is one at a time, refused otherwise on the server; the change is
  marked `aiInferred` and its note quotes the slide. It follows the manual
  rules and needs AI features on. A redo keeps the mark.
- **Publish** lists the AI-inferred changes and refuses without the tick "n
  AI-inferred values, I checked them", checked in `publishDraft`; the version's
  audit row names them.
- **Never live:** the review against live (`plan.draft` off) neither shows,
  decides, counts, refreshes away nor applies AI items. With AI off the deck
  review is as before; AI values already in the draft stay listed, to undo.
- **Carried P5 fixes:** undoing a published change answers 409 "That change is
  published; restore an earlier version instead." (was 404); a deck that isn't
  against the draft counts as waiting only while in review, and only its DIFF,
  NEW and RETIRE rows.
- **Known limits:** "Sits under (AOP objective)" isn't asked about (the app
  stores no such field). A skipped slide's suggested name, and a new charter's
  values until its SI is in the draft, are listed but can't be accepted. A deck
  uploaded as a SharePoint link has no file to read. Text in images isn't read.

## Pushed to `master` 2026-12-02: deck review writes into the plan draft, PR P5 (2026-12-02, branch `feat/deck-proposals`)

- **Built locally for Angel to test first;** no push, PR or production step, no
  schema change. Builds on P4 (`feat/plan-publish`).
- **With `plan.draft` on and an FY27 draft,** a charter deck is compared with
  the **draft** (base version plus open changes), not with live
  (`src/lib/deck-draft.ts` pure, `deck-draft-db.ts`). With the setting off the
  deck review works as before. While it is on, `applyDeck` refuses, so a deck
  can't write live.
- **Retirements** come only from an explicit charter note: the parser suggests,
  the item quotes the note, and an admin confirms with a reason (required) and
  a date (the deck's, or the admin's). Active SIs no slide maps to are **Not in
  deck**: Keep, Retire… or Map to slide…; nothing retires by omission.
- **Accept** adds draft changes (source DECK, with the deck, item and slide) in
  one batch, through the draft's own write check (`mayWriteDraft`, not
  widened). "Accept all" is per SI and leaves retirements out (the server takes
  one retirement per call). **Reject** only marks the item. An undone change shows "Undone in the draft"
  and can be accepted again; a redo moves the item to the new change.
- **A decision counts only for what that person's page showed** (review round 1).
  Accept, reject, keep, retire and map post a token of the shown item, and undo
  its change; if it differs now, the call is refused: "This item changed since
  you opened the page; refresh and review it again." If the draft moved and the
  rows are out of date, it asks for Compare first.
- **An SI retired in the draft:** a deck value for it is accepted only with its
  "Active again", or after it. A new SI whose source key another SI has is
  refused, on a redo too. The deck list counts an undone item as waiting.
- **Provenance:** each item keeps its proposal, its evidence and the change it
  became; the deck is linked to the draft (`draftId`, IN_DRAFT) at the first
  accept, or by the data step.
- **Data step prepared, not run:** `prisma/deck-v3-into-draft.ts` moves the open
  v3 review into the draft (slide 40 remapped from "new" to FY27-SI-010). On a
  scratch copy: 12 proposed retirements become 6 from notes plus 5 "Not in
  deck"; apply, re-apply (nothing to do) and revert (rows identical) all
  checked. Every proposal was then accepted and published on a second copy.
- **Carried P4 fixes:** the exported objective is trimmed like live's (a blank
  one is none); restore resets base SIs the restored version lacks; a
  misplaced comment.
- **Known limit:** items approved before the draft stay approved but are not
  turned into changes; accept them by hand.

## Pushed to `master` 2026-12-02: publish and restore the plan draft, PR P4 (2026-12-02, branch `feat/plan-publish`)

- **Built locally for Angel to test first;** no push, PR or production step.
  Builds on `stable/si-p3`.
- **Publish** (`src/lib/plan-publish.ts` pure, `plan-publish-db.ts`; admins,
  `plan.draft` on): the draft state becomes a charter export
  (`draftToExport`, checked against the export's own rules) and goes live
  through the charter importer with the base version as its prior. A live
  value changed outside the draft since then is a **drift** flag the admin
  decides (keep live / take draft); the draft's own lead changes,
  retirements and bring-backs are accepted, as permission-checked. Also
  decided by the admin, never automatically: an SI retired in the draft but
  brought back live, an SI or measure deleted live, a retirement (day or
  reason) or an objective the draft clears changed live too. Edits the
  draft made to an SI it holds retired are refused (the importer writes a
  retired SI's retirement only); a same-day reason the draft corrects and
  an objective it clears (the importer reads a blank objective as "keep")
  are written and audited. One serializable transaction
  (the importer's rule: a live edit committed meanwhile fails it, and the
  retry finds the preview stale) that takes the draft lock first: recheck
  the preview hash (open changes + live's draft fields, not SI status),
  refuse if the plan is no longer active, apply,
  snapshot live as version n+1 (kind PUBLISH, or RESTORE after a restore),
  mark the changes published, move the draft on. Audited per write and per
  version (each row's audit names the version). Real-Postgres tests: end
  to end, drift, stale preview, a publish racing a draft writer and a live
  editor, restore, SIs brought back or deleted live, retirement reasons.
- **Restore:** version k's values come back into the draft as one RESTORE
  batch (SIs added since are retired, never deleted); the next publish
  makes them live. An SI version k holds retired comes back retired with
  its other values as last published, so the draft stays publishable.
- **Importer, three narrow additions:** a publish's own ImportRun is never
  taken as "what the file last said" (a later CLI or deck import still
  compares against the last file import); a per-area measure override so a
  measure's own name and target win over the area's (design §10, decided
  2026-12-02; the CLI and deck paths pass none and keep today's
  derivation); row comparison that ignores key order (stored JSON
  reorders keys, which flagged unchanged tables as edited).
- **UI:** `/plan/draft/publish` (what goes live, drift choices, note,
  confirm) and `/plan/draft/versions/<n>/restore`; Publish and Restore
  links on the Versions tab for admins.
- On a copy of the local data: an unchanged draft previews with no errors,
  no drift and nothing to write; publish, restore and publish again gave a
  RESTORE version whose snapshot hashes exactly like version 1.

## Pushed to `master` 2026-12-02: plan draft version 1 and Versions tab, PR P3 (2026-12-02, branch `feat/plan-baseline`)

- **Built locally for Angel to test first;** no push, PR or production step.
- **`src/lib/plan-baseline.ts` + `prisma/backfill-plan-draft.ts`:** the data
  step that creates version 1 (BASELINE: a snapshot of the live FY27 managed
  fields, no live row changed) and the empty FY27 draft built on it. Dry run
  by default; `--apply` needs the dry run's hash, so a live change since then
  refuses; audited; undo record before the commit; `--revert` only while the
  draft is untouched. Dry run on a copy of the local data: 31 SIs, 10
  pillars, 8 measures. **Not run on production** (engineering, after a backup).
- **Versions tab** at `/plan/draft/versions` (read-only, everyone with app
  access, hidden while `plan.draft` is off): published versions with a
  read-only view of each, and the earlier charter imports as history that
  can't be restored. Compare and Restore come with P4.
- `charter-import-db.ts` shares its SI select and row mapping
  (`SI_SELECT`, `currentSi`) so the snapshot reads SIs exactly as the
  importer does.

## Merged: assistant core and live-review fixes, PR B-1 (#45, `45b0ec6`, 2026-12-02)

- **Refactor:** the review assistant's turn loop, history replay and tool
  trace move to `src/lib/assistant-core.ts`; `review-chat.ts` keeps the month
  context (prompt, tools, suggestions). The plan-draft context follows in B-2.
- **Fixes from the live Edit Mode review (scope B1a):**
  - each reply saves a compact **tool trace**
    (`ReviewChatMessage.toolTrace`), replayed with it, so later turns stop
    retracting answers whose tool results aren't shown;
  - only the **final answer** of a turn is saved; preambles show as steps;
  - the prompt names the **signed-in user and role**;
  - suggest tools return **before → after** for each suggestion;
  - documents read up to **120,000** characters at a time, with an `offset`
    to read on and a note wherever a result is cut;
  - the shared AI rate limit (40 calls an hour) counts **each model call**,
    including each round of a turn and the source-values reading (which
    skipped it before);
  - the **conversation prefix is cached** each round, not only the system
    prompt;
  - a trace holds **metadata only** (tool, ids, counts), never document or
    user text, since it is replayed as the assistant's own words.
- **No migration** (`toolTrace` shipped in M1, #43). Admin-only and behind
  the AI switch, as before.

## Merged: deck AI fill, pure part, PR A-1 (#44, `9ae90f8`, 2026-12-02)

- **Scope approved by Angel (2026-12-02):** for a charter field the deck
  leaves blank, Claude may propose a value only with a **word-for-word quote
  from the same slide**; proposals enter the draft only when accepted and reach
  live only through an admin publish. No AI fill for risk, dependency or
  milestone tables, status, retirements or new SIs.
- **A-1 adds only pure code:** `src/lib/deck-ai-fill.ts` finds the gaps (never
  a value the parser dropped as markup), builds the prompt with slide text as
  escaped data, parses the JSON answer strictly, and checks every proposal:
  requested gap on its own slide, plain text within the field's limit, quote on
  that slide word for word, every number and (for people) every word of the
  value in the quote. Nothing calls it yet; no AI call, migration or data step.
- **Next:** A-2 (after P4 and P5) runs it behind the AI switch and rate limit
  and shows the proposals with their quotes.

## Merged: plan draft database layer, PR P2 (#43, `272c701`, 2026-12-02)

- **One additive migration,** `20261211120000_plan_draft`: new tables
  `PlanDraft`, `PlanChange`, `PlanRelease`, `ReviewChatStagedChange`; new
  nullable or defaulted columns on `DeckExtraction`, `DeckExtractionItem`,
  `ReviewChatMessage` and `ReviewChatThread` (whose `periodId` becomes
  nullable, so a chat can belong to the draft; a check requires exactly one of
  month or draft). New references have foreign keys. Nothing is dropped or
  renamed.
  **No data step** in P2; the baseline version and the FY27 draft come in P3.
- **`src/lib/plan-draft-db.ts`:** load a draft, add changes, undo, step back
  and redo, each in one transaction that takes the draft's row lock first, so
  writers queue and none is failed for having waited (checked with 8 writers
  at once on real Postgres: `plan-draft-db.pg.test.ts`, which runs only when
  `PLAN_DRAFT_TEST_DATABASE_URL` names a disposable database). Stale edits get
  409 with the current value and who set it; each write is audited in the same
  transaction. **Dark:** nothing calls it, writes need the `plan.draft`
  setting "on", and only admins may write until P6.
- **From P1's review:** a restore keeps the draft's retirement reason when
  both retire on the same day, and reports version values the draft would
  refuse instead of restoring them. Measure vs area KPI decided for P4: the
  measure's own name and target win for the measure.
- **Released 2026-12-02:** Neon backup branch `pre-si-43-2026-12-01` and a
  dump under `~/Backup/si-prod-db-before-43-2026-12-01/`; `migrate status`
  showed only this migration; `migrate deploy` applied it to production
  before the squash merge.

## Merged: plan draft core, PR P1 (#42, `ae8761d`, 2026-12-02)

- **Design approved by Angel (2026-12-02):** the deck review becomes one
  shared **plan draft** per plan, an ordered list of changes that an admin
  publishes as numbered versions; restores go back through the draft. Built
  in 7 PRs (P1–P7); the design doc is outside this repo.
- **P1 adds only pure code:** `src/lib/plan-draft.ts` (replay, undo / step
  back / redo rules, stale-edit check, restore diff, version 2 snapshots) and
  `ImportSnapshot` v2 in `charter-import-plan.ts`. Nothing calls it yet.
  **No migration, no data step, no change to what users see.**
- **With it, three review fixes from PR #41:** the banded-status explanation
  names the FY27 budget and stretch; HTML→Markdown keeps a tag with no closing
  ">" as escaped text instead of dropping the rest. The attachments route
  already required app access on master, so it is unchanged.

## Released: SI review work live in production (2026-12-01, PR #39, `master` `f89fc40`)

- **Production runs `master` `f89fc40`**, released from PR #39. Angel checked
  it signed in and tested MCP live; both were fine.
- **Backup:** Neon branch `pre-si-release-2026-12-01`.
- **Data steps** (in order; each a dry run first):
  1. `configure-october-2026-goal-lines.ts` — **already applied** before this
     release, so nothing was written.
  2. `configure-fy27-grow-count.ts` — **applied.**
  3. `configure-fy27-targets-2026-10.ts` — **applied.**
  4. `configure-guest-review-measure-2026-12.ts` — **applied.**
  5. `configure-deck-review-pillars-2026-12.ts` — **applied.**
- **Follow-ups** (fix PR #41 after the release):
  - Source downloads are limited to editors and admins; viewers see uploaded
    sources listed without a link.
  - A plain-number measure with an FY27 budget and stretch (Guest) is rated
    on absolute bands from them: ahead at or beyond the stretch, on track at or
    beyond the budget, at risk within one budget-to-stretch gap below it, off
    track further below. The review has three status words, so at risk and
    off track both read Behind. Guest: YTD 4.65 on track, October 4.64 at risk.
  - HTML→Markdown: each strip pass is linear and the passes are capped at 8,
    so the whole strip is linear in the input. Deeper nesting is neutralised
    rather than unwrapped: every "<" that could still open markup becomes a
    space. Only raw-text elements (script, style, textarea, title, iframe,
    noscript) with no closing tag run to the end of the input. Link URLs are
    escaped.
  - The configure scripts write their snapshot before the commit and move it
    aside if the commit fails. They refuse a missing or existing snapshot file
    and use a 60 s serializable transaction. Plans and outputs are unchanged.

## Release candidate `release/si-2026-12-01` (2026-12-01, PR #39 — released, see above)

Cut from `origin/master` (`7e508ea`, Next.js 16.4.6 already on master). It
carries the SI work reviewed locally since 2026-11-30, as plain commits with no
local-only setup (dev ports, local agent rules). **PR #39, nothing
deployed.** Production needs `prisma migrate deploy` for the new migrations
before this code runs, after a backup and with approval.

- **Plans:** charter-export importer with previewed dry runs and SI retirement
  (ADR 0004); charter decks uploaded, reviewed and applied by admins.
- **Review brief** (ADR 0005): Markdown brief with a linter (CLI, MCP, UI),
  cited sources, preview/apply for admins; figures written as observations
  with revisions and provenance.
- **Resources** (ADR 0006/0007): ranked sources across months (SI App and
  people's manual input included), per-field decisions by admins, "Accept all
  from priority" and "Accept all single-source values", the review assistant
  chat in Edit Mode (suggests only); MCP `send_review_brief` /
  `send_review_source` (sending defaults to admins).
- **Ask** answers by role; published reviews saved as Markdown snapshots; the
  Board Narrative is retired (`/reporting` redirects).
- **Account menu** with Light/Dark/System saved per account (new `User.theme`,
  cookie fallback when signed out); admin AI on/off switch (AI hidden with no key);
  admin default month for the review and Inbox.
- **FY27:GROW** is measured as a count: `prisma/configure-fy27-grow-count.ts`
  (dry run by default) changes only its unit and display format.
- **FY27 targets** follow the 12 Nov board pre-read, as the October 2026
  Results page and the v3 charter deck state them:
  `prisma/configure-fy27-targets-2026-10.ts` (dry run by default, drift guard,
  audit, `--revert`) sets the areas' FY27 lines (M&A $33M, 1/3 tuck-ins, $47M
  stretch; adds 22% / 30%; churn 12% / 11%; TRevPAR +1% / +3%; margin +25 bps /
  +1 pt), the FY27 planning definitions and mappings (GROW as ~5,000 / ~6,800
  units), the October measures' FY27 lines and the plan's EBITDA line.
  Applied locally 2026-12-01 (19 changes).
- **Guest Experience** is measured by the average guest review score, as the
  October 2026 Results page measures it (decided 2026-12-01), replacing the
  satisfaction score 75% / 80%: `prisma/configure-guest-review-measure-2026-12.ts`
  rewrites the area's and FY27 planning definition's measure lines (4.65 in
  FY27, 4.70 stretch) and makes `user_review:guest_review_score` Guest's
  primary measure (2026 goal 4.65, one active mapping). The October figures
  (4.64 month, 4.65 YTD) are existing approved observations. The review shows
  the goal; since PR #41, a plain-number measure with an FY27 budget and
  stretch is rated on absolute bands from them, so Guest (YTD 4.65, budget
  4.65, stretch 4.70) reads on track; enablers cannot carry a hand-set status ("floor breached").
- **Pillar objectives and owners** from the v3 deck's pending deck-review items:
  `prisma/configure-deck-review-pillars-2026-12.ts` sets nine objectives
  (TRevPAR's included) and five owner lists. Initiative-level deck items and
  the enablers' FY27 target lines stay in the deck review for an admin.
  Both scripts share `prisma/reviewed-corrections-runner.ts` (dry run by
  default, drift guard, serializable transaction, audit rows, `--revert` from
  the snapshot). Applied locally 2026-12-01 (7 + 14 changes); revert and
  re-apply verified.
- **Deck matcher** keeps an admin's earlier mapping for the same charter on
  re-upload.
- **Production data steps after the migrations** (each a dry run first, then
  `--apply --snapshot`, with a Neon backup; stop on any drift):
  `configure-october-2026-goal-lines.ts`, `configure-fy27-grow-count.ts`,
  `configure-fy27-targets-2026-10.ts`, `configure-guest-review-measure-2026-12.ts`,
  then `configure-deck-review-pillars-2026-12.ts`.
- **Checks on this branch:** see the commit body; lint, typecheck, build and
  the full test suite were run before cutting.

_Last updated 2026-11-20. **The October parity corrections and the executive
summary reproduction are merged and deployed.** PR #30 squashed to `a3ee1c5`; Cloudflare Workers Builds
reported success for that commit and deployed version `58331ab7` at 100% traffic.
The seven October So-What tones are stored; the two October goal-line corrections
are applied in production (see the Release state row)._

## Release state (history: through PR #34, 2026-11-20; later releases are in the entries above)

| Item | State |
| --- | --- |
| PR #25 | Merged (`master` `b19f36f`); deployed 2026-11-19T05:40Z (version `4dbdd50f`) |
| PR #26 | Merged (`master` `7c034c5`, 2026-11-19T13:28Z); deployed 2026-11-19T13:32Z, version `b4ad6a9d` at 100% traffic |
| PR #28 (status hotfix) | Merged (`master` `2deeed2`, 2026-11-19T16:09Z); Workers Builds deployed version `1fd934a6` at 100% traffic 2026-11-19T16:13Z |
| PR #30 (October parity corrections) | Merged (`master` `a3ee1c5`, squash, 2026-11-19T17:36Z); Workers Builds check for `a3ee1c5` = success; deployed version `58331ab7` at 100% traffic 2026-11-19T17:42Z |
| PR #32 (approved status + reviewed FY27 wording) | Merged (`master` `f7fbcb2`, squash, 2026-11-19); GitHub `Analyze` and CodeQL pass, Workers Builds check for `f7fbcb2` = success and the production build for that commit completed. Post-deploy smoke test: `/login` 200, `/`, `/review/2026-10`, `/review/2026-09` 307 to `/login`, `/api/mcp` GET 405 / POST 401 |
| PR #34 (executive summary parity) | Merged (`master` `4dbbc66`, squash, 2026-11-20); GitHub `Analyze` and CodeQL pass, Workers Builds check for `4dbbc66` = success. Post-deploy smoke test: `/login` 200, `/`, `/review/2026-09`, `/review/2026-11` 307 to `/login`, `/api/mcp` GET 405 / POST 401 |
| Production migrations | **20 applied.** `20261118220000_kpi_mapping_direction_optional` and `20261119044941_review_so_what_tone` applied 2026-11-19 with `prisma migrate deploy` on the direct (non-pooler) endpoint; 0 failed, 0 rolled back, schema up to date |
| Migration data safety | Verified on the live branch: mapping, So-What and observation fingerprints identical before/after; 5 mappings kept `true/true/false/true/true`; 0 rows carry a tone; 7 So-What rows intact |
| Production business data | **Unchanged.** No observation, target, pillar status or So-What was written; no import was run |
| Post-deploy verification | Every authenticated route redirects to `/login` (307) with no 5xx; `/login` 200; `/api/mcp` 405 on GET; the review page's exact `reviewPeriod` + `soWhats(tone)` query and the five-pillar primary query both succeed against the migrated schema. Authenticated browser rendering was not performed (no production sign-in on this machine) |
| Pillar colours (hotfix) | **Restored.** The reviewed 2026 primary measures are applied and the five October status statements are stored; the house renders green / green / red / amber / amber with the combined wording. See `docs/october-2026-status-regression-hotfix.md` |
| So-What tones | **Stored.** All 7 October rows carry a semantic tone — POSITIVE 1, WARNING 5, NEGATIVE 1 — applied by `prisma/configure-october-2026-so-what-tones.ts`. The script writes its snapshot `.october-so-what-tones-before.json` only after the serializable write transaction commits, so the snapshot timestamp (2026-11-19T17:20:41Z) evidences a successful production write; identity, scope, order and wording were not touched and each record has an audit row. This session had no production credentials, so the rows were not re-read afterwards |
| October goal lines | **Applied in production.** The Grow and M&A goal lines from `prisma/configure-october-2026-goal-lines.ts` were found already in place (verified read-only on 2026-11-20, see below), and the 2026-12-01 release recorded the script as already applied. An earlier version of this row said the script had never been applied in production; that was wrong |

## Latest: the executive summary reproduces the reviewed report (PR #34, `4dbbc66`, 2026-11-20)

The four executive cards carried the right figures but no business comparison,
and the block beneath them was a single AI-drafted summary. Both now match the
reviewed HTML (see `docs/october-2026-executive-summary.md`).

- **New table `ReviewExecComparison`** (migration `20261120120000`, applied to the
  production branch as migration 20): per month and card, the printed comparison
  lines as plain text, each with the reviewer's tone and the source document. No
  synthetic budget or prior-year observation was created — the report compares
  against values this application does not hold, and inventing them would have
  put fabricated measurements into the financial record.
- **Cards** render those lines with their own colours (`$1.8M under the $0.6M
  budget` red · `$1.3M under PY` red; `+3.6% vs budget` and `+9.0% vs PY` green;
  the LTM lines neutral; Shop NOI red on budget and green on prior year). The
  technical "Required to compare" sentence is gone from the executive page.
- **So what**: the report's four bullets sit directly under the cards with their
  exact text, order, bold leads and tones (NEGATIVE, POSITIVE, POSITIVE,
  NEGATIVE). Bullet 1 keeps the id of the record production held; three bullets
  were added. October now holds 10 so-whats (4 SUMMARY + 6 section).
- **Admin**: new `/admin/review-data-quality` (admin only) carries the missing
  observation identities, the comparison state and the reviewed source.
- **Verified end to end** by rendering the merged code locally against the
  production branch: all four cards, both comparison lines each, the four bullets
  and the admin table match the reference. Production data after the write:
  224 observations, 72 definitions, 9 mappings, 9 pillar statuses — unchanged;
  8 reviewed comparison lines; 10 so-whats; 12 audit rows.

## Latest: the approved status and the reviewed FY27 wording now win (PR #32, `f7fbcb2`, 2026-11-19)

Two contradictions survived PR #30 in the "how the value was reached" line
(the text the review shows beside a pillar's status badge):

- **The line's word came from the calculated colour, not the approved status.**
  A pillar approved as "Behind · October beat budget" could still read "Ahead"
  beside it. `measureOrigin()` now takes the reviewer's approved wording from
  `review-data.ts`, and that wording wins the label, the basis sentence and the
  verdict; the calculated difference stays as factual context.
- **The FY27 line used the measure mapping's planning figure.** M&A's mapping
  still says `$26M` while production's reviewed definition states
  `2026 goal $23M · FY27 ~$33M (1/3 tuck-ins) · $47M stretch`. A figure in the
  definition's own reviewed target text now wins, and only when it is in the
  measure's own quantity — so Grow's "FY27 22% gross adds (30% stretch)" is
  never printed as an FY27 count budget. With no reviewed wording the mapping
  figure is still used.

Verified read-only against the production branch this session (direct endpoint,
no writes): 72 definitions, 224 observations, 9 mappings (5 active), 7 So-Whats
with tones POSITIVE 1 / WARNING 5 / NEGATIVE 1, 9 pillar statuses (4 September
untouched, 5 October approved). The two October goal lines are **already
applied** in production — Grow reads `YTD budget 2,608 (+28%) · full-year budget
3,152 already passed · FY27 22% gross adds (30% stretch)`, M&A reads
`2026 goal $23M · FY27 ~$33M (1/3 tuck-ins) · $47M stretch` — and the goal-lines
script now reports "0 changes, 2 untouched". Its markers parse to goal $23M /
FY27 budget $33M / stretch $47M, which is what the page will now display in
place of the mapping's $26M.

`npx tsc --noEmit`, `npm run lint`, `npx vitest run` (70 files / 903 tests),
`npm run build` and `npx prisma validate` passed before merging. No observation,
mapping, pillar status, So-What or planning record was written.

## Latest: October parity presentation corrections (PR #30, `a3ee1c5`, 2026-11-19)

The five pillar headline cards, the scorecards, the gauges, the executive cards,
the missing-data labels and the So-What colours now reproduce the reviewed
October report.

**What was wrong.** The headline cards printed the stored observation string
(`3340`, `12.4`, `4.1`, `0.8`) instead of the reviewed figure, and captioned every
one of them with the month even though the primary value is year to date. The
detailed scorecards judged the **October monthly** figure against the **annual
2026 goal**, so TRevPAR read "Behind" (Oct −0.9% vs +3.3%) and Margin read
"Behind" (Oct +0.5 pt vs +0.7 pt) while Retention read "On track" (Oct 12.2% vs
<12%) — three contradictions with the approved pillar statuses. The M&A gauge
plotted the old `$26M total` planning figure as a second 2026 goal. The executive
cards said "no comparison loaded" without saying what was missing. And every
missing-data state was reported with the same words, so an observation that simply
had no goal was called "not loaded".

**What changed (code, no schema, no observation touched).**

- `formatMetricValue()` is now the only formatter on the cards — `3,340`,
  `12.4%`, `+4.1%`, `+0.8 pt`, `$34.8M` — including a currency keyword rule so a
  money measure declared without a format still prints as money.
- The headline carries its **real** `timeBasis` (`YTD`), the month appears beside
  it as context (Grow 3,340 YTD / October 330; Retention 12.4% / 12.2%; TRevPAR
  +4.1% / −0.9%; Margin +0.8 pt / +0.5 pt; M&A $34.8M / $0.3M), and the
  other-basis figure is shown as a second line (TRevPAR +0.6% ex-OTA, Margin
  −1.0 pt reported) from the paired definition's own observation.
- `judgeAgainstTarget()` refuses to judge a monthly figure against a period goal
  and `periodGoalRow()` prefers YTD then point-in-time, so the scorecard judges
  the year-to-date figure against the 2026 goal on the goal's own quantity;
  approved `ReviewPillarStatus` wording wins over any calculation. Each row
  carries a typed reason (approved / calculated / no-observation / no-target /
  goal-not-comparable / no-period-figure / no-definition).
- The M&A gauge plots exactly one 2026 goal ($23M), then FY27 budget (~$33M) and
  FY27 stretch ($47M), each labelled; Grow plots its two count budgets on a count
  axis and never against a percentage.
- Executive cards state the exact missing identities instead of "no comparison
  loaded"; where the comparison exists it is rendered with the tone from the
  declared direction, never from the sign.
- Scorecard labels distinguish no observation, no target, no comparable
  budget/prior year, another quantity, no pillar, and no reliable status; an
  observation without a target is shown normally with a neutral status.

**Verified locally.** `typecheck`, `lint`, `vitest` (70 files / 901 tests),
`next build` and `prisma validate` all pass. The components are asserted against
synthetic fixtures shaped like the reviewed plan: the five cards print `$34.8M` /
`3,340` / `12.4%` / `+4.1%` / `+0.8 pt`, each with `data-pillar-basis="YTD"`, the
month beside a YTD headline, and both secondary figures resolved from the paired
definition. This session could not reach the production database (no credentials),
so the production page itself was not rendered or re-read; code changes touch no
observation, target, mapping, status or revision.

**Post-deploy smoke test (unauthenticated).** `/login` 200; `/`, `/review/2026-10`
and `/review/2026-09` all 307 to `/login` with the correct `redirect`; `/api/mcp`
405 on GET; no 5xx. The signed-in page was **not** opened, and the production
database was **not** queried, in this session — authenticated visual parity is
still to be confirmed by someone with production sign-in.

**Still outstanding, by design** — see `docs/october-2026-parity-corrections.md`
§12: the executive cards' budget and prior-year observations do not exist for the
Base Business / lender measures (decision D4); `src/lib/fy27-plan.ts` and the M&A
`StrategicArea.kpiTarget` still carry the older `$26M` planning wording (D2);
production holds 7 So-What summaries against the report's 33 bullets (D7); the
Guest pillar has no active mapping (D8).

## Latest: hotfix released — the October status indicators are back (2026-11-19)

PR #28 merged as `2deeed2` and Cloudflare Workers Builds deployed version
`1fd934a6` to 100% traffic at 16:13Z. Production smoke test: `/` and every
authenticated route 307 to `/login` (no 5xx), `/login` 200, `POST /api/mcp` 401
with a bad token. The rendered result was verified by running the merged commit
against the production database: the house shows green / green / red / amber /
amber with `ahead/good`, `behind/crit`, `on_track/warn` badge tones, all four
combined wordings intact, the seven So-What blocks neutral / positive / positive
/ negative / warning / warning / neutral, and `/review/2026-09` still shows
September's four statuses. Light and dark both render; the signed-in live page
itself was not opened from this machine (no production credentials), which is the
one verification step left. Data after the deploy is unchanged: 224
observations, 7 So-Whats (0 tones), 9 pillar statuses (4 September + 5 October),
5 active mappings of 9.

## Latest: the October status indicators are restored (hotfix, 2026-11-19)

The missing red/green/yellow October pillar indicators were a **code regression
that exposed a configuration absence**, not a data loss: PR #26 replaced the
permissive calculation (first KPI, FY27 target as the yardstick) with one that
requires an active measure mapping, a stated 2026 goal in the measure's own
quantity, a declared direction and a declared basis — and production had none of
that for the reviewed October measures. Nothing was deleted; all 224
observations, the 7 So-Whats and September's 4 statuses were untouched
throughout.

Fixed in three parts: the reviewed 2026 primary-measure configuration
(`prisma/configure-october-2026-primary-measures.ts --apply`, 16 changes, drift-safe, `Serializable`, revertible), the five reviewed October status statements
(`prisma/configure-october-2026-statuses.ts --apply`, audited, 2026-10 only), and
two application defects — `measureValue` picks the observation in the basis the
mapping declares (the selector's MONTHLY-first order was showing 330 beside a
YTD status), and a stored approved status now shows its reviewer wording in full
and sets the badge colour from the pillar RAG. Full analysis, the cause-by-cause
table and the prepared So-What tone mapping are in
`docs/october-2026-status-regression-hotfix.md`.

## Latest: released — PR #25 and PR #26 are both live (2026-11-19)

The complete Strategy Review implementation reviewed locally is now in
production: dark/light theme (including the mobile theme selector), the shared
status vocabulary and badges, explicit quantity compatibility for 2026-goal
comparisons, separate FY27 budget/stretch presentation, tone-aware So-What
rendering, transactions-safe configuration rollback with drift detection, and
the reviewed report sections (executive cards, pillar scorecards, gauges,
historical charts, brand churn).

- **Migrations:** both pending migrations applied to the production branch with
  `prisma migrate deploy` on the direct endpoint. `higherIsBetter` is now
  nullable with no default; `ReviewSoWhat.tone` is a nullable `SoWhatTone`.
  Pre-flight found 17 applied, 0 failed, 0 rolled back; post-flight found 19
  applied, 0 failed, 0 rolled back, 0 logged.
- **Preservation evidence:** `KpiMeasureMapping`, `ReviewSoWhat` and
  `KpiObservation` fingerprints were identical before and after, and the five
  stored directions were unchanged.
- **Verification:** `npm run typecheck`, `npm run lint`, `npm test` (816 tests,
  65 files), `npm run build` and `npx prisma validate` all pass on the merged
  tree, which is identical to the validated PR head. GitHub CodeQL, Analyze and
  Workers Builds are green on the merge commit.
- **Still open, data only:** October's 2026 goals are not yet written into the
  pillar target text (so statuses are neutral), the reviewed primaries are not
  linked, 35 historical observations and the four bridge So-What texts are
  missing, and Grow still needs a count-based 2026 goal. See
  [docs/october-2026-parity-corrections.md](docs/october-2026-parity-corrections.md) §12
  and [docs/october-2026-release-runbook.md](docs/october-2026-release-runbook.md).

## Latest: rollback is drift-safe and atomic; quantities are compared explicitly; status labels are preserved (PR #26)

Three further review findings are closed. This branch is now based on `master`
after PR #25 merged; the corrections themselves are not deployed, because PR #26
waits on its two migrations (see the release state above). No production write,
import or migration was performed.

- **A — Configuration rollback cannot overwrite a newer decision.**
  `prisma/configure-october-2026-primary-measures.ts` now snapshots **both** the
  state it found and the state the plan will leave (`before` / `after`, snapshot
  v2). `--revert` re-reads the definitions inside one `Serializable` transaction,
  compares them with `after` field by field, and **aborts before any write** if
  anything the plan manages has moved (a mapping switched on by hand, target
  wording edited, a definition removed, a direction changed). Restores are then
  applied in the same transaction, so a partial rollback cannot be left behind.
  `targetBudget` / `targetStretch` are deliberately outside both the drift check
  and the restore, so a later FP&A change survives. A pre-v2 snapshot is refused
  rather than restored blind. New planner tests cover restore-from-clean,
  hand-toggled mapping, edited target wording, deleted definition, changed
  direction, and preserved FY27 budget/stretch.
- **B — Quantity compatibility is explicit, not numeric.** A new `Quantity`
  vocabulary (`currency`, `count`, `percent`, `points`, `unknown`) and
  `quantityCompatibility()` decide whether a goal may be compared with a measure
  at all: both sides must be stated and identical. 12% and 12 units are no longer
  a comparison just because the magnitudes match; a currency goal is never applied
  to a count; percentage points never compare with percentages. An unstated
  quantity is neutral and reports the new `goal-quantity-unknown` gap instead of a
  status. The old magnitude ratio survives only as a second guard inside one
  quantity (a `$26` parse error beside `$26M`). `mappingRag`, `statusGap`,
  `statusAgainstTarget` and `getReviewPlan` all use it, and explicit
  `higherIsBetter` plus approved `ReviewPillarStatus` still win.
- **C — A status entry's own wording is rendered.** `KpiStatusChips` passes
  `entry.label` through to the badge, so a combined reading such as
  "Ahead · CAC off track" keeps the approved business wording instead of
  collapsing to the generic verdict. Colour still comes from the status
  (`data-status` / `data-tone`), and the tooltip keeps the verdict and its meaning
  for assistive technology. An entry with no label still shows the status word.

**Verified locally:** `npm run typecheck`, `npm run lint`, `npm test` (65 files,
816 tests), `npm run build` and `npx prisma validate` pass; `npx prisma migrate
status` reports the local database up to date with 19 migrations. `next dev` on
`127.0.0.1:3000` renders the review (executive cards, five pillars, scorecards,
So-What, tables, brand churn, sources) against the local synthetic database, with
missing-data states intact.

**Not verified:** production Neon (no approved credential on this machine), any
staging/production migration, any deployment.

## Previous: no status colour without a 2026 goal; So-What tone stored; October configuration ready to run (PR #26)

Three findings from the previous review are closed, and the production configuration
is now a reviewed script rather than a prose plan. Nothing was merged, deployed or
written to production, and no import was executed.

- **No FY27 fallback for October status.** The calculator no longer falls back to a
  mapping's FY27 target when a definition states no 2026 goal, and it also refuses
  an *unlabelled* figure that equals the mapping's own FY27 budget/stretch (e.g.
  production's `$26M total`). A missing, unparseable or incompatible goal, or a
  mapping with no declared time basis, now yields a neutral **"Not configured"**
  badge that names the gap (`no-goal` / `goal-not-comparable` / `no-basis` /
  `no-direction` / `no-value`). FY27 budget/stretch stay visible as context only.
  An approved `ReviewPillarStatus` still wins.
- **Historical series reconciled to 37 observations, not 26 rows.** 11 LTM lender +
  11 Base Business + 15 AwayDNA = 37 expected; 2 present in production; 35 missing;
  11 need a new definition (the Base Business line, which is a different fact from
  the $79.9M YTD headline and is **blocked** pending Finance naming its basis);
  26 rows importable today (11 + 15). Sep-26 restatements ($135.4M lender, $129.4
  AwayDNA) stay as revision 2, never edits.
- **So-What presentation parity.** `ReviewSoWhat` gained an optional semantic
  `tone` (`POSITIVE`/`WARNING`/`NEGATIVE`/`NEUTRAL`, never CSS classes) through a
  backward-compatible additive migration, applied to the **local dev database
  only**; the bridge commentary got a dedicated `FINANCIALS` scope. Absent or
  unknown tone renders neutrally and inherits the section. The four bridge items and
  the 33 per-item tones are now transcribed exactly from the reference page into
  `docs/october-2026-so-what-content-preview.md` — **preview only, not imported**, so
  nothing was invented and nothing was written.
- **Configuration script for the five primaries** — dry run by default, identity by
  `metricKey`, exactly one active mapping per driver, FY27 figures never written,
  idempotent, with `--snapshot` / `--revert`. Grow is deliberately left goal-less
  (percentage goal vs unit count) and reported as such.
- 803 tests pass (65 files). Typecheck, lint, build, `prisma validate` and
  `migrate status` pass. Browser smoke test at 1440×900 and 390×844 in both
  themes: all five routes render, no console errors, no horizontal overflow, the
  so-what editor exposes a tone select per item. Local preview on
  `127.0.0.1:3000` against `awayday_si_dev`. Details and the import register:
  [docs/october-2026-parity-corrections.md](docs/october-2026-parity-corrections.md).

### Reference bundle: located and verified

The reference HTML (`Awayday October 2026 Strategy Review(2).html`) and the read-only
production identity export (`october-2026-production-kpi-identities.json`, 61
definitions) are held in **`.reference/`, now gitignored** so they can never be
committed. Earlier passes worked from recorded extractions; this pass re-read the
source and confirmed the chart arrays (11 + 11 + 15 = 37 observations), the 49-brand
totals (15,324 / 169 / 1,868), the FY27 figures (M&A $26M/$47M, Grow 23/28,
Retention 11/9 on LTM, TRevPAR 1/5, Margin 0.25/1), the five 2026 goals, and all
**33 So-What items**. Corrections: the page has **8** commentary sections (7 + the
bridge), not 7, and **33** items whose tones are POSITIVE 10 / NEGATIVE 17 /
WARNING 6; the stored 29 match the page's wording exactly apart from a trailing full
stop in the page's bold headline. The exact transcription is
[docs/october-2026-so-what-content-preview.md](docs/october-2026-so-what-content-preview.md)
— **preview only, not imported**. The identity export also confirms directly what
was previously inferred: every `user_review:*` definition has **no area and no
mapping** in production.

## Previous: October 2026 parity — the 2026 goal is the yardstick, not the FY27 target (PR #26, not merged)

The reference page (`Awayday October 2026 Strategy Review(2).html`) sets each
pillar's **2026 goal** beside its **FY27 budget and stretch** and judges status
against the 2026 goal. The app was judging the pillar against the mapping's FY27
target instead, and could rate a count against a percentage.

- A pillar's status now compares with the goal its own definition states, in the
  measure's own quantity. A figure the target text labels `FY27` is never used;
  a goal written as a percentage is never applied to a unit count; and a target
  three orders of magnitude from the value claims no status at all (`GREY`)
  instead of a confident green.
- The reference used (`2026 goal` or `FY27 budget`) is named in the measure
  editor, and gauge markers are labelled with their context.
- Approved owner statuses are untouched and still win over the calculated one.
- Production's five pillar mappings still point at the FY27 plan definitions
  (`Gross unit adds`, `Owner unit churn (TTM)`, …), not the October measures
  (`BD unit adds (BD Master)`, `Annualized Unit Churn (Finance)`, …). The
  configuration change, the import previews (Base Business comparisons,
  historical series, 49-brand churn) and the So-What findings are in
  [docs/october-2026-parity-corrections.md](docs/october-2026-parity-corrections.md).
  **No production mapping, observation, target or So-What was changed.**
- 764 tests pass. Local preview running on `127.0.0.1:3000` against
  `awayday_si_dev`; nothing deployed.

## Previous: KPI direction and primary-measure integrity corrections (PR #26, not merged)

Two KPI integrity defects found in the previous review are corrected. This pass
adds a **proposed schema migration** (prepared for review, applied only to the
local development database) and no auth, CI or infrastructure change.

**1. Direction can no longer be silently assumed.** `KpiMeasureMapping.higherIsBetter`
defaulted to `true`, and the form turned anything other than `LOWER` into
`true`. A new mapping therefore declared “higher is better” without anyone
choosing it, which paints a rise in owner churn, CAC, operating expenses, unit
losses or cancellations green.

- The column is now `Boolean?` with **no default**; `true` = higher, `false` =
  lower, `null` = not stated. The Admin form offers Higher / Lower / **Not
  stated (no status colour)**, and the server action accepts only those three.
- A stated direction is authoritative. An unstated one is neutral everywhere:
  `mappingRag()` returns `GREY` (it cannot become green), the gauge says
  “Direction not stated”, and a mapping's silence does not fall back to the
  measure's name. Metrics with no mapping at all still use the name heuristic,
  as before.
- Negative expenses stored as negative numbers now rate by magnitude for a
  lower-is-better target (`−13` against `−15` is an improvement), and negative
  EBITDA keeps the plain higher-is-better comparison (`−$1.2M` against `−$1.0M`
  is worse).
- **Migration (needs engineering approval):**
  `prisma/migrations/20261118220000_kpi_mapping_direction_optional/` drops the
  default and the NOT NULL constraint. Existing `true`/`false` values are
  preserved; there is **no guessed backfill**, because a stored `true` cannot be
  told apart from one the old default supplied. See
  [docs/kpi-direction-audit.md](docs/kpi-direction-audit.md) §7 for the
  read-only review query. **Applied locally only — not to staging or Neon.**

**2. A pillar's primary measure is configured, not alphabetical.** The review
used `kpis[0]` from a name-ordered query, and Edit Mode wrote to the same
position. `selectPrimaryMeasure()` now reads persisted configuration: the KPI
with the **active measure mapping** is the primary measure. Renaming a KPI,
adding a supporting metric or changing order cannot change it.

- No mapping → `missing`: the plan's declared measure name with no value,
  comparison or status, plus a note pointing at Admin > Measure mappings.
- Two or more active mappings → `ambiguous`: neutral, with the conflicting names
  shown; never an alphabetical tie-break.
- Read (`getReviewPlan`) and write (`setPillarMeasure`) use the same resolver.
  A value write is refused while the primary is missing or ambiguous.
- Admin > Measure mappings now lists every KPI, marks Primary/Supporting, warns
  when a pillar has none or more than one, and **refuses to activate a second
  mapping in the same pillar**. Admin-only, audited; the review editor's
  `canEdit` rule is unchanged.
- Approved owner statuses (`ReviewPillarStatus`) still show unchanged. Three
  enablers that have a KPI but no mapping (Tech & AI, Marketing, Guest
  Experience) now show the neutral “primary measure not configured” state
  instead of a status calculated from an alphabetically chosen KPI.
- Reference measures resolve from the database for the five pillars: Acquired
  EBITDA closed, Gross unit adds, Owner unit churn (TTM), TRevPAR growth (YoY),
  Shop NOI margin vs PY. Their YTD/LTM basis comes from each mapping.

See [ADR 0003](docs/adr/0003-declared-direction-and-primary-measure.md) and
[docs/kpi-direction-audit.md](docs/kpi-direction-audit.md).

**Verified locally:** `npm run typecheck`, `npm run lint`, `npm test` (63 files,
745 tests) and `npm run build` pass. The local preview (`next dev` on
`http://127.0.0.1:3000`, local `awayday_si_dev` Postgres) renders the five
configured primary measures with their approved statuses; a temporarily cleared
direction rendered the neutral gauge and “Direction not stated” basis text, then
was restored. Light and dark server render checked.

**Not verified:** the real October 2026 observations in Neon; any staging or
production migration; any deployment. The migration is a **proposal awaiting
engineering approval**.

## Earlier: final review corrections on PR #26 (not merged)

Two review concerns were addressed, plus the defects the re-review found.

**1. Theme selection at every width.** The control is no longer hidden below
`sm`. Wide screens keep the three-option segmented control; below `sm` a compact
icon button opens a popover with the same Light / Dark / System radio group,
keyboard operable, labelled, announced, and sharing the same cookie. The first
attempt put `hidden sm:inline-flex` on the element whose unlayered stylesheet
rule declares `display`, so Tailwind's layered utility lost: the phone rendered
the segmented control **and** the compact button (header 77 px instead of 56 px)
and the desktop kept the mobile navigation button. Visibility now lives on
wrapper elements / utilities, with a stylesheet regression test.

**2. KPI direction rules audited and corrected.** See
[docs/kpi-direction-audit.md](docs/kpi-direction-audit.md). Findings:

- **A direction read from a shortened display label.** `Support cost as % of
  revenue` prints as “Support % of revenue”, so `cost` was lost and the only
  match was `revenue` → *higher is better*. A +1 pp rise in a cost ratio was
  coloured green. Rows now carry `directionKey` (definition name *and* metric-key
  words) and the table reads direction from that.
- **Broad matches narrowed:** `cost`, `units`, `days`, `scores`, `profit`,
  `churn`, `occupanc`, `vacanc`, `cancell` no longer match neighbouring words.
  Compound identities (`units lost`, `risk score`, `cost efficiency`) and an
  ambiguity rule (a name with both churn and retention) decide first; anything
  else is unknown and stays neutral.
- **Declared metadata now wins end to end.** `resolveDirection()` prefers an
  approved `KpiMeasureMapping.higherIsBetter` for gauges, headline cards and
  P&L deltas. The `@default(true)` follow-up recommended here is **completed in
  the latest section above**, with a proposed migration.
- **Gauge defects:** target prose read the **b of “budget”** as a billions
  suffix (a 3,152-unit budget became 3.152 trillion), and a tight
  actual/target pair could collapse the axis (“4.5 to 4.5”, actual outside its
  own range). Both fixed, with regression tests.

**Verified locally:** `npm run typecheck`, `npm run lint`, `npm test` (62 files,
707 tests) and `npm run build` pass. Rendered from local synthetic Postgres at
390 / 768 / 1440 px in light and dark: no page-level horizontal scroll, exactly
one theme control per width, six gauges all inside their axes, corrected
favourable/unfavourable tones (`Support % of revenue` now red when it rises),
dark background `rgb(18,26,33)`, sampled dark contrast 6.72:1 (muted) to 15.6:1
(body).

**Not verified:** the real October 2026 observations in Neon; the supplied
reference HTML is not present in this environment, so the preview dataset was
built from the reviewed figures already encoded in the repository's reference
fixtures plus the local synthetic seed. No deployment.

**Local preview (development only).** `next dev` on `http://localhost:3000`
against the local `awayday_si_dev` Postgres, with `DEV_AUTH_AS=dev@awayday.test`
(the documented local-only bypass). Synthetic, disposable, gitignored; nothing
was sent to Neon or Cloudflare.

**Documentation gaps fixed in this pass:** `docs/kpi-direction-audit.md` added;
the visual-parity document no longer claims the phone theme control is hidden.

## Current milestone: visual parity, theme, status vocabulary and AI commentary design

**What changed (branch `feat/review-visual-parity`, not merged).** The Strategy
Review now reads like the reviewed report rather than merely containing its
sections. Presentation only: every figure still comes from `KpiDefinition` /
`KpiObservation`, and there is no schema, auth, dependency or deployment change.

- **Light, dark and system themes.** The preference is a cookie read by the
  server, which stamps `data-theme` on `<html>` before first paint, so there is no
  flash and no hydration mismatch. `system` writes no attribute and the existing
  `prefers-color-scheme` block applies; an explicit choice wins over a dark OS;
  print is always light. A three-option `ThemeToggle` sits in the top bar (icons
  only below `sm`, where the shell has no room for it). Dark tokens are declared
  once, as unlayered CSS, and every component follows them.
- **One status vocabulary** (`src/lib/kpi-status.ts`): ahead, on goal, on track,
  under budget, needs attention, behind, floor breached, no data, each with a
  tone, a glyph and a word. Direction is declared per metric, never inferred from
  the sign of a number, and a metric whose direction is unknown gets no colour.
  Mixed pillars keep both sides through a factual count chip rather than a single
  verdict.
- **Gauges** (`src/lib/kpi-gauge.ts`, `KpiGauge`): several target markers read
  from the definition's own target prose, four label lanes so labels cannot
  overlap (the defect in the reference), edge-inward alignment, overflow arrows,
  currency/percent/points/count formatting, lower-is-better handling and a
  sentence `aria-label`. Below 40rem the labels are replaced by a definition list
  so nothing is clipped.
- **Executive summary and tables:** `text-3xl` values, a smaller comparison line,
  population and basis labels, sticky header and first column on wide tables,
  static on phones, and deltas coloured only when the metric's direction is known.
- **So-What sections:** one card per item, bold claim then evidence, tone from the
  section's status with a glyph and a spoken word, readable in both themes.
- **`docs/claude-so-what-generation-design.md`** specifies (and does not enable)
  the review-and-approve workflow for Claude-generated commentary, including the
  finding that `ReviewSoWhat` cannot hold a draft: it has no state, provenance or
  tone columns, so a draft store needs an approved migration.
- See [docs/strategy-review-visual-parity.md](docs/strategy-review-visual-parity.md)
  for the component-by-component comparison against the supplied HTML.

**Defect found and fixed by the visual audit:** `favorableDelta` applied the
"expenses are stored negative" sign flip to every metric, so Adjusted EBITDA of
−$1.2M against a −$1.0M budget (a wider loss) was coloured green. The flip now
applies only to lower-is-better metrics, with regression tests.

**Verified locally:** `npm run typecheck`, `npm run lint`, `npm test` (62 files,
691 tests) and `npm run build` pass. The page was rendered from local synthetic
Postgres in light/dark at 1440 px and 390 px: no page-level horizontal scroll, no
overlapping or clipped gauge labels, sticky table headers, dark background
`rgb(18,26,33)`, sampled contrast ≥ 6.01:1.

**Not verified:** the real October 2026 observations in Neon, and any deployment.
The local database and `.env` are gitignored.

## Earlier milestone (PR #25): Strategy Review structure matching the October 2026 reviewed report

**What changed (branch, not merged).** The Strategy Review now presents the
reviewed monthly report's structure on top of the existing strategy house,
SI cards, editing, publishing and permissions:

- four executive summary cards (month and YTD Base Business Adjusted EBITDA,
  LTM Pro Forma Lender EBITDA, Shop NOI) with budget/prior-year comparison and
  an explicit population label;
- the Base Business P&L with monthly and YTD actuals plus “vs budget” and
  “vs prior year” deltas, in the report's line order;
- operating KPI tables grouped by family, one row per definition;
- collapsed detailed scorecards under each pillar and enabler, including the
  report's expected lines that have no definition yet;
- two historical charts (LTM lending EBITDA vs Base Business Adjusted EBITDA;
  AwayDNA TRevPAR) with restatement markers and a data table;
- a searchable, sortable brand-level churn table with count totals and
  high-churn highlighting;
- multi-item so-what presentation.

Every figure is read from `KpiDefinition` / `KpiObservation`; nothing is
hardcoded. Reporting populations stay separate and are labelled. There is no
schema change, no new dependency and no auth change. See
[docs/strategy-review-parity.md](docs/strategy-review-parity.md) and
[ADR 0002](docs/adr/0002-reviewed-report-presentation.md).

**Verified locally:**

- `npm run typecheck`, `npm run lint`, `npm test` (598 tests) and
  `npm run build` pass.
- A local Postgres database (not Neon) was migrated and seeded with synthetic
  definitions/observations; `next dev` rendered the page with all sections,
  including the empty states. The synthetic database and `.env` are local and
  gitignored.

**Corrections after independent review:**

- The Base Business Adjusted EBITDA history now reads `YTD` observations (the
  reviewed history is cumulative); the lender view stays on `LTM`. Monthly rows
  are never accumulated into the YTD line.
- Observation authority is compared directly rather than subtracted, so a missing
  `authorityRank` can no longer let a newer, less authoritative row win an
  identity. `kpi.ts`'s canonical comparator was corrected the same way.
- Brand-churn columns are basis-specific (point in time, month, trailing), so one
  time basis cannot overwrite another; skipped rows are counted in the table.
- Further self-review fixes: exact catalogue matches win over weak ones, chart
  lines break across missing months, scorecards label a value's time basis and
  population, and cross-pillar expectation collisions were narrowed.
- Labels and bands now follow the reviewed report's own wording: “Oct Adj. EBITDA
  (base business)”, “Shop opex”, “Shop NOI margin (reported basis)”, “Support % of
  revenue”, and the brand table's red ≥20% / green <10% bands.
- The brand-churn totals row now carries the reviewed report's percentages,
  derived from its own counts (monthly × 12 ÷ bookable units; LTM ÷ bookable
  units). Found while validating against the supplied HTML: the derived value was
  a fraction, so the table would have printed `0%` where the review prints `13%`.
  It is now in percent points, and `review-report.reference.test.ts` encodes all
  49 reviewed brands and asserts the `15,324 / 169 / 1,868` totals and the `13%`
  and `12%` rates.

**Not verified:**

- The real October 2026 observations in Neon (no production access from this
  environment).
- Any deployment: this branch is not deployed.

**Reference now in hand.** The presentation reference,
`Awayday October 2026 Strategy Review.html` (72,952 bytes, dated 16 Nov 2026),
was supplied on 18 Nov 2026 and has been read directly: its labels, section
order, chart series (Dec-25 – Oct-26), brand table and data notes. Its figures are
encoded as test fixtures and asserted, never imported by application code. The
reviewed report's own numbers reconcile: the 49 brands sum to its totals row
exactly, and every brand's stated rate equals its counts divided by bookable
units.

## Resolved: the three October Adjusted EBITDA figures

The reviewed report shows `−$1.2M` (October month), `$79.9M` (YTD) and a dashed
chart line ending `$77.3M` at Oct-26. Earlier this branch treated the last two as
a contradiction. They are three different facts: the chart line is a level that
falls month by month and is not the YTD headline. All three are kept as separate
identities; no basis is inferred, and the chart plots nothing until the review's
own series is published with a declared time basis. See
`docs/strategy-review-parity.md`.

## Open data gaps (business data, not code)

The reviewed October observations exist for 164 rows (138 operating, 20 Base
Business, 6 pillar) and 53 definitions, but the reviewed report's budget and
prior-year comparison rows, the two historical series and brand-level churn are
not all present. The dashboard names each missing identity instead of inventing
a value. Importing them is a separate, authorised ingestion action.

## Before release (engineering) (history: written for PR #25 and #26, both released 2026-11-19)

1. Review PR #25, then the stacked visual-parity PR (base
   `feat/strategy-review-parity`, so PR #25's diff is not duplicated). PR #25
   has no schema change. PR #26 now contains **one proposed migration** (an
   engineering-owned schema change: `KpiMeasureMapping.higherIsBetter` becomes
   nullable with no default). It is applied to the local development database
   only and must be reviewed and approved before staging/production.
2. Confirm the rendered review against the real October observations after the
   data gap in the section below is closed, including that every pillar has one
   active measure mapping and one declared direction.
3. Decide the `docs/claude-so-what-generation-design.md` questions before any AI
   commentary work starts. The first is whether a draft store may be added; it is
   the only item in that document that needs a migration, and nothing in it is
   enabled today.
4. Deploy through the existing Workers Builds path from `master` after merge,
   running the pending migration through the approved release process. Do not
   activate the experimental GitHub Actions workflow on
   `feat/github-actions-cloudflare-release` as part of this work.

## Earlier milestone: incident 2026-11-16, production 500 on signed-in pages

Better Auth was built once at module load; a promise owned by an ended request
made later requests in the isolate fail. Fixed by building the instance per
request (`src/lib/auth-per-request.test.ts`). Merged as PR #22 and deployed.

## Documentation gaps

AGENTS.md lists ARCHITECTURE.md, SETUP.md, DEPLOYMENT.md and RUNBOOK.md. All four
exist since P7; the first three are proposed and wait for engineering's review. The
facts they can't give are listed at the top of this file.
