# ADR 0009: CI quality gates and tool choice

- Status: Accepted

## Context

Merging must be impossible without a green pipeline that checks style, lint, build, tests and commit messages, with no access to hosted databases.

## Decision

- **One required job, `quality / required`.** A single status name is easy to mark as required in branch protection; splitting into several jobs would let a renamed or skipped job silently drop out of the rule.
- **Prettier** (format) and **ESLint** (lint) run in `--check`/error mode: they fail instead of rewriting files.
- **Build** is `scripts/build-check.js`, a syntax check of every source file; the project has no compile step, and the Docker image build is a second, real build.
- **Jest** is run separately for unit, integration, e2e, smoke and prototype tests so a failure shows which level broke.
- **Postgres** tests use a service container created per run, so hosted data is never touched.
- **Conventional Commits** are checked by a small in-repo script (`scripts/check-conventional-commit.js`) instead of commitlint: no extra dependency tree, same script used by the Husky hook and by CI (PR title, every PR commit, direct push). Squash/rebase merging keeps `main` messages valid.
- **GitHub Actions** is used because the repository is on GitHub and branch protection can require its checks directly. Alternatives (GitLab CI, Jenkins) need a second system and a separate way to block merges.
- **No SSH, no database credentials in CI.** Deployment uses the Render and Cloudflare APIs (ADR 0007); migrations run in the container (ADR 0008).

## Consequences

Any red step blocks the merge once branch protection is enabled. `scripts/audit-ci.js` proves each gate fails on a deliberate violation. The custom commit checker must be maintained by the team.
