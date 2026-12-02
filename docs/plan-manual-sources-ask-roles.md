# Plan: manual input as a source, published reviews for Ask, role-aware Ask, retire Board Narrative

Status: **built and merged to `master` in PR #39** (2026-12-01; parts 1-4 were built on `feat/my-sources-mcp-narrative`, see STATUS.md). Open questions are answered with the defaults below; Angel can change them.
Branch: `feat/my-sources-mcp-narrative` (head `ea3b260`). It builds on ADR 0006 and ADR 0007.

Each part lists what the branch **already covers**, then the data model, screens, permissions and open questions.

---

## 1. SI App as a resource, including manual input by a named user

**Already on the branch**
- **SI App** is a ranked Resource. Its rank is the setting `review.siAppPriority`, and it appears in the one Resources list beside files (`30e1bf7`, `dfaac5e`).
- **Hand-typed pillar measures** are already observations with `sourceCategory = MANUAL`, plus the text `Entered on the review by <name>` (`setPillarMeasure`). Today they are folded into SI App, with no user id and no separate rank.
- **Other hand edits** write straight to the review tables, and audit records the actor id. This covers so-whats, details, pillar statuses and SI updates. `ReviewPillarStatus.updatedBy` keeps a name; so-whats and details keep none.

**Proposal.** One **"Manual input" resource per person**, listed in the same ranked list as files and SI App, titled for example "Manual · Ada Lovelace". Each hand entry is one **version of that person's resource**, holding:
- the user's id and name;
- when they entered it.

That fits the model the branch already has:
- a value is a **candidate** from a version;
- a decision picks one candidate per field;
- the review shows the decided value.

**Data model** (additive migration)
- `ReviewSubmittedSource.kind = "manual"`, plus `ownerUserId String?` (FK to User, set null on delete) and a unique index on `(kind, ownerUserId)`. That gives one manual resource per person, created on their first entry.
- Each save on the review creates a `ReviewSourceVersion` with:
  - `via = "MANUAL"`, `periodId`, `submittedById`/`submittedBy`, `createdAt`;
  - `values` = a review brief stating only the edited fields. This is the same linted format the chat uses, so it is plain Markdown, not HTML.
- **Pillar measures**: the observation keeps `sourceCategory = MANUAL`. It gains `enteredById` (or the version id), so it is attributed to the person's resource instead of SI App.
- No change to `ReviewFieldDecision`. A manual save also **records the decision** for its fields (`versionId` = the manual version), because the person who typed it meant it.
- **Backfill (optional):** audit rows can name the users behind earlier edits. Default: no backfill. Existing values stay "current review" with no named source.

**Screens**
- **Edit dialogs** (so-whats, details, status, measure): unchanged for the person typing. A note under Save reads "Saved as your manual input (you, today)".
- **Resources**: manual resources appear in the ranked list with a person badge, the user's name and the date of the latest entry. An admin can move them up or down like any resource. The details dialog lists the fields and months the person entered.
- **Review field tags** (Resources dialog, chat suggestions): "Manual · Ada, 1 Dec 2026".
- **Priority**: a manual entry is a candidate like any other, so "Accept all from priority" respects its rank. Default rank: **first** (people override documents). An admin can change that.

**Permissions**
- Writing manual input: **editors and admins**, as today (`requireEditor`). The published-month lock applies.
- Ranking and renaming: **admins** only, as for all Resources.
- A user sees their own name on entries. Only admins see Resources.

**Open questions**
1. Should a manual entry rank **first by default**, or rank with everything else (new resources go last)?
2. One resource **per person**, or **one "Manual input" resource** whose versions name the person? Per person ranks people separately; one resource is simpler.
3. Should we backfill names for past edits from the audit log?
4. Editors editing a field an admin decided from another source: does the manual edit win, or does it **reopen the field** for an admin?

---

## 2. A published review as context for Ask

**Already on the branch**
- `reviewMarkdown(loadReviewDoc(period))` renders any month's review as Markdown. The download route and the review assistant use it.
- The assistant reads other months with `read_review`.

**Proposal.** When a month is **published**, Ask can use its Markdown. Drafts are never used for non-admins.
- **Store on publish.** At publish, save the Markdown as a `ReviewSnapshot` with:
  - `periodId`, `markdown Text`, `contentHash`, `publishedAt`, `publishedBy`.
  - A published month is final, so this text is exactly what was published.
  - Unpublishing marks the snapshot withdrawn; republishing writes a new row.
  - This is plain text, not a template, so the "no HTML in the DB" rule holds.
- **Or render on demand** for published months. This is cheaper, but the text can drift if code changes how the review renders. **Recommend the snapshot.**
- Ask gets:
  - the **latest published month** in full (capped near 60k characters);
  - a `read_review(period)` tool for earlier published months;
  - the period list.

**Data model**: `ReviewSnapshot { id, periodId FK, markdown Text, contentHash, publishedAt, publishedById, withdrawnAt? }`, indexed on `(periodId, publishedAt)`.

**Screens**: Ask shows "Using: October 2026 review (published 10 Nov)" and lets you pick another published month. Answers cite the month and section.

**Permissions**: published snapshots are visible to **anyone entitled to the SI app** (as the review page is). Drafts: see part 3.

**Open questions**
5. Snapshot at publish (recommended), or render on demand?
6. Should Ask use **all** published months, or only the last N (for example 12)?

---

## 3. Ask answers about the app and the board, by role

