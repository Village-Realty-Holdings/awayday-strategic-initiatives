# Architecture

> **Proposed (2026-12-02, P7).** Written from this repository's code, config and
> docs. Anything the repository can't show is marked **to be confirmed by
> engineering**. Local branches are named as such: see [STATUS.md](STATUS.md) for what
> is merged and released.

Contents: [Purpose](#purpose) · [System](#system) · [Modules](#main-modules) ·
[Data model](#data-model) · [The plan draft](#the-plan-draft) ·
[AI](#ai-features-and-their-guards) · [MCP](#mcp) · [Auth](#auth-as-it-exists) ·
[Security and data boundaries](#security-and-data-boundaries) ·
[Glossary](#glossary) · [To be confirmed](#to-be-confirmed-by-engineering)

## Purpose

The app holds Awayday's strategic plan (areas and strategic initiatives, "SIs"), their
owners' monthly updates, the monthly Strategy Review, the KPIs it reports, and the CIM
risk register. People read and edit it in the browser; Claude reads and edits it
through MCP, with the same permissions.

## System

```
Browser ── HTTPS ──► Cloudflare Worker (Next.js 16, OpenNext) ─┬─ HYPERDRIVE ─► Neon Postgres
Claude ─── /api/mcp ─►        │                                └─ ATTACHMENTS ► R2
                              ├─► Anthropic API   (AI features)
                              ├─► Resend          (email)
                              └─► Microsoft Entra (sign-in, when configured)
```

- **Runtime:** Next.js 16 and React 19 on Cloudflare Workers through OpenNext
  (`open-next.config.ts`, `wrangler.jsonc`). One Worker; smart placement near the
  database.
- **Database:** Neon Postgres through the `HYPERDRIVE` binding (direct host, query
  caching off). Prisma 7 with two generated clients: the Worker's
  (`src/generated/prisma`) and the scripts' (`prisma/generated/node`). A Worker socket
  can't be shared between requests, so there is one Prisma client per request
  (`src/lib/prisma.ts`).
- **Files:** the `ATTACHMENTS` R2 bucket (`src/lib/storage.ts`): review source files,
  charter decks, and initiative files from before 2026-10-27 (no upload since).
- **Email:** Resend. **AI:** Anthropic SDK.
- **Delivery:** Workers Builds deploys `master`; every other branch builds a Preview on
  staging bindings. Migrations are applied by hand. See [DEPLOYMENT.md](DEPLOYMENT.md)
  and the environment table in the [README](README.md#environments).

## Main modules

Pages are in `src/app/(app)` (signed in), routes in `src/app/api`, logic in `src/lib`.
Server actions and routes check the person, then call a function in `src/lib` that
checks again where it writes.

| Area | Where |
| --- | --- |
| Strategy Review: the month's data, edits, Markdown, snapshots | `review-data.ts`, `review-edits.ts`, `review-model.ts`, `review-markdown.ts`, `review-snapshots.ts` |
| Review briefs and Resources (ADR 0005 to 0007) | `review-brief*.ts`, `review-resources.ts`, `review-submitted-sources.ts`, `review-field-decisions.ts` |
| KPIs and measures (ADR 0003) | `kpi*.ts`, `measures.ts`, `primary-measure.ts` |
| Initiatives, retirement | `initiatives.ts`, `initiative-edits.ts`, `si-updates.ts`, `retirement.ts` |
| Charter importer (ADR 0004) | `charter-export.ts`, `charter-import-plan.ts` (pure), `charter-import-db.ts` |
| Charter deck review | `pptx.ts`, `deck-charters.ts`, `deck-extraction.ts`, `deck-draft*.ts`, `deck-ai-fill*.ts` |
| Plan draft (ADR 0008) | `plan-draft*.ts`, `plan-baseline.ts`, `plan-versions.ts`, `plan-publish*.ts` |
| Assistants | `assistant-core.ts` (turn loop), `review-chat.ts` (the month's), `assistant-draft*.ts` (the draft's) |
| AI guards | `ai.ts`, `ai-features.ts`, `ai-budget.ts`, `ai-rate-limit.ts`, `ai-telemetry.ts` |
| MCP | `mcp.ts`, `mcp-auth.ts`, `mcp-tool.ts`, `mcp-*-tools.ts`, `mcp-oauth.ts` |
| Auth | `auth.ts`, `session.ts`, `sso.ts`, `roles.ts`, `apps.ts`, `mfa-policy.ts`; `src/proxy.ts` |
| Audit | `audit.ts`; transactional writes add their audit row in the same transaction |

Pure logic and database code are kept apart where there is much of it (`*-plan.ts` or
the plain name, and `*-db.ts`), so the rules are tested without a database.

## Data model

`prisma/schema.prisma`; migrations in `prisma/migrations`.

| Group | Main models |
| --- | --- |
| Plan | `PlanVersion` (a plan, such as FY27), `StrategicArea`, `Initiative` and its tables (`InitiativeRisk`, `InitiativeMilestone`, `InitiativeMeasure`, `InitiativeActionItem`, `InitiativeEltRequest`, `InitiativeUpdate`), `ImportRun` |
| Plan draft | `PlanDraft`, `PlanChange`, `PlanRelease` |
| Charter decks | `DeckExtraction`, `DeckExtractionItem` |
| Monthly review | `ReviewPeriod` and its sections, sources, versions, decisions and `ReviewSnapshot` |
| KPIs | `KpiDefinition`, `KpiMeasureMapping`, `KpiObservation` and its revisions, `KpiOverride` |
| Assistants | `ReviewChatThread`, `ReviewChatMessage`, `ReviewChatSuggestion`, `ReviewChatStagedChange` |
| Risk register | `CimRisk`, `RiskInitiative` |
| People and access | `User`, `Session`, `Account`, `TwoFactor`, `Oauth*`, `Jwks`, `RosterMember` |
| Operations | `AuditLog`, `AiInvocation`, `Setting`, `RateLimit` |

- `ReviewChatThread` belongs to exactly one of a month or a draft. A check constraint
  (`ReviewChatThread_one_context`) holds that. Prisma doesn't model it, so it lives
  only in the migration.
- Values are plain text or structured rows. No HTML, template or script is stored.

## The plan draft

Decisions and alternatives: [ADR 0008](docs/adr/0008-shared-plan-draft.md).
Operating it: [RUNBOOK.md](RUNBOOK.md#the-plan-draft).

```
charter form, pillar form, MCP ─ MANUAL ──┐
deck proposals, accepted ─────── DECK ────┤
staged changes, added ────────── ASSISTANT┼─► PlanChange (ordered, undoable)
restore of a version ─────────── RESTORE ─┘         │ replayed on the base version
                                                    ▼
                                          draft state ── admin publishes ──► charter importer
                                                                               │
                                             PlanRelease n+1 (snapshot) ◄──────┴──► live rows
```

- **Off by default.** The `plan.draft` setting is on only when it is exactly `on`. Off,
  forms and MCP write live and the deck review applies live, as before.
- **Write path:** lock the draft (its `revision`), read it, check rights, value and
  staleness, write the changes and audit rows, commit.
- **Publish path:** serializable; lock the draft; check the person is an admin by their
  own row; recheck the preview's hash; run the importer with the base version as its
  prior; snapshot; mark the changes; move the base.
- **Publish and restore are for admins**, and refused while the setting is off. Everyone
  with app access reads the draft, a first Microsoft sign-in included ([Auth](#auth-as-it-exists)).

## AI features and their guards

| Feature | Who | What it can write |
| --- | --- | --- |
| Review assistant, the month's (Edit Mode) | Admins | Suggestions; with the draft on, staged changes too |
| Draft assistant | Admins, editors, an SI's lead by its linked account | Staged changes |
| Fill gaps with AI (decks) | Admins | Deck proposals with a quote |
| Ask | Everyone with app access, scoped by role | See ADR 0005 to 0007 |
| Charter assists | Editors, admins | Text for the form; nothing is saved by it |
| Draft from a name (new initiative) | Admins | Text for the form |
| Reading a Resource's values | Admins | See ADR 0006, 0007 |

- **The first three never write live or draft values on their own:** a person accepts
  a suggestion, adds a staged change, or accepts a proposal, with their own rights.
- **Switches:** an API key must be set, and the `ai.features` setting must not be `off`
  (Admin › Strategy reference).
- **Limits:** 40 model calls per person per hour (a turn's later rounds count); a
  monthly budget (Admin › AI telemetry; then `AI_MONTHLY_BUDGET_USD`; then a default)
  checked before each call, which is refused once the month's recorded spend reaches it.
  **No cap** when the value in force is `off`, `none`, `0` or can't be read as an amount.
  A check that fails (the database, say) **allows** the call. Email alerts at 80% and
  100%, once each a month, only to recipients set in Admin › AI telemetry or
  `AI_BUDGET_ALERT_TO`; with none, no alert is sent (`ai-budget.ts`).
- **Telemetry** (`AiInvocation`) keeps metadata only, no prompt or answer text.
- **Documents are data.** Text given to the model is escaped inside `<document>` tags;
  tool results name ids and counts in the trace, never content. Output is shown as
  plain text.

## MCP

- `POST /api/mcp` (Streamable HTTP, JSON replies), written by hand because the SDK's
  validator compiles code at run time, which Workers forbid.
- Every write tool calls the function the app itself uses, so permissions, published
  months' locks and the audit log are the same. The tool list is in the
  [README](README.md#connecting-claude-mcp).
- With the draft on, `get_plan_draft` reads it and `update_initiative`'s charter fields
  go into it.

## Auth, as it exists

This section describes; it changes nothing. Engineering owns all of it (AGENTS.md §1).

- **Better Auth**, built once per request (STATUS, incident 2026-11-16): email and
  password with TOTP, magic links, and Microsoft Entra SSO that stays off unless all
  three `MICROSOFT_*` values are set. Password sign-up is off (`disableSignUp`): admins
  create those accounts. **Where Entra is set up (one tenant), a first Microsoft sign-in by
  someone without an account creates one**: role `user`, `appAccess` `initiatives`. With
  `plan.draft` on, they can read the unpublished draft, since everyone with app access
  can (ADR 0008, design decision 3). See [to be confirmed](#to-be-confirmed-by-engineering).
- **`src/proxy.ts`** sends a request without a session cookie to `/login`, except for
  paths starting `/login`, `/api/auth`, `/api/mcp`, `/oauth/`, `/.well-known/`,
  `/_next/static`, `/_next/image` or `/favicon.ico` (a prefix match, so `/loginx` is
  exempt too), and paths that contain `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.webp`,
  `.ico`, `.woff`, `.woff2`, `.ttf` or `.map` anywhere, not only at the end (so
  `/a.png/b` is exempt). The proxy only looks for the cookie; it doesn't check it. Each
  page, action and route therefore checks the session and app access itself
  (`requireApp`, `requireAppEditor`, `requireAdmin`): a layout's check doesn't run for a
  server action, nor for a page requested as already inside its layout
  (`tests/app-entry-guards.test.ts` keeps every page and action to this). The MCP
  endpoint checks its own token.
- **Roles:** `admin`, `editor`, `user`; plus `appAccess` per person. The session is kept
  in a cookie for up to 60 seconds, so its role can be that old; `appAccess` is read from
  the database.
- **Plan draft rights are read from the person's own row** inside each transaction that
  writes the draft, publishes or restores (`loadDraftAccess`). The admin pages and
  actions also check the session's role first. Storing an uploaded deck and discarding
  one go by the session's role alone; comparing a deck with the draft checks the row.
- **MCP** uses OAuth 2.1 with the app as its own authorization server, signed in through
  Entra ([ADR 0001](docs/adr/0001-mcp-oauth-with-entra.md)). Role, ban, app access and
  consent are read on each call.

## Security and data boundaries

- **Stored in** Neon (Postgres) and R2 (files), reached through Cloudflare.
- **Sent to outside services:**
  - **Anthropic:** the text an AI feature works on (the plan and draft, slide text,
    Resource and review text, the person's question or message; for Ask also the
    EBITDA build and portfolio figures; for the draft assistant also the person's
    name), only while AI features are on.
  - **Resend:** the emails the app sends: invitations, sign-in links and budget alerts.
  - **Microsoft Entra:** sign-in, where it is set up.
  - **A person's own Claude**, connected over MCP, gets what that person may read.
- **Staging holds a copy of production data:** Neon `staging` was branched from
  `production` on 2026-11-09 ([README](README.md#environments)). Previews use staging
  bindings only (`wrangler.jsonc`), so they read that copy. Local development uses a
  local database.
- **File routes**, each session checked, always a download, `nosniff`, audited:
  `/api/attachments/<id>` (initiative files stored before 2026-10-27; app access), `/api/review-sources/<id>`
  (review source files; editors and admins) and `/api/decks/<id>` (charter decks;
  admins). Every path under `/api/review-sources/` and `/api/decks/` gets a sandbox CSP
  instead of the app's (`next.config.ts`).
- The other routes get the app's security headers, its CSP included, from
  `next.config.ts`.
- `DEV_AUTH_AS` and `ENABLE_DEV_TESTING` do nothing in a production build.

## Glossary

| Term | Meaning |
| --- | --- |
| **SI** | A strategic initiative (`Initiative`), with a code that never changes |
| **Plan** | A `PlanVersion`, such as FY27. One plan is active |
| **Draft** | The one shared, unpublished working copy of a plan (`PlanDraft`). Not "staging" or "sandbox" |
| **Change** | One field of one SI, area or measure, before and after, in order (`PlanChange`) |
| **Target** | What a change is about: an SI, area or measure, and its field |
| **Batch** | Changes made together; they undo together |
| **Managed fields** | The fields the draft holds: charter fields and tables, area fields, a measure's name and target. Not SI status |
| **Version, release** | What one publish made live, numbered per plan (`PlanRelease`). The plan itself is `PlanVersion` |
| **Baseline** | Version 1: a snapshot of live as it was when the draft began (kind `BASELINE`) |
| **Base version** | The version the draft is built on, its newest |
| **Publish** | An admin making the draft live through the charter importer, as the next version |
| **Restore** | Bringing an earlier version's values back into the draft as changes. Live after the next publish |
| **Drift** | A live value changed outside the draft since its base version. Keep live, or take the draft's |
| **Proposal, deck item** | A difference read from a charter deck, waiting for an admin (`DeckExtractionItem`) |
| **AI-inferred** | A proposal Claude filled in, with a word-for-word quote from the slide |
| **Staged change** | A change the assistant proposed and nobody has added yet (`ReviewChatStagedChange`). Not in the draft |
| **Basis** | What a staged change relies on: the person's request, or a Resource |
| **Resource** | A source document of the review, ranked by priority (ADR 0007) |
| **Importer** | The charter importer (ADR 0004), also used by a publish |

## To be confirmed by engineering

- **Whether a person created by a first Microsoft sign-in should read the unpublished
  draft.** Today they would, once `plan.draft` is on: they get app access with the
  account. Engineering review (AGENTS.md §1).
- **Owners** and contacts for the Worker, Neon, R2, Resend, Entra and the Anthropic
  key. The repository doesn't name them.
- **Backups** and point-in-time recovery for Neon, and any for R2.
- **Monitoring and alerts:** Workers observability is on in `wrangler.jsonc`; what
  watches it isn't here.
- **CI:** this branch has no `.github` directory, so which checks GitHub enforces on
  `master` can't be seen here.
- **Whether a client's abort reaches the Worker** without the `enable_request_signal`
  compatibility flag (RUNBOOK).
- **Data retention** for audit rows, AI telemetry, assistant threads and draft changes.
