# Quality Checks

## Before Commit

- [ ] Review changed files.
- [ ] Run `npm run format:check`.
- [ ] Run `npm run lint`.
- [ ] Run `npm run build`.
- [ ] Run unit, integration, E2E, smoke, and prototype test suites.
- [ ] Run `npm run check`.
- [ ] For PostgreSQL changes, run `npm run test:postgres` against a disposable PostgreSQL database.
- [ ] Run `bash -n scripts/*.sh` for deployment scripts.
- [ ] Confirm that no local database or secret files are staged.

The Husky pre-commit hook runs `npm run check` and blocks the commit if the command fails.

## Before Push

- [ ] Confirm the current branch is correct.
- [ ] Run `npm run check`.
- [ ] For PostgreSQL changes, run `npm run test:postgres` against a disposable PostgreSQL database.
- [ ] Run `bash -n scripts/*.sh` for deployment scripts.
- [ ] Review the staged diff.
- [ ] Confirm that the commit contains only intended changes.

The Husky pre-push hook runs `npm run check` and blocks the push if the command fails.

## Pull Request

- [ ] The feature branch is pushed to GitHub.
- [ ] The Pull Request describes the changes.
- [ ] GitHub Actions CI passes, including PostgreSQL structural/data migration, seed, concurrent-index and endpoint smoke checks.
- [ ] Blue-green deployment tests verify candidate health/SHA gating and rollback target validation.
- [ ] GitHub Environment database operations are run only as explicit approved operations.
- [ ] All PR commit messages and the PR title use Conventional Commits.
- [ ] `main` requires the `quality / required` status check and pull requests.
- [ ] The specification and implementation are consistent.
- [ ] The Pull Request is reviewed before merging.
