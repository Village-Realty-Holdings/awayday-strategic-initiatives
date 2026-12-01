// The review brief format, as the MCP tool get_review_brief_format returns it to
// Claude. Keep in step with docs/review-brief-format.md and lintReviewBrief.

export const REVIEW_BRIEF_GUIDE = `# Review brief format

A review brief is one Markdown file per month. Plain text only: no HTML.
To send it into the app (instead of making an artifact), call send_review_brief:
it lints the brief, keeps its sources on Admin › Review brief and compares it with the
review; compare_review_brief returns that comparison. Sending changes nothing on
the review. To change the review, an admin previews it with preview_review_brief
and applies it with apply_review_brief and the planHash the preview returned.

## The simplest brief that lints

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

That is all that is required: a period, sources (one line each, the link after
the title), and sections of plain items. The first sentence of an item is its
lead. Everything below is optional.

## Full layout

---
period: 2026-10            (required, YYYY-MM)
prepared_by: Strategy      (optional)
data_as_of: 2026-11-16     (optional, YYYY-MM-DD)
meeting_date: 2026-11-18   (optional, YYYY-MM-DD)
---

# Sources
- [S1] Title of the source https://…              (one line: the location after the title)
- [S2] Title of the source                         (or fields on indented lines:)
  sharepoint: https://<tenant>.sharepoint.com/...   link: https://…  any https page
  retrieved: 2026-11-16                             sharepoint: https://….sharepoint.com/…
  covers: P&L, KPIs, bridge                         r2: review-sources/…  (a file uploaded on Admin › Review brief)
                                                    app: import-run:<id> | extraction-run:<id>
                                                    note: free text, when there is no location
  A title alone is fine too: it is kept as a source with no location (a warning).

# Reading                  how to read the month
# Summary
# Financials               the bridge commentary
# Pillar <AREA CODE>       e.g. # Pillar M&A
# Enabler <AREA CODE>      e.g. # Enabler GUEST
# Data notes

Under any section heading, in this order:
status: Ahead · CAC off track    (pillars only; starts with Ahead, On track, On goal or Behind; or "calculated")
sources: S1, S3                  (the sources behind this section)
figures: Finance reported        (the population of the table below; see list_review_metrics)
| Metric | Key | Oct | Oct budget | Oct PY | YTD | YTD budget | YTD PY | TTM | As of |
|---|---|---|---|---|---|---|---|---|---|
| Acquired EBITDA closed | FY27:M&A | $0.3M | — | — | $34.8M | — | — | — | — |
- **Bold lead.** The rest of the so-what. {tone: positive|warning|negative|neutral}
  (or no bold: the first sentence is the lead; the tone is optional)
  An indented line continues the item above.

## Rules
- Sections in the brief replace those sections; sections left out are not touched.
- Figure columns: only the ones you need, named for the brief's month. One figure per
  cell with its unit: $34.8M, −$1.2M, 12.4%, +0.5 pt, 3,340, 9.0x. "—" or blank = none.
  Goals and variances are not figures (goals live on the measure).
- Keys come from list_review_metrics, exactly as given (e.g. FY27:M&A, user_review:cash_cac). A figure equal to the stored one at the
  precision you write it is left alone. A different value from another document is
  a conflict: it is written only if you pass its id in accept, and the old figure
  is kept as history.
- Up to 12 items per section; lead up to 200 characters, text up to 2,000.
- Published months cannot be changed. Only admins can preview and apply.
`;
