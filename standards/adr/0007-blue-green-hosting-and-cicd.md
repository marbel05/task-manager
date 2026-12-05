# ADR 0007: GitHub Actions, GHCR and blue-green hosting

- Status: Accepted

## Context

The service must deploy automatically after a successful merge to `main`, expose a public staging environment, identify the deployed commit, and preserve the currently serving release if a candidate fails. A shared SQLite file is not a safe persistence boundary for independently running application containers.

## Decision

- GitHub Actions is the CI/CD orchestrator. CI is required on pull requests to `main`; CD is triggered by a successful completion of the CI workflow on `main`.
- Docker images are published to GitHub Container Registry with immutable commit-SHA tags.
- Fly.io hosts two independent application slots per environment (`blue` and `green`). Each slot connects to the environment's managed PostgreSQL database.
- Cloudflare Worker is the public traffic switch. The candidate slot runs structural migrations only, must pass `/health`, and must return the exact release SHA from `/version` before the Worker origin is changed. Data migrations, seed, and concurrent index creation are separate protected operations (ADR 0008).
- The previous slot remains running for rollback. If candidate startup, readiness, version verification, Worker deployment, or active-color persistence fails, the previous origin remains or is restored.
- The Worker sends a shared origin-authentication token; the application rejects direct API traffic without it. Health and version probes remain public for platform checks.
- Staging deploys after successful CI on `main`; production deploys only through a protected manual workflow dispatch.
- GitHub branch protection, environment approvals, credentials, and platform provisioning remain explicit owner setup tasks.

## Consequences

The deployment uses two Fly apps and one Worker per environment and incurs the cost of keeping the inactive color available for rollback. CI does not receive hosted database credentials. The CD deployment workflow passes the database URL to Fly as an application secret without opening a database connection. A separate manually dispatched, environment-protected database-operations workflow does not connect to the database either: it starts a one-off Fly machine from the published image, and that machine reads the database URL from Fly secrets (`scripts/run-db-operation.sh`). No workflow uses SSH to restart a production machine. Database changes must use expand-contract so both running colors remain compatible. The inactive slot is never selected until readiness and SHA verification succeed; rollback validates the previous slot before switching traffic. Staging is public through the Cloudflare Worker URL after provisioning.
