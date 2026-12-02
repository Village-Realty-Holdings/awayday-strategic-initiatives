# Review brief format

A review brief is one Markdown file per month that fills in the Strategy Review:
the reading notes, summary, financials commentary, each pillar's and enabler's
so-whats and status, the data notes, the month's source list, and figures. Each
section names the sources behind it.

The text Claude reads over MCP (`get_review_brief_format`) is
[`src/lib/review-brief-guide.ts`](../src/lib/review-brief-guide.ts); keep this
page and that text in step with the linter, `src/lib/review-brief.ts`.

## How a brief gets in

1. **Write it.** Usually Claude writes it from the month's packs. Before
   writing, it calls `get_review_brief_format` for the layout and
   `list_review_metrics` for metric keys, populations and the figures already
   stored.
2. **Lint it.** Run `npm run brief:lint -- path/to/brief.md` offline (exit 0 ok,
   1 errors, 2 unreadable). Or use the MCP `lint_review_brief`, which also
   checks the app's data (editors and up).
3. **Preview it** (admins). Use Admin › Review brief › Check brief, or the MCP
   `preview_review_brief`. The preview lists every change: details, each
   section's items and sources, statuses, the source list, and every figure as
   new, revised, unchanged or a conflict.
4. **Apply it** (admins). Use Apply brief, or the MCP `apply_review_brief` with
   the `planHash` from the preview. The apply is refused if the brief or the
   stored month changed since the preview.

## Sending a brief to compare (Admin › Review brief)

Sending is separate from applying: it **stores** the brief and **changes
nothing on the review**.

- **Who may send** is the admin setting on Admin › Review brief › *Sending
  briefs over MCP*: Off, Admins (default), or Editors and admins. Changes are
  audited.
- **How:** Claude calls the MCP `send_review_brief` (editor tool, refused while
  the setting excludes the caller), or an admin pastes the brief on
  Admin › Review brief. Both lint against the app's data and store the brief only when
  it has no errors (a published month is accepted, since nothing is applied).
  Each send is audited as `ReviewBriefSubmission CREATE`.
- **Sent briefs** (Admin › Review brief, `#sent`) show the
  month's newest brief: its sources, and the review next to the brief section
  by section. Each section, status and figure is marked *Matches*, *Differs*,
  *Only in the brief* or *Only in the review*; figure gaps are written in the
  brief's unit. Notes on each section come from the app's fixed data: the
  imports and documents the stored figures came from. Filters narrow by
  section, source (a brief source or an app data source) and status.
- **Over MCP:** `compare_review_brief` returns the same comparison, with the
  same optional filters.

## The simplest brief that lints

```markdown
---
period: 2026-10
---

# Sources
- [S1] Finance results pack https://contoso.sharepoint.com/sites/finance/oct.xlsx
- [S2] Board pre-read review-sources/2026-10/<id>-pre-read.pdf
- [S3] DOMO reviews, queried 16 Nov

# Summary
sources: S1, S3
- Shop NOI missed budget. The hurricane took $0.5M of the $0.6M miss.
```

- A source is one line: the title, then its link, an R2 key or an
  `import-run:`/`extraction-run:` id. The kind is inferred (a SharePoint host is
  SharePoint, `review-sources/…` is R2). A title with no location is kept as a
  note, with a warning.
- An item needs no bold lead: its first sentence becomes the lead.
- The longer form below (indented `link:`/`retrieved:`/`covers:` lines, bold
  leads, tones, figures) still works.

## Layout

```markdown
---
period: 2026-10
prepared_by: Strategy
data_as_of: 2026-11-16
meeting_date: 2026-11-18
---

# Sources
- [S1] Finance results pack, Flash EBITDA Final 11 Nov
  sharepoint: https://<tenant>.sharepoint.com/...
  retrieved: 2026-11-16
  covers: P&L, KPIs, bridge

# Reading
sources: S1
- **Lead.** The rest of the note.

# Pillar M&A
status: Ahead
sources: S3
figures: Finance reported
| Metric | Key | Oct | YTD |
|---|---|---|---|
| Deals closed | user_review:ma_deals_closed | 1 | 21 |
- **One close in October:** … {tone: positive}

# Data notes
- **Final vs draft.** …
```

Sections: `# Sources`, `# Reading`, `# Summary`, `# Financials`,
`# Pillar <code>`, `# Enabler <code>` and `# Data notes`. Area codes are the
ones in Admin › Strategy reference (e.g. `M&A`, `GROW`, `GUEST`).

### Where a source can live

Each source has exactly one location, or only a note:

| Line | Meaning | Shown as |
|---|---|---|
| `link: https://…` | any https page | an external link |
| `sharepoint: https://….sharepoint.com/…` | a SharePoint file or folder | an external link |
| `r2: review-sources/<period>/…` | a file uploaded on Admin › Review brief | a download through `/api/review-sources/<id>` (editors and admins, audited) |
| `app: import-run:<id>` or `extraction-run:<id>` | a run of the app's own importer or extractor | text; the plan checks it exists |
| `note: …` | no location; for example "queried in DOMO on 16 Nov" | text (the linter warns) |

Only `https` addresses become links. Uploaded files are always downloaded,
never shown inline. Uploads accept only PDF, Office, CSV/text, Markdown and
image files (no HTML, SVG or scripts), up to 25 MB.

### Figures

- `figures: <population>` goes right above each table. The population is a label
  from `list_review_metrics` (`Finance reported`, `Base Business`, `Ex-OTA`,
  `Awayday consolidated`) or a `REPORTING_SCOPE|ENTITY_SCOPE` pair.
- Columns: `Metric`, `Key`, then any of `<Mon>`, `<Mon> budget`, `<Mon> PY`,
  `YTD`, `YTD budget`, `YTD PY`, `TTM`, `As of`, named for the brief's month.
- One figure per cell, with its unit: `$34.8M`, `($17.0M)`, `−$1.2M`, `12.4%`,
  `+0.5 pt`, `3,340`, `3.9x`. Use `—` or leave it blank for none. Goals and
  variances are not figures: goals live on the measure.
- The unit must match the metric's kind (currency, percent, points, count or
  number).

## What applying does

- **Sections in the brief replace those sections.** Sections left out are not
  touched. The source list is replaced only when the brief has `# Sources`.
- **Figures:**
  - A figure equal to the stored one at the precision the brief writes it is
    left alone ("unchanged").
  - A changed figure first written by an earlier brief is revised.
  - A different value from another document is a **conflict**. It is written
    only if the admin accepts it, and the other document's figure is
    superseded, not deleted.
  - Written figures have `sourceCategory` `REVIEW_BRIEF`, `sourceRef`
    `review-brief:<period>`, a content hash, and evidence naming the section,
    line and cited sources. Each write adds a `KpiObservationRevision`.
- **Locks and audit:**
  - Published months are refused.
  - The writes run in one serializable transaction, and an `ImportRun` is
    recorded.
  - Every kind of change is audited: one `ReviewBrief IMPORT` entry, plus
    entries per section, status, source list and figure.
- Applying the same brief twice changes nothing.

## Limits

- Up to 200 KB per brief.
- Up to 12 items per section; a lead up to 200 characters and text up to 2,000.
- Plain text only: HTML is refused, and only the lead may be bold.
