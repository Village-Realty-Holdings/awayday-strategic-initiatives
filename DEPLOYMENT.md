# Deployment

> **Proposed (2026-12-02, P7).** Every fact here comes from `wrangler.jsonc`,
> `package.json`, the [README](README.md#deploying), the migrations and the code. Deploying, migrations and
> production settings are **engineering's** (AGENTS.md §1, §3). What the repository
> can't show is marked **to be confirmed by engineering**.

## How a release happens

1. A PR into `master`, reviewed, with its checks green.
2. **If it changes the schema:** apply the migration to the Neon branch first, against
   the direct URL, with approval:

   ```bash
   DIRECT_URL=postgresql://… npm run db:migrate:status
   DIRECT_URL=postgresql://… npm run db:migrate:deploy
   ```

3. Merge. **Workers Builds** deploys `master`: build
   `npm ci && npx opennextjs-cloudflare build`, deploy
   `npx opennextjs-cloudflare deploy`.
4. **Verify** (below) before saying it is live. A merged PR is not yet a deployed one.

Every other branch builds a **Preview** with staging bindings only. Apply a migration to
Neon `staging` before pushing a schema change to the `staging` branch. The environment
table is in the [README](README.md#environments).

## Configuration

- **Bindings and plain vars:** `wrangler.jsonc` (`HYPERDRIVE`, `ATTACHMENTS`,
  `APP_URL`, `BETTER_AUTH_URL`, `EMAIL_FROM`, `ANTHROPIC_MODEL`,
  `AI_MONTHLY_BUDGET_USD`). Previews restate every one.
- **Secrets** (`npx wrangler secret put <NAME>`): `BETTER_AUTH_SECRET`,
  `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `AI_BUDGET_ALERT_TO`. Microsoft sign-in and
  connecting Claude also need `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` and
  `MICROSOFT_TENANT_ID` (all three, or sign-in stays off: `src/lib/sso.ts`); where
  production holds them is to be confirmed by engineering.
- **Runtime settings** in the `Setting` table, such as `ai.features` and `plan.draft`,
  don't need a deploy.

## Verify a release

- The deployed commit is the merged one (Workers Builds shows it).
- `npm run db:migrate:status` against that Neon branch shows nothing pending.
- Sign in, open the review, an archived month and an initiative.
- For the step released: the checks its [STATUS.md](STATUS.md) entry names.

## Roll back

- **Code:** redeploy the previous version or revert the PR on `master`. Not every
  migration is additive: `20261103180000`, `20261205120000` and `20261206120000` drop
  columns (the first also retypes columns and drops enums). For this chain, only
  `20261211120000_plan_draft` was checked as additive (new tables, nullable or defaulted
  columns, one `NOT NULL` dropped, constraints and indexes on them). Taking code back
  past a migration that isn't additive needs **engineering's check**.
- **Schema:** each release runbook in `docs/` gives its own rollback. There is no general
  one.
- **The plan draft, in this order:** (1) while `plan.draft` is **still on**, undo a
  published version by restoring the one before and publishing again; (2) then set
  `plan.draft` to anything but `on`. The other way round fails: with the setting off,
  restore and publish answer "The plan draft is switched off." Live edits made after
  it is off are drift for the next publish
  ([RUNBOOK.md](RUNBOOK.md#the-plan-draft)).
- **Data:** restoring Neon to a point in time is **to be confirmed by engineering**.

## Waiting on engineering

- **The plan draft chain** (P3, P4, P5, A-2, P6, B-2, B-3, P7) was pushed to `master` on 2026-12-02 without a PR.
  Its migration (`20261211120000_plan_draft`) is already in production (PR #43), and its
  data steps have not run there. Order and checks: RUNBOOK.
- **`enable_request_signal`** (a Workers compatibility flag) may be needed for Stop to
  reach the server. Not set; unverified.
