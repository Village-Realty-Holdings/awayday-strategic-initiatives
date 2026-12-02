# Deployment

> **Proposed (2026-12-02, P7).** Every fact here comes from `wrangler.jsonc`,
> `package.json` and the [README](README.md#deploying). Deploying, migrations and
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
  `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `AI_BUDGET_ALERT_TO`.
- **Runtime settings** in the `Setting` table, such as `ai.features` and `plan.draft`,
  don't need a deploy.

## Verify a release

- The deployed commit is the merged one (Workers Builds shows it).
- `npm run db:migrate:status` against that Neon branch shows nothing pending.
- Sign in, open the review, an archived month and an initiative.
- For the step released: the checks its [STATUS.md](STATUS.md) entry names.

## Roll back

- **Code:** redeploy the previous version or revert the PR on `master`. Migrations are
  additive by practice, so code can usually go back without the schema going back. Check
  the migration.
- **Schema:** each release runbook in `docs/` gives its own rollback. There is no general
  one.
- **The plan draft:** set `plan.draft` to anything but `on`; a published version is
  undone by restoring the one before and publishing again
  ([RUNBOOK.md](RUNBOOK.md#the-plan-draft)).
- **Data:** restoring Neon to a point in time is **to be confirmed by engineering**.

## Waiting on engineering

- **The plan draft chain** is local: P3, P4, P5, A-2, P6, B-2, B-3 and P7 are not pushed.
  Its migration (`20261211120000_plan_draft`) is already in production (PR #43), and its
  data steps have not run there. Order and checks: RUNBOOK.
- **`enable_request_signal`** (a Workers compatibility flag) may be needed for Stop to
  reach the server. Not set; unverified.
