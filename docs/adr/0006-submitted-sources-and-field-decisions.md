# ADR 0006 — Submitted sources with versions, and per-field decisions (My Sources)

Status: proposed; implemented and merged to `master` in PR #39 (2026-12-01). Supersedes nothing; builds on ADR 0005 (review brief).

## Context

My Sources listed only the brief's references (S1…), most of them notes with no file. Angel asked (2026-11-30) that:
My Sources holds the sources users submit themselves, over MCP or the page; each keeps its original file, a Markdown copy and a screenshot;
re-running a source keeps earlier versions; nothing from a source is written to the review until someone chooses it, per field, picking one
source when several disagree; and the whole review can be read and downloaded as Markdown, with a diff against each source.

## Decision

- **Model** (additive migration `20261204120000_submitted_sources`): `ReviewSubmittedSource` (one per document and month),
  `ReviewSourceVersion` (v1, v2…; never overwritten), `ReviewFieldDecision` (latest chosen version per field; history in audit and observations).
- **Files**: the original and the PNG screenshot go to R2 as `ReviewSourceFile` rows and are only downloaded (attachment, nosniff, sandbox CSP
  for `/api/review-sources/*` and `/api/decks/*`). HTML is stored as `application/octet-stream` and never rendered.
- **Markdown** is kept as plain text in the database (not HTML, not a template). The server converts HTML and PowerPoint itself in plain
  TypeScript that runs on the Worker (scripts, styles, frames, SVG and forms dropped; markup in text escaped; https links only). PDF, Excel and
  Word need the sender's Markdown. Shown as preformatted text only.
- **Values** a source states are a review brief (ADR 0005 format), linted against the app's data on submit.
- **Fields**: `detail:*`, `section:<scope>` (so-whats), `status:<area>`, `figure:<fact id>`. A field's candidates are the latest version of each
  source. States: waiting, conflict (sources disagree, or a source submitted after the decision says something else), decided.
- **Deciding** (admins only) writes through the brief writer (`writeBriefPlan`, extracted from `applyReviewBrief`): serializable transaction,
  observations with revisions (a replaced figure is superseded, not deleted), ImportRun, audit. The document is the source version
  (`sourceDocumentId = review-source:<versionId>`), so a value's provenance links to the file. A decision never rewrites the month's
  references or citations.
- **Access**: submitting and deciding are admin-only; over MCP the "send briefs" switch must also be on. Viewing is for editors and admins.
- **MCP**: `send_review_source` (base64 file ≤ 25 MB, PNG ≤ 5 MB, Markdown ≤ 2 MB, values). The MCP endpoint refuses bodies over 48 MB.

## Defaults (confirmed by Angel 2026-12-01)

Implemented: single-source fields are never decided by themselves; Resources' banner has *Accept all single-source values* (`singleSourceProposals`, `acceptSingleSourceAction`, inline confirmation) next to *Accept all from priority*; a field's dialog row shows the stored value marked "stored, no source chosen yet"; deciding stays admin-only; editors and admins see a measure value's source on hover on the review (`measureValueTitle`), other roles see only its basis.


1. A field with one source still waits for a click ("Use this"); a bulk "Accept all single-source values" exists.
2. "Empty" means not yet chosen; the stored value stays visible next to the candidates.
3. Deciding is admin-only, like uploads.
4. Provenance on hover is visible to everyone who can open My Sources (editors and admins).

## Consequences

- Screenshots come from the sender; locally they were made with headless Chrome (JavaScript off, temporary profile, no network).
- The Markdown diff of the review against an HTML source is long by nature (different layouts); the field view is the decision tool.
- Deciding the same value again records the decision and writes nothing.

## Addendum (2026-12-01): the Sources panel in Edit Mode

Admins in Edit Mode on the Strategy Review get a **Sources** button (in the Edit Mode bar) that opens a side panel:

- **Gallery**: the month's submitted sources as cards (screenshot, title, newest version, file).
- **Source focus**: clicking a card lists every field that source states, in three groups (`sourceFocus` in `review-fields.ts`):
  *uses another value* (the review shows something different; it can be switched), *uses this source* (an admin chose this
  version), and *same value as the review* (agrees with what the review shows, from elsewhere). Fields the source doesn't state
  are not listed. The review sections it feeds are marked on the page (`data-review-scope` on each section; the mark is a
  CSS ring and badge with counts), and clicking a field scrolls to its section.
- **Switch**: "Use this source" (one field) and "Use this source for all N different values" (with an inline confirmation) call
  the same admin decision as My Sources (`decideFields`), so the old value is kept as a revision and the version is the provenance.
  Same-value fields can be credited to the source one by one. A published month refuses.
- Marking is per section, not per figure: the review's figure cards do not carry observation ids today.
- Server actions `loadSourcePanelAction` / `switchToSourceAction` require an admin session; values are shown as text.

## Addendum 2 (2026-12-01): importing from the panel, SI App, Claude reads the values

Angel's answers on the Sources panel, implemented locally:

- **One-step import (admins only)**: drop or browse a file in the panel. The type is read from the content (`%PDF-` → PDF,
  `<!doctype html` / `<html` → HTML; an Office extension must be a zip), then the name. The app makes the Markdown (HTML,
  PowerPoint, PDF via `unpdf` text extraction, Markdown, CSV, text). Excel and Word still need Markdown from the sender (MCP).
  A file with the same name as one of the month's sources becomes its next version.
- **Screenshots removed** everywhere (upload, MCP `send_review_source`, pages, schema: `screenshotFileId` dropped by migration
  `20261205120000_source_values_import`). Cards show a file-type badge instead.
- **Claude reads the values** (`readSourceValues`, `POST /api/review-sources/versions/[id]/values`): the version's Markdown goes to
  the in-app model as data inside `<document>` tags with the brief guide and the metric catalog (keys only, no stored values). The
  reply must be a review brief that lints (one repair round). It is stored on the version (`valuesFrom = claude`, `valuesAt`);
  a failure is stored as `valuesError`. Needs AI on and a key; admins only; the route checks the Origin. Nothing on the review
  changes here.
- **First file auto-accepts**: when the month has exactly one submitted source, the fields the review has no value for, that only
  this version states, are decided for it at once (`emptyFieldsFrom`). Fields with a value, a decision or another candidate
  (SI App included) still wait for a click.
- **SI App** is a source: the automatic imports (approved KPI observations not written by a brief) are a candidate for every figure,
  listed first. Choosing it re-approves the automatic observation (the brief's revision is superseded, kept as history) and records
  the decision with no version (`versionId` is now nullable).
- **Source dialog** (pencil on a card): *Values used* (the same three groups and switches), *Contents* (the Markdown as plain
  text; for SI App the documents it imported), *File* (rename, read values with Claude, upload a new version, versions with
  downloads).
- **Default**: a newer automatic load that disagrees with a decided field reopens it as a conflict.
