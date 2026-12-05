# GitHub repository and environment configuration

These settings must be enabled by a repository administrator. A workflow file cannot enforce branch protection by itself.

## Protect `main`

Open **Settings → Rules → Rulesets → New ruleset → New branch ruleset** (or **Settings → Branches → Add classic branch protection rule**) and target the branch `main`.

Enable:

1. **Require a pull request before merging**.
2. In **Settings → General → Pull Requests**, disable merge commits and allow squash and/or rebase merges. This keeps commits on `main` compatible with the Conventional Commit check (GitHub merge-commit subjects are not Conventional Commits).
3. **Require status checks to pass before merging** and select the exact check `quality / required` after the CI workflow has completed at least once.
4. **Require branches to be up to date before merging** (strict status checks).
5. **Block force pushes**.
6. **Restrict deletions** / do not allow branch deletion.
7. Do not grant routine maintainers or GitHub Apps a bypass that skips required checks.
8. Optionally require conversation resolution and a minimum approval count.

The CI job name is `quality / required`. It runs on every pull request targeting `main` and every push to `main`. Conventional Commit validation is part of this same required job.

Until the ruleset/branch-protection rule is saved and active in GitHub Settings, merges are not technically blocked by this repository configuration.

## GitHub Environments

Create two environments under **Settings → Environments**:

- `staging` — automatic deployment after a successful CI run for a push to `main`.
- `production` — manual deployment only; configure required reviewers and prevent self-review if the repository plan supports it.

Create the following **secrets separately in each environment**. Do not reuse the staging database URL or deploy token in production.

| Secret                  | Purpose                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RENDER_API_KEY`        | Render API key (Account Settings → API Keys)                                                                                                                          |
| `RENDER_OWNER_ID`       | Render owner id (`usr-...`)                                                                                                                                           |
| `DATABASE_URL`          | TLS PostgreSQL connection string for that environment only                                                                                                            |
| `CLOUDFLARE_API_TOKEN`  | Cloudflare token allowed to deploy the corresponding Worker                                                                                                           |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account identifier                                                                                                                                         |
| `ORIGIN_AUTH_TOKEN`     | Long random value shared by that environment's Worker and Render services                                                                                             |
| `VARIABLES_TOKEN`       | Fine-grained PAT (this repository only; Variables: read/write, Actions variables) so CD can store the active color; `GITHUB_TOKEN` cannot write environment variables |

Create these **environment variables**:

- `STAGING_ACTIVE_COLOR` in `staging`.
- `PROD_ACTIVE_COLOR` in `production`.

For a brand-new environment, leave the active-color variable unset: the first successful CD deployment bootstraps the `blue` slot, verifies it, creates the Worker route, and stores the active color. If an environment already has a live slot, set the variable to `blue` or `green` matching the slot actually serving traffic. The deployment script never guesses when a value is present but invalid, and it refuses to replace an unhealthy active slot.

## GHCR and hosting prerequisites

1. Enable GitHub Actions for the repository. CD uses its short-lived `GITHUB_TOKEN` with `packages: write`; CI has no package-write permission.
2. Render services `task-manager-staging-blue` and `task-manager-staging-green` (and the production pair) are created by the deploy script from the GHCR image; only `RENDER_API_KEY` and `RENDER_OWNER_ID` (the `usr-...` id from `GET /v1/owners`) are needed beforehand.
3. Provision two independent managed PostgreSQL databases: one for staging and one for production. Require TLS, backups/PITR, and least-privilege application roles.
4. Provision Cloudflare Workers named `task-manager-staging-router` and `task-manager-production-router`, using `deploy/cloudflare/worker.js`. Configure public `workers.dev` URLs or custom DNS routes.
5. Make the GHCR package public so Render can pull it without registry credentials.
6. Configure the Worker secret `ORIGIN_AUTH_TOKEN` and the matching Render environment variable. The deployment script updates both from the protected environment.
7. Initialize each active-color environment variable only after the corresponding initial slot and Worker origin are healthy.

CI uses only its ephemeral PostgreSQL service container and does not receive GitHub Environment secrets, staging/production database URLs, Render keys, or Cloudflare tokens. CD passes the environment's database URL to Render as a service environment variable; the GitHub runner does not connect to PostgreSQL.
