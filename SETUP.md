# Setup

> **Proposed (2026-12-02, P7).** Every fact here comes from `package.json`, `.nvmrc`,
> `compose.yaml`, `.env.example` and the [README](README.md#local-development), which
> has the detail on sign-in, database scripts and MCP.

## Needs

- **Node 24** (`.nvmrc`) and **npm 11.19.0** (`packageManager` in `package.json`).
- **Docker**, for local Postgres 18 (`compose.yaml`, port 5432).

## First run

```bash
npm install                  # also generates both Prisma clients
docker compose up -d         # Postgres on localhost:5432
cp .env.example .env         # then fill it in; never commit it
npm run db:migrate:deploy    # writes to the database .env names: check it is the local one
npm run db:seed:admin        # needs ADMIN_EMAIL (and ADMIN_NAME); prints a temporary password
npm run dev                  # http://localhost:3000
```

- **Required in `.env`:** `DIRECT_URL`, `DATABASE_URL`,
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`, `BETTER_AUTH_SECRET`
  (`openssl rand -base64 32`), `BETTER_AUTH_URL`, `APP_URL`.
- **Optional:** Entra, Resend and Anthropic values (each feature is off without them),
  `DEV_AUTH_AS` (skip sign-in, never in a production build) and `ENABLE_DEV_TESTING`
  (the local testing tool; local database only).
- Use a **local** database. Never point `.env` at Neon; for a script against Neon pass
  the variable that script reads on the command line (README, Login migration: `DIRECT_URL`
  or `DATABASE_URL`, depending on the script), with approval.

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

- Tests named `*.pg.test.ts` need a database and skip without one. They create and
  delete rows, so give them a **disposable** Postgres database with the migrations
  applied:

  ```bash
  docker run -d --rm --name si-plan-draft-test -e POSTGRES_USER=t -e POSTGRES_PASSWORD=t -e POSTGRES_DB=t -p 56051:5432 postgres:18-alpine
  DIRECT_URL=postgresql://t:t@localhost:56051/t npx prisma migrate deploy
  PLAN_DRAFT_TEST_DATABASE_URL=postgresql://t:t@localhost:56051/t npm test
  ```

- The worker bundle: `npm run preview` (workerd on :8787; secrets in `.dev.vars`, see
  `.dev.vars.example`).

## Change the bindings

After editing `wrangler.jsonc` (engineering), run `npm run cf-typegen`.
