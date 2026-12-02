# ADR 0007 — Resources, priority, and the review assistant

Status: proposed; implemented and merged to `master` in PR #39 (2026-12-01). Builds on ADR 0006 (submitted sources and per-field decisions); replaces its My Sources page,
its first-file auto-fill and its Sources panel.

## Context

Angel asked (2026-12-01) that admins rank the data sources once and let that ranking choose values, and that an AI chat in Edit Mode
guide them through building the monthly Strategy Review, with a back and forth to tweak it.

## Decision

- **Resources** (`/resources`, admins, sidebar) replace `/my-sources` (redirected). A resource is month-independent; each version belongs to a
  month (`ReviewSourceVersion.periodId`). Files are stored once: SHA-256 of the bytes is checked in the browser before upload, again on the
  server, and under a unique index (`fileHash`); a duplicate returns the existing version. Charter decks moved to Admin › Charter decks; sent
  briefs to Admin › Review brief. Migration `20261206120000_review_resources`.
- **One priority list** (`ReviewSubmittedSource.priority`; SI App's rank is the setting `review.siAppPriority`). For each field, priority's
  pick is the highest-ranked source that states a value. **Accept all from priority** decides the fields with no decision; decided fields a newer
  source disagrees with are listed for the admin instead (never overwritten in bulk). The first-file auto-fill is gone.
- **Review assistant** (Edit Mode, admins, only when AI is on): the AI button in the review's header or the Edit Mode bar, or a section's Suggest button, opens a private thread per admin per month
  (`ReviewChatThread`, `ReviewChatMessage`; migration `20261207120000_review_chat`). It opens on the month's checklist (sources → values read →
  priority → exceptions → narrative → details → publish), computed from app data. Each turn Claude gets the review as Markdown, the checklist,
  the Resources list and open suggestions; tools read a resource's Markdown (as an untrusted `<document>`), another month's review, or the fields.
- **The assistant only suggests.** `suggest_changes` takes a review brief with only the changes; it is linted and stored as a version of the
  admin's hidden `chat` resource. `suggest_from_resources` proposes a Resource version's value (not SI App). Each changed field becomes a
  `ReviewChatSuggestion` shown over its review section (before → after, reason, basis) with Accept/Reject. Accepting goes through the same
  field writer as Resources (published-month lock, revisions, audit); a newer suggestion for a field marks the open one stale.
- **Route** `POST /api/review-chat/[period]` streams server-sent events. Guards: app entitlement, same Origin (refusals audited), admin, AI on,
  40 AI calls an hour per user (shared limit, `ai-rate-limit.ts`, charged per model call: the route charges a turn's first round and the turn
  loop each later one; reading a Resource's values charges each call too), message size; at most 6 tool rounds a turn; the client's Stop aborts
  the model call. The monthly AI budget guard and telemetry apply (cache tokens are counted as input, which overstates cost).
- **Turn loop** (`assistant-core.ts`, PR B-1): only a turn's final answer is saved (a preamble before tool calls shows as a step); each reply
  saves a tool trace of metadata only (tool, ids, counts; never document or user text), replayed with it as a `[tools: …]` line, and trace
  look-alikes are stripped from the model's text. `read_resource` reads 120,000 characters at a time from an `offset` and says where it cut.
  The conversation so far carries a cache breakpoint each round.

## Consequences

- Text from Claude and documents is shown as plain text only; nothing is rendered as HTML, and no template or script is stored.
- SI App's automatic figures can't be a chat suggestion (a suggestion needs a version); they are accepted through priority or Resources.
- Files stored before this change have no `fileHash`, so a re-upload of one of them is stored once more.
- The Sources panel is removed; the Resources page holds its gallery, focus and details.
