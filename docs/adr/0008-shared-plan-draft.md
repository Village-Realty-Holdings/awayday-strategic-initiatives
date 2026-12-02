# ADR 0008 — One shared plan draft: ordered changes, published versions, and assisted proposals

- **Date:** 2026-12-02
- **Status:** Proposed (awaiting engineering review). The schema (migration
  `20261211120000_plan_draft`), the pure core, the database layer (P1, P2), the pure
  part of the AI fill (A-1) and the assistant core (B-1) are merged. P3, P4, P5, A-2,
  P6, B-2, B-3 and P7 are local branches: not pushed, not reviewed by engineering,
  not deployed. No data step has run on production.
- **Scope:** the plan draft (`src/lib/plan-draft*.ts`, `plan-baseline.ts`,
  `plan-versions.ts`, `plan-publish*.ts`), the charter deck review (`deck-draft*.ts`,
  `deck-ai-fill*.ts`), the assistant's draft tools (`assistant-draft*.ts`,
  `assistant-core.ts`), the charter and pillar forms, and MCP `update_initiative` and
  `get_plan_draft`.
- **Builds on:** ADR 0004 (retirement by date; imports from a charter export) and
  ADR 0007 (the review assistant, which only suggests).

## Context

- The charter deck review wrote approved values **straight into the live plan**
  (`applyDeck`). There was no shared working copy, no order of changes, and no way
  back from an Apply except another import.
- A deck only says part of the plan. An SI it doesn't list is not necessarily
  retired, and values it leaves blank are not necessarily gone.
- Several people edit a plan: admins, editors, and an SI's lead for that SI. Edits
  saved live one at a time can't be looked at together before they count.
- The assistant could suggest review wording, but not plan changes.

## Decision

### 1. One draft per plan, kept as ordered changes

- `PlanDraft` is one row per plan, built on a published version (`baseReleaseId`).
  `PlanChange` is one field of one SI, area or measure: `seq`, value before and
  after, source (`DECK`, `MANUAL`, `RESTORE`, `ASSISTANT`), who and when.
- The draft's state is **replayed**: the base version's snapshot, then every open
  change in order (`replay` in `plan-draft.ts`, pure and tested without a database).
- **Nothing is deleted.** An undo marks a change undone; a redo adds a new change.
  Changes made together share a batch and are undone together. A change that a later
  one builds on can only be undone with it, after the person sees the list. Step back
  undoes everything after a point.
- **An undone change belongs to the cycle it was undone in.** A publish settles every
  change made so far (`PlanRelease.throughSeq`): the active ones are published, and the
  undone ones become history. They stay listed under "All", are no longer read into the
  draft, and can't be redone onto a base they were never made on.
- **Every write that adds or undoes a change takes the draft's lock** (an update of
  `PlanDraft.revision`, which open screens watch) first; deck work that changes nothing
  in the draft (a comparison, a rejection, a mapping) holds the same row without moving
  the revision. All of it runs
  in a read committed transaction, and writes its audit rows in the same transaction.
  A write names the value it saw; if the field moved, it is refused (409) and the
  answer says who set what.
- **Rights per change** (`plan-draft-access.ts`), from the person's own row and not
  the session: admins, any draft field; editors, SI charter fields and tables, and
  pillar name, goal and owner; an SI's lead **by its linked account** (`ownerUserId`,
  never a name), that SI's charter. Everyone with app access may read the draft, which
  includes an account made by a first Microsoft sign-in (engineering to confirm).
- **Not in the draft:** SI status, monthly updates, measure readings, KPI
  observations, reviews. They keep saving live.

### 2. Versions, publish and restore

- Version 1 is a `BASELINE` `PlanRelease`: a snapshot of the plan's live managed
  fields. It is written once per plan by an engineering script, not by a migration.
- **Only admins publish or restore**, by their own row as for any draft write, checked
  inside the transaction after the session's role. A publish runs the draft through the **charter importer**
  (ADR 0004), so the same checks, flags, audit rows and `ImportRun` apply (kind
  `draft-publish`). It writes version n+1, marks the changes with it, and moves the
  draft's base onto it.
