# ADR 0004: Dependency Injection, Lifecycle and Request Context

- Status: Accepted

## Context

The application needs replaceable dependencies, deterministic startup/shutdown, and request correlation without passing context fields through every function.

## Decision

Factories receive dependencies explicitly. `src/container.js` is the composition root (`db -> repository -> service -> controller -> app`). No DI framework is needed for the small object graph.

`startServer()` opens the database, applies schema setup, verifies `SELECT 1`, creates the app and only then listens. Startup failure closes the DB and prevents a partially initialized server. Shutdown stops accepting work, waits for active requests and closes the DB.

The root request-context middleware creates:

- `requestId`: valid `X-Request-Id` or generated UUID;
- `businessProcessId`: valid `X-Business-Process-Id` or requestId;
- `userId`: trusted `req.authenticatedUser.id` or an injected trusted `resolveUserId` callback, otherwise `system`.

`X-User-Id` is never trusted. Full authentication is out of scope. An upstream integration must set `req.authenticatedUser` before the root middleware or inject a trusted resolver. The request context is stored in `AsyncLocalStorage`; the logger reads it automatically. The JSON parser, finish callbacks and error handler restore the context from `req.context` where required.

Startup/shutdown logs run inside system contexts with their own businessProcessIds.

## Alternatives Considered

- **Global module singletons:** rejected because they hide dependencies and complicate tests.
- **DI framework:** rejected as unnecessary for the small composition graph.
- **Manual context parameters:** rejected because it pollutes every function signature.
- **Trust X-User-Id:** rejected because an arbitrary caller could spoof identity.

## Consequences

- Components are replaceable and independently testable.
- Log correlation is automatic across layers and concurrent requests.
- Context is implicit; async middleware that crosses stream/callback boundaries must restore it.
- Anonymous requests share `userId=system`, including the idempotency-key scope, until trusted identity is integrated.
