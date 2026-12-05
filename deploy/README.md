# Deployment (Render + Cloudflare Worker)

Each environment (`staging`, `production`) has two Render web services, `task-manager-<env>-blue` and `task-manager-<env>-green`, created from the immutable GHCR image `ghcr.io/<owner>/<repo>:<commit-sha>`. A Cloudflare Worker (`task-manager-<env>-router`) is the only public entry point and forwards to the active slot. A new version never receives traffic until it is healthy and reports the exact release SHA; until then the old slot keeps serving.

## One-time setup

1. Create a Neon (or other managed PostgreSQL) database for staging and copy the **direct** (non-pooled) connection string with `sslmode=require`.
2. Create a Render account, open Account Settings → API Keys, and create `RENDER_API_KEY`. Get your owner id: `Invoke-RestMethod https://api.render.com/v1/owners -Headers @{Authorization="Bearer <key>"}` and use the `owner.id` (`usr-...`) as `RENDER_OWNER_ID`.
3. Create a Cloudflare account, pick a `workers.dev` subdomain, and create an API token from the **Edit Cloudflare Workers** template (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`).
4. Add the GitHub Environment secrets listed in `.github/BRANCH_PROTECTION.md`.
5. After the first CD run publishes the image, make the GHCR package public.

## What CD does (`scripts/deploy-blue-green.sh`)

1. If `STAGING_ACTIVE_COLOR` is unset, bootstrap the `blue` service, wait for `/health`, verify `/version.sha`, create the Worker, and store the color.
2. Otherwise check the active slot is healthy, deploy the inactive slot via the Render API, wait for `/health` (up to ~10 minutes: free instances start slowly), verify `/version.sha`, and only then switch the Worker origin and store the new active color. Any failure leaves traffic on the old slot.

Rollback: `scripts/rollback.sh` validates the previous slot (`/health`, `/version`) and switches the Worker back.

## Database operations (data migrations, seed, indexes)

Structural migrations run automatically when the container starts and are identical on staging and production. Data migrations, seed and index creation are separate and are run by an operator from a trusted machine, never from GitHub Actions:

```powershell
$env:DATABASE_URL = "<direct connection string>"
npm run migrate:data
npm run db:indexes      # CREATE INDEX CONCURRENTLY; can take up to an hour on a large database
$env:SEED_DEMO_DATA = "true"; npm run seed
Remove-Item Env:DATABASE_URL
```

Run `db:indexes` during low traffic; it never blocks container start.