- **Serializable, with a preview hash.** The preview hashes the base version, the
  open changes and the live draft fields. The publish refuses if any of them moved.
  It runs in one serializable transaction: a live edit to a row the publish reads or
  writes, committed while it runs, fails it, and the retry finds the preview out of
  date. A row **added** live meanwhile to a table the publish replaces (a milestone,
  say) is not seen: it stays live and is missing from that version's snapshot. After
  the draft's lock the publish also locks the admin's own row and the setting, so a
  demotion or a switch-off made while it waited refuses it.
- **Drift** is a live value changed outside the draft since its base version. The
  admin chooses, for each, **keep live** or **take the draft**. A publish with an
  undecided drift is refused. Retirements and lead changes made in the draft count as
  decided there.
- **Restore** brings an earlier version's values back as one `RESTORE` batch in the
  draft; the next publish makes it live. SIs added since are retired, not deleted.
  A restore needing more than 500 changes is refused.

### 3. A deck proposes; it doesn't apply

- With the draft on, `/admin/decks/<id>` compares the deck with the draft. An admin
  **accepts** proposals into it (source `DECK`, with the slide), rejects, or undoes
  them. `applyDeck` refuses.
- **Retirements are suggested only from a note in the deck that names the SI**, and
  accepted one at a time, each with its reason. An SI the deck doesn't list is shown as
  "Not in deck" and stays active; an admin can still retire it there with a reason,
  with or without a slide's note attached (the code checks that the slide's note names
  a retirement, not that it names this SI). Whether that should stay possible is a
  product question (design: "retirements come only from the PowerPoint").
- **An SI with unpublished edits can't be retired** in the draft: a publish writes a
  retired SI's retirement only, so the edits could never go live. They are undone or
  published first.
- A decision carries a token of what the page showed; if the item changed, it is
  refused and the admin looks again.

### 4. AI-inferred proposals

- **Fill gaps with AI** (admins) asks Claude only about charter fields the parser
  left blank or unreadable, from the slides' text.
- **The quote rule.** A value is kept only with a quote of 3 to 300 characters found
  word for word in one text box of the same slide; its numbers and people must be in
  that quote. Slides whose markup was dropped when read are left out. The check is
  code (`deck-ai-fill.ts`), not only the prompt.
- **One at a time.** An AI value is accepted on its own, never in an accept-all, and
  follows the rules of a manual change. Tables are never filled.
- **At publish** the admin sees every AI-inferred value with its quote, and ticks that
  they checked them. Without the tick the publish is refused.

### 5. The assistant as a draft writer

- Claude **stages**; a person **adds**. `propose_draft_changes` writes
  `ReviewChatStagedChange` rows, which are not part of the draft. The card shows each
  one (before, after, reason, basis), and **Add to draft** writes the chosen rows as
  one batch with source `ASSISTANT`, **as the person who clicked**.
- Rights are the person's own, checked at staging and again at Add. The four settled
  questions:
  - **B-Q5:** one click adds a batch.
  - **B-Q6:** the assistant never adds, retires or brings back an SI, for anyone.
  - **B-Q7:** a lead's assistant reads app data only; documents and past reviews are
    for editors and admins.
  - **B-Q8:** it opens on the plan draft's Changes tab and on an SI's page, as a
    private conversation per person per draft. The month's assistant stays with admins.
- What the card shows is what is stored: hidden and text-direction characters, and
  long runs of blanks, are refused; a cut value says so. A change's note never names a
  Resource.
- Limits: 50 staged changes a turn, 100 waiting, 12 tool calls a round, 400,000
  characters of results a round, one turn at a time in a draft conversation.

### 6. `plan.draft` is the switch

- A `Setting` row, on only when its value is exactly `on`. Off (or missing), every
  path is the one before this change: forms and MCP save live, the deck review applies
  live, the pages and tools are hidden. A step's tests pin that.
