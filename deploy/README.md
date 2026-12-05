# Hosting and blue-green deployment

This deployment uses Fly.io for two independent application slots per environment and Cloudflare Workers as the public traffic switch. Staging and production each require a separate managed PostgreSQL database, separate secrets, two Fly apps, and a Worker.

## One-time provisioning

1. Provision a managed PostgreSQL database for staging and a different one for production. Require TLS, backups/PITR, and least-privilege application roles.
2. Create four Fly apps: `task-manager-staging-blue`, `task-manager-staging-green`, `task-manager-production-blue`, and `task-manager-production-green`.
3. Provision Cloudflare Workers named `task-manager-staging-router` and `task-manager-production-router`, using `deploy/cloudflare/worker.js`. Configure `workers.dev` URLs or custom DNS routes.
4. Create GitHub Environments `staging` and `production`. Production must require reviewers. Configure the environment secrets and variables described in `.github/BRANCH_PROTECTION.md`.
5. Make the GHCR package readable by Fly.io. Public package visibility is the simplest option; for a private package, configure Fly registry authentication before the first deployment.
6. Set each Worker secret `ORIGIN_AUTH_TOKEN` to the same long random value used by both Fly slots in that environment. The API rejects direct `/api/*` traffic without this header; `/health` and `/version` remain available for readiness and release verification.
7. Provision one initial healthy slot per environment and configure the corresponding Worker `ACTIVE_ORIGIN` to it. Set `STAGING_ACTIVE_COLOR` and `PROD_ACTIVE_COLOR` to the color actually serving traffic. The deploy script deliberately fails if the active color is missing or unhealthy; it never guesses which slot is live.

## Required GitHub Environment secrets

Each environment needs its own values:

- `FLY_API_TOKEN` — Fly deploy token with access only to the relevant environment's apps.
- `DATABASE_URL` — environment-specific managed PostgreSQL URL.
- `CLOUDFLARE_API_TOKEN` — token permitted to deploy the relevant Worker.
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID.
- `ORIGIN_AUTH_TOKEN` — random origin-authentication token.

Environment variables:

- `staging`: `STAGING_ACTIVE_COLOR=blue|green`.
- `production`: `PROD_ACTIVE_COLOR=blue|green`.

## Deployment flow

1. CI on a PR to `main` runs all quality checks against Node.js 24 and an ephemeral PostgreSQL service. It has no access to staging/production secrets.
2. After a successful CI workflow caused by a push to `main`, CD checks out the exact tested SHA, builds the Docker image, and publishes `ghcr.io/OWNER/REPOSITORY:<commit-sha>`.
3. On the first release, an unset active-color variable invokes the first-slot bootstrap for `blue`. On later releases, the deployment script checks that the currently active slot is healthy, then deploys the candidate to the other color with `DATABASE_URL`, `APP_VERSION=<commit-sha>`, and `ORIGIN_AUTH_TOKEN` supplied as Fly secrets.
4. Candidate startup applies only structural migrations (transactional, checksummed, advisory-lock protected) and verifies the database. The deployment script checks `/health`, then requires `/version.sha` to equal the release SHA.
5. Only after those checks does it deploy the Cloudflare Worker with the candidate origin. The previous slot stays running. If candidate readiness or SHA verification fails, the Worker remains pointed at the old slot.
6. The active-color GitHub Environment variable is updated after the Worker switch. If that update fails, the script restores the previous Worker origin.

Staging is automatic after successful CI on `main`. Production is a manual `workflow_dispatch` and must use a protected production Environment with required reviewers. GitHub Actions does not SSH into a production machine.

## Database operations

Application startup runs **structural migrations only** via `npm run migrate`. Data migrations are separate (`npm run migrate:data`), use the `data_migrations` ledger, and must be scheduled explicitly after confirming expand-contract compatibility. Seed is separate (`npm run seed`) and inserts demo data only when `SEED_DEMO_DATA=true`. Index creation is separate (`npm run db:indexes`) and uses `CREATE INDEX CONCURRENTLY`; it is not part of container startup or a migration transaction.

The `Database operations` workflow can run `data-migrate`, `seed`, or `indexes` manually against the selected GitHub Environment. Production requires its configured approval. Do not run a data migration that removes or changes structures still used by the old application color.

## Rollback

Run the `scripts/rollback.sh` script from an authenticated operator environment with `DEPLOY_ENV`, `CF_ACCOUNT_ID`, `CF_API_TOKEN`, and `GH_TOKEN`, or use an equivalent protected operational runner. It checks that the previous slot passes `/health` and reports a non-empty `/version.sha` before switching the Worker. It then updates the active-color environment variable; if that update fails, it restores the current origin.

Keep both app slots running until the rollback window is over. Rollback is an application traffic switch, not a database down-migration. Database changes must remain backward compatible while both colors may be active.

## Staging URL

The public staging URL is the configured Cloudflare Worker `workers.dev` URL or custom domain. Cloudflare assigns the account subdomain during provisioning; no live URL can be claimed before the Worker is created and deployed.

## First-slot bootstrap

The first deployment has no old slot to preserve. Normally CD invokes this script automatically when the active-color variable is unset. You can also run it manually from an operator workstation after installing/authenticating `flyctl`, `gh`, and Wrangler access. Use an immutable image already published to GHCR and its matching commit SHA:

```bash
export DEPLOY_ENV=staging
export INITIAL_COLOR=blue
export FLY_API_TOKEN='...'
export DATABASE_URL='postgresql://...'
export GHCR_IMAGE='ghcr.io/OWNER/REPOSITORY:FULL_COMMIT_SHA'
export RELEASE_SHA='FULL_COMMIT_SHA'
export CF_API_TOKEN='...'
export CF_ACCOUNT_ID='...'
export ORIGIN_AUTH_TOKEN='LONG_RANDOM_SECRET'
export GH_TOKEN='...'
bash scripts/bootstrap-blue-green.sh
```

Repeat with `DEPLOY_ENV=production`, a different `DATABASE_URL`, environment-specific tokens, and the intended initial color for production. Do not reuse staging credentials. After bootstrap, configure the Cloudflare Worker custom domain or `workers.dev` hostname and verify the public `/health` and `/version` endpoints. Subsequent staging releases are automatic; production releases require the protected manual CD dispatch.

## Database operations (data migrations, seed, indexes)

Run the **Database operations** workflow manually (Actions → Database operations). Inputs: environment, operation, and the full SHA of an image already published by CD. The workflow calls `scripts/run-db-operation.sh`, which starts a one-off Fly machine in the active slot. The machine uses the Fly app's `DATABASE_URL` secret; the GitHub runner never sees it. Create indexes during low traffic: `CREATE INDEX CONCURRENTLY` can take up to an hour on a large table and never blocks the container start.
