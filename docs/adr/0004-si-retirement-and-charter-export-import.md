# ADR 0004 — SIs retire by effective date; plans import from a validated charter export

- **Date:** 2026-11-30
- **Status:** Proposed. Implemented on the local branch
  `feat/si-retirement-charter-import`. Awaiting review; not pushed, merged or
  deployed. The migration has been applied only to local databases.
- **Scope:** `Initiative`, `PlanVersion` and `ImportRun` schema (an additive
  migration); active-plan, review and MCP read paths; the SI update write paths;
  the plan importer.
- **Decisions it records:** the answers of 2026-11-30 to Q4–Q6 of the SI
  analysis. Q1 (Unit Economics stays in the KPI table) and Q2 (keep the LTM
  lender EBITDA line chart; no waterfall) were confirmed as already built, so
  they needed no change.

## Context

The post-board deck renames, merges, splits and retires SIs. Three gaps blocked
importing it:

1. **No way to retire an SI.** `Initiative` had no archived state. The importer
   deleted source-managed SIs missing from the deck, together with their monthly
   updates, comments, ELT asks and attachments. A later guard refused that when
   history existed, but there was still no way to remove an SI from the plan
   while keeping it.
2. **The charter data lived in application code.** `src/lib/fy27-charters.json`
   and `src/lib/fy27-plan.ts` held a second copy of the plan inside `src/`, with
   no recorded revision.
3. **The importer overwrote app edits silently.** It wrote every field from the
   deck, including leads changed in the app, statuses set by monthly updates and
   the reviewed M&A goal line on `FY27:M&A`. Its preview compared charter tables
   only by row count.

## Decision

### Q4: retirement by effective date

- New columns are `Initiative.retiredAt` (nullable timestamp, indexed) and
  `Initiative.retiredReason` (plain text). Migration
  `20261130120000_initiative_retirement` is additive: no existing row or
  constraint changes, and every SI stays active until a date is set.
- **Active-plan surfaces** leave an SI out once its retirement has taken effect
  (`retiredAt <= now`). These are the SI lists, scorecards, the quadrant, the
  timeline, groups, AI summaries and MCP `list_initiatives`. All of them go
  through `activePlanInitiativeWhere()` or `notRetiredWhere()`.
  `list_initiatives` takes `includeRetired`.
- **Monthly reviews** show an SI for every month it was live in
  (`retiredAt > first day of the month`). The month it retired in marks it
  "Retired d Mon yyyy" with the reason. Later months omit it. History stays
  readable on the SI's own page and through MCP `get_initiative`.
- **SI updates** (the app, Inbox and MCP `add_si_update`) are refused for a month
  that began after the retirement. The lead and role checks run first and are
  unchanged.
- **Admins** can retire an SI from a day, or restore it, from the SI page. This
  goes through the shared `setInitiativeRetirement` edit, which is audited.
- Codes, charters and all history are kept, and nothing is deleted.

### Q6: a validated structured export is the import-time input

- `src/lib/charter-export.ts` defines the export: format, version, source name
  and **revision**, plan, areas, initiatives and `retired[]` (code, effective
  date and reason). It refuses unknown fields, markup, script URLs and control
  characters, and cross-checks codes, source keys, areas and retirements.
- The export is produced from the approved charter source and passed to the
  importer with `--source`. Application code never reads it, and a test fails if
  `src/` imports any export.
- The former `src/lib` charter data was converted unchanged into
  `prisma/data/charter-exports/fy27-260930-si-refresh-v1.json`. It is the input
  of the last production FY27 import: its `legacyHash` equals that run's
  recorded source hash (`0970289b…`). It serves as the baseline for the next
  import and is not live data.
- `PlanVersion.sourceRevision` and `ImportRun.sourceRevision` record the
  revision. `ImportRun.summary` records the decisions, what the import compared
  against, and a snapshot of the deck values it read.

### Q5: precedence and review before overwrite

- The export is authoritative for its plan. The reviewed October HTML stays
  context for the October report and is not imported.
- A blank charter status or objective leaves the stored value alone.
- The importer is a three-way comparison of the deck now, what the prior import
  read, and what is stored:
  - a field the deck did not change since the prior import is never written, so
    edits made in the app stand;
  - a deck change to a field the app did not touch is written;
  - these deck changes are **flagged** and need an explicit `--accept KEY` or
    `--keep KEY`: a change to a lead (SI lead, sponsor or area owner), a change
    to a value that was also edited in the app since the prior import, a change
    with no record of the prior import, a retired SI listed again, and a moved
    retirement date.
- `--apply` refuses while any flag is undecided, while an SI of the plan is
  neither listed nor retired, or while any other error stands. The whole import
  runs in one serializable transaction. Every write is audited with the import
  run, source and revision.
- Charter tables (risks, dependencies, milestones) are compared row by row, not
  by count. Only changed tables are replaced, and completion carries over by
  title.
- What the prior import read comes from its snapshot. For the one run that
  predates snapshots, it comes from a `--baseline` export, and only when that
  export's hash matches the run's recorded source hash.

## Consequences

- The deck import becomes a reviewable two-step: a dry run that lists every
  flag with its key, then `--apply` with the decisions. It still needs a
  database URL, so a production run remains an explicit engineering step with
  approval. This ADR does not make one.
- An SI that the deck merges into another keeps its own code and history and is
  retired. Which code survives a merge is the export's (business) decision.
- `--allow-history-loss` and every delete path are gone.
- Legacy: the old importer's FY26 adoption step (assigning plan-less SIs to an
  archived FY26 version) is not carried forward. Production already ran it.