- It is the transition. While it is off in production, `applyDeck` and the live deck
  review are the working path and stay. Removing them is a follow-up once the setting
  has been on in production long enough not to need to go back.
- Nothing in the app writes it: engineering sets it (RUNBOOK).

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Keep applying a deck live (`applyDeck`) | No shared review of everything together, and no way back |
| Store a version as a diff, not a snapshot | Viewing or restoring it would need the history replayed, and a lost or corrupt change would break it. A snapshot is one read, and small |
| Serializable for every draft write | Writers that only waited on the draft's lock were failed (5 of 8 at once in P2's review). Read committed after the lock lets each read the draft as committed |
| Read committed for the publish (the design's first text) | The publish reads live rows that others write outside the draft's lock. Serializable makes a live edit fail it, and its retries bound the cost |
| A publish that writes live by itself | The charter importer already decides, flags, writes and audits; the publish gives it the draft as an export and the base version as its prior |
| Retire SIs a deck leaves out | A deck is not complete; guessing would retire live work. Only a note naming the SI proposes it |
| Guess what a slide leaves out, without a quote | Nothing to check it against. No quote, no value |
| Accept-all for AI values | Each is an inference, checked by a person reading its quote |
| AI fill for risks, dependencies and milestones | Rebuilding rows is where invention is most likely |
| Let the assistant write the draft directly | A hostile document could steer writes nobody saw |
| Let the assistant add or retire SIs | Out of the first version |
| Give leads Resources and decks through the assistant | It would widen what they may read today |
| Websockets for the Changes list | Workers; a small check of the revision every 30 seconds is enough |

## Consequences

- **A publish can be refused often if live edits continue.** With the draft on, the
  fields it holds save into it, so drift is mostly scripts and imports.
- **Two write paths until the switch is settled.** The charter form, the pillar form,
  MCP `update_initiative`, the deck review and the assistant ask which path is on.
  **Still live while the draft is on:** single milestones, dependencies and action
  items on the SI page and through MCP (`add_milestone`, `update_milestone`,
  `remove_milestone`, `add_action_item`, `remove_action_item`), retiring or bringing
  back an SI on its page, creating and deleting an SI, and the plan's mission, goal and
  values. The milestones and dependencies tables and the retirement are draft fields
  too, so such a live edit shows at publish as drift on the whole table (keep live or
  take the draft), and "take the draft" removes a row added live. Routing or refusing
  these while the draft holds the SI is an open decision.
  Turning the setting off with unpublished changes leaves them in the draft; the next
  publish must settle them.
- **Drift is asked only for fields the draft changed.** A live value changed outside
  the draft on a field the draft didn't touch is kept and becomes part of the next
  version without a line in the preview. A restore compares the version with the
  draft, not with live, so a version labelled Restore can differ from the version it
  restores on such a field.
- **The draft is bounded:** 5,000 active unpublished changes (a write that would pass
  it is refused, so the draft always loads and can be published or undone), the 2,000
  newest undone ones are read, 500 changes a call.
- **No lead has draft rights yet:** nothing in the app sets an SI's `ownerUserId`.
- **Not restored:** status, milestone completion, measures, readings, updates,
  observations, reviews.
- **AI cost grows with access.** Each call counts to the person's hourly limit and the
  month's budget. Two sends by one person at the same instant can both be charged.
- **Stopping a turn** depends on the client's abort reaching the Worker, which may
  need a compatibility flag that isn't set (RUNBOOK, "Stopping a turn").
- **The audit log and the changes hold plan text.** Reasons and notes are read by
  everyone with the app.
- **Rolling back:** while `plan.draft` is still on, undo a published version by
  restoring the one before and publishing again; then set it to anything but `on`
  (off, restore and publish are refused). Live edits made after that are drift for the
  next publish. The migration is additive, so it stays.

## Needs engineering review (AGENTS.md §1)

P6 (edit paths, MCP writes, draft permissions), B-2 and B-3 (a new write path, a new
streaming route, who may use it), the publish and restore path (P4), the AI paths
(A-2, B-2, B-3), the data steps (P3, P5) and the migration's check constraint.
