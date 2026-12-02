# ADR 0005: A month's review is filled from a linted Markdown brief with cited sources

- **Date:** 2026-11-30
- **Status:** Proposed. Implemented and merged to `master` in PR #39 (2026-12-01).
  Awaiting review; not pushed, merged or deployed. The migration has been
  applied only to local databases.
- **Scope:**
  - Schema: `ReviewSource`, `ReviewCitation` and `ReviewSourceFile` (an
    additive migration).
  - MCP tools for the brief.
  - Admin › Review brief and `/api/review-sources/[id]`.
  - The review page's source list and per-section citations.

## Context

The monthly review is prepared outside the app: Claude reads the month's packs
and writes a formatted report with a source for each section. Getting that
report into the app took a one-off script per month (`prisma/configure-october-
2026-*.ts`) plus hand edits. The app had no record of which document each
section came from. Figures typed by hand had no link to a source document.

## Decision

- **One Markdown file per month is the input format.** Its layout is fixed:
  front matter, sections, `status:` / `sources:` / `figures:` lines, figure
  tables and so-what items. It is plain text, with no HTML, templates or
  scripts. Only structured data is stored: items, citations, sources and
  observations.
- **A linter is the contract.** `lintReviewBrief` is pure and runs the same way
  in three places: the offline CLI (`npm run brief:lint`), the MCP and the
  admin page. `planReviewBrief` adds the checks against stored data: areas,
  metric keys, units, populations, uploaded files and app run ids.
- **Preview, then apply exactly what was previewed.** The plan's hash covers
  the text, the stored state and the plan. Apply re-plans and refuses on any
  difference.
- **Sources are typed:** `link`, `sharepoint`, `r2` (files uploaded to the
  existing ATTACHMENTS bucket under `review-sources/`), `app` (an import or
  extraction run) or `note`. Only https addresses are linked. R2 files are
  served through an authenticated, audited download route, always as an
  attachment.
- **Figures write KPI observations with provenance:**
  - They respect the one-approved-row-per-fact rule and keep history through
    revisions.
  - A figure that would replace another document's value is a conflict that
    needs explicit acceptance.
- **Admins only** preview and apply. Editors can lint against the data. Anyone
  who can read the review can read the format and the metric list.

## Consequences

- Each new month needs a brief, not a new script. The October configuration
  scripts can be retired once their effects are confirmed in production data
  (tracked in STATUS.md).
- A brief can only change what its sections cover. A partial brief, such as a
  single pillar, is safe.
- Source locations are only as good as the brief: a source with only a note
  draws a warning, not an error.
- `metricKind` still infers some units from metric names. The plan's unit check
  inherits that, so a few definitions with misleading names are refused until
  their declared unit is trusted (see STATUS.md).