**Today**
- `askBoard` gives every signed-in user the same live snapshot: initiatives, critical risks and the EBITDA build.
- It sits behind `getAiFeatures` (the AI switch) and the shared 40-calls-an-hour limit.
- It has no help content and no review Markdown.
- Its title reads "Ask the board narrative".

**Proposal.** Ask becomes one assistant with **two kinds of knowledge**:
- **How to use SI** (help): version-controlled help topics in `src/lib/ask-help.ts` (bundled: the Worker can't read `docs/` at runtime), kept with the code and reviewed like code. Topics: Strategy Review, Edit Mode, Inbox and SI updates, Timeline, Below the line, Resources, the review assistant, publishing, roles.
  - The text is loaded from source, never from the DB.
  - Each help page says which roles it is for, so a user is never told about admin screens.
- **The board and review content**: published review Markdown (part 2), plus the live portfolio snapshot it has today.

**Proposed role rules**

| Ask can… | user (viewer) | editor | admin |
|---|---|---|---|
| Explain how to use SI (help) | screens they can open | + Edit Mode, SI updates | + Resources, assistant, publishing, admin |
| Answer from **published** reviews | yes | yes | yes |
| Answer from **draft** months | no | yes (what they can already open in Edit Mode) | yes |
| Live portfolio (initiatives, risks, EBITDA) | the same as the pages show them | yes | yes |
| Resources and their documents | no | no | yes (or send them to the review assistant) |
| Change anything | no | no | no (the review assistant suggests; Ask never writes) |

- The **server decides the role** and loads only that context. The role never comes from the prompt, and the model never chooses what to fetch beyond its role's tools.
- **Stays behind the AI switch**: hidden when AI is off or not configured, as today. The same rate limit and monthly budget apply.
- **Conversation:** keep Ask stateless (one question, one answer) as today. Default: **no history stored**, which is simpler and keeps no record of what viewers ask.

**Data model**
- None for help: it is files in the repo.
- Optional `AskLog` if usage stats are wanted. Default: no; telemetry already records calls.

**Screens**
- Ask sheet: the title becomes "Ask", with the subtitle "About SI and the board".
- Suggested questions depend on role:
  - users: "What did October's review say about churn?", "How do I read the strategy house?";
  - editors: "How do I post an SI update?";
  - admins: "How do I publish a month?"
- Answers say whether they come from **help** or from **a review (month)**.

**Permissions**: the session role in `askBoard`, with the role table above enforced in code and tested per role.

**Open questions**
7. Can viewers see **draft** months anywhere today? The review page lists all months to anyone entitled. If drafts are visible to viewers on the page, should Ask match the page, or be stricter? **Recommend stricter:** viewers get published only.
8. Does **"user"** map to today's viewer role (read-only, `canEdit` false)? I'm assuming yes.
9. Should Ask keep a per-user history like the assistant, or stay stateless? I'm assuming stateless.

---

## 4. Remove "Board Narrative" from Reporting

**What depends on it**
- **Nav**: `Reporting` in `src/components/shell/nav.tsx` (`ai: true`), tested in `src/lib/ai-features.test.tsx`.
- **Route** `/reporting`: `page.tsx` and `loading.tsx`. The page holds **only** the Board Narrative, plus `?view=gantt` → `/timeline` (an old link).
- **Feature**: `src/components/board-narrative.tsx` and the server action `generateBoardNarrative` in `src/app/(app)/ai-actions.ts` (telemetry feature `board-narrative`). Its print styles are in `src/app/globals.css` ("Board Narrative" block). Drafts are not saved, so there is **no data or table**.
- **Copy**:
  - the Admin › Reference AI switch text ("the Reporting board narrative");
  - the comments in `ai-features.ts` and `admin/reference/actions.ts`;
  - the Ask sheet title "Ask the board narrative" and its button tooltip.
- **MCP**: **no** narrative tool. MCP doesn't depend on it.
- **Breadcrumbs**: a `reporting` label, if present.

**Recommendation: remove the whole feature, not only the nav entry.**
- Reporting holds nothing else.
- The narrative isn't saved.
- The monthly review (now with the assistant) is the board document.

Removing the nav entry only would leave an unlinked AI page that still costs budget. Concretely:
- delete the nav item, the `/reporting` page, `board-narrative.tsx`, `generateBoardNarrative` and its CSS;
- redirect `/reporting` → `/` (and keep `/reporting?view=gantt` → `/timeline`) in `next.config.ts`;
- update the AI switch copy, the Ask title and the tests.

**Open question**
10. Is anyone using the printed narrative for a board pack? If so, keep it one release behind the redirect, or fold its "decisions for the board" prompt into the review assistant's quick actions.

---

## Defaults used to build (change any of them)

1 manual entries rank **first** (a new person's resource goes to the top) · 2 one resource **per person** · 3 **no** backfill ·
4 a manual save **is a decision** (as editors' edits win today) · 5 **snapshot** at publish · 6 Ask can read **all** published months (latest in full) ·
7 viewers: **published only** · 8 "user" = today's read-only role · 9 Ask stays **stateless** · 10 remove the **whole** Board Narrative feature.

## Order and size

1. **Part 4** (small; mostly deletions and a redirect).
2. **Part 2** (`ReviewSnapshot` on publish; small migration).
3. **Part 3** (Ask roles and help pages; mostly prompt, context loading and tests per role).
4. **Part 1** (manual sources; the largest, because every edit action is touched).

Each part:
- gets its own commit, with tests;
- for security-relevant changes, gets role tests for Ask and the manual-entry guards;
- has its migrations applied to the local DB only, after a backup.
