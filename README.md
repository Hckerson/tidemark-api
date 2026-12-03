# Tidemark

API

*The backend the Tidemark platform is built on.*

A layered NestJS + Prisma + PostgreSQL + Redis API that publishes its contract as `openapi.json`. The paired frontend, `../frontend`, generates its Zod schemas and typed routes from that file.

**Status: in early development.** Accounts, auth and session recovery are built. The workspace model (workspaces, memberships, invitations, ownership transfers, audit events) is in the schema with its role permissions, but it has no routes yet. The attribution and budget domain is not built.

## What's in place

- **Layered architecture:** controller → service → repository → Prisma, with guards, decorators and auth types shared from `src/common/security` and one-way module imports enforced by ESLint.
- **Auth:** `POST /api/auth/register` and `POST /api/auth/login` issue RS256-signed JWTs (Passport JWT strategy). Only the API holds the private key; a frontend gets the public key and can verify tokens but not mint them. Auth routes are rate-limited to 10 requests per minute.
- **Sessions:** `POST /api/auth/refresh` swaps the calling token for a fresh one and revokes the old one; `POST /api/auth/logout` revokes the calling token and `POST /api/auth/logout-all` ends every session of the caller. Revoked token IDs are held in the cache until they would have expired.
- **Recovery:** password reset (`POST /api/auth/password-reset`, `GET` and `POST /api/auth/password-reset/:token`) and email verification (`POST /api/auth/verify-email/resend`, `POST /api/auth/verify-email/:token`) run on single-use tokens. Mail goes through a `Mailer` port; the dev mailer logs each message, and in production it drops the message with a warning until a provider is wired.
- **Roles:** `ADMIN`, `SUPPORT` and `USER` platform roles with a `RolesGuard`; account status (`ACTIVE`, `PENDING`, `SUSPENDED`) on the user model. Workspace roles and their permissions live in `src/modules/core/workspaces/permissions.ts`.
- **Users:** CRUD on `/api/users` with pagination (`limit`/`offset`), UUID param validation and `GET /api/users/me`. Listing, creating and deleting users is admin-only. Passwords are hashed with bcrypt (72-byte cap).
- **Stats:** admin-only `GET /api/stats/users/total` and `GET /api/stats/users/series`, cached in Redis with versioned invalidation on user writes.
- **Workspaces:** workspaces, memberships with Owner, Admin, Editor and Viewer roles, single-use invitations and ownership transfer under `/api/workspaces`, scoped by `WorkspaceGuard`.
- **Audit:** an append-only `AuditEvent` table (a database trigger refuses updates and deletes) written through `AuditService`, readable per workspace at `GET /api/workspaces/:slug/audit-events`.
- **Published OpenAPI contract:** DTOs are the source of validation and of `openapi.json`, which is committed and checked in CI (`pnpm openapi:check`). Every response uses one envelope, `{ statusCode, message, data, timestamp }`, and every error uses `{ statusCode, message, error, timestamp }`.
- **Config validation:** environment variables are parsed with Zod at startup; the app refuses to boot on invalid config.
- **Rate limiting and caching:** global throttling backed by Redis (atomic Lua increment), with in-memory fallbacks when `REDIS_URL` is unset.
- **Observability:** `X-Request-ID` on every response, structured Pino logs, Prometheus metrics and a live readiness check on a separate admin port, and OpenTelemetry traces (HTTP, Express, `pg`) exported over OTLP. See [Observability](#observability).
- **Tests and CI:** unit tests, HTTP end-to-end tests that run without Docker, and integration tests against real Postgres and Redis via Testcontainers. GitHub Actions runs type-check, lint, all test suites, the contract check and a Docker image build.
- **Docker:** a multi-stage `Dockerfile` and a `compose.yaml` that starts Postgres, Redis, a migration step, the API and Jaeger.

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node 22, TypeScript |
| Framework | NestJS 11 (Express) |
| Database | PostgreSQL 17, Prisma 7 (`@prisma/adapter-pg`) |
| Cache and throttling | Redis 7 (`ioredis`), `@nestjs/throttler` |
| Auth | `@nestjs/jwt`, Passport JWT, RS256, bcrypt |
| Validation | `class-validator`, `class-transformer`, Zod (env) |
| API docs | `@nestjs/swagger` (OpenAPI) |
| Observability | Pino, `prom-client`, OpenTelemetry, Jaeger |
| Testing | Jest, Supertest, Testcontainers |
| Package manager | pnpm 12 |

## Getting started

### Prerequisites

- Node 22+ and pnpm 12+
- PostgreSQL (or Docker)
- Redis is optional locally; without `REDIS_URL`, caching and throttling use in-memory stores

### Install

```bash
pnpm install
```

`postinstall` runs `prisma generate`, which writes the client to `generated/prisma`.

### Environment and keys

```bash
cp .env.example .env
pnpm keys:generate
```

`keys:generate` prints a fresh 2048-bit RSA key pair as base64-encoded PEM. Paste `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY` into this project's `.env`, and `JWT_PUBLIC_KEY` only into `../frontend/.env`. The private key signs and never leaves the backend; the frontend proxy only verifies. Rotating the pair signs every existing session out.

Set `DATABASE_URL` to your PostgreSQL instance. `docker compose up -d db redis` starts Postgres on `127.0.0.1:5433` and Redis on `127.0.0.1:6380`, which is what `.env.example` points at; the ports stay clear of another Postgres on 5432.

### Migrate and seed

Migrations are committed in `prisma/migrations`:

```bash
pnpm exec prisma migrate dev
pnpm db:seed
```

The seed creates `admin@example.com` / `password123` and 20 member accounts.

### Run

```bash
pnpm start:dev
```

- API: `http://localhost:5400/api`
- Swagger UI: `http://localhost:5400/api/docs`
- Metrics: `http://localhost:6060/metrics`
- Readiness: `http://localhost:6060/ready`

### With Docker

```bash
docker compose up --build
docker compose run --rm --entrypoint pnpm migrate db:seed
```

Compose starts Postgres and Redis, runs `prisma migrate deploy` on the committed migrations, then boots the API and Jaeger (UI on `http://localhost:16686`). It reads `.env` for the JWT keys.

## Architecture

```
client ──HTTP :5400/api──► RequestID ─► Metrics ─► Pino ─► Throttler (Redis)
                                                             │
                                               JwtAuthGuard + RolesGuard
                                               (src/common/security)
                                                             │
                                         ValidationPipe + ParseUUIDPipe (422)
                                                             │
                                         Controller ─► Service ─► Repo ─► Prisma ─► PostgreSQL
                                                          │
                                                          └──► CacheService ─► Redis
                                                                (stats invalidation, revoked tokens)

admin ──HTTP 127.0.0.1:6060──► /metrics (Prometheus) · /ready (Postgres + Redis)
traces ─OTLP HTTP────────────► Jaeger (:16686)
```

### Trade-offs

- **Acyclic shared security (`common/security`):** Guards, decorators, and `AuthUser`/`JwtPayload` live in `common/security` rather than `modules/core/auth`, so feature modules never import each other for auth. ESLint enforces one-way module imports mechanically via `no-restricted-imports`.
- **Isolated admin port (`ADMIN_PORT=6060`):** Prometheus `/metrics` and live `/ready` probes run on a separate HTTP server bound to `127.0.0.1` in Compose, keeping public `GET /api/health` static and its OpenAPI shape stable while never exposing internal metrics publicly.
- **Versioned O(1) cache invalidation:** `StatsService` keys include a monotonic counter (`stats:users:version`) incremented on user creation and deletion. This avoids `KEYS *` / `SCAN` sweeps in Redis while keeping invalidation immediate.
- **Optional Redis in local/unit tests:** `CacheService` and `RedisThrottlerStorage` use `ioredis` (with an atomic Lua increment script for distributed throttling) when `REDIS_URL` is set, and fall back to in-memory maps when unset so unit and HTTP E2E suites run without Docker.

## Observability

| What | Where |
| --- | --- |
| Request ID | Every response carries `X-Request-ID`. Safe caller IDs are echoed; otherwise a UUIDv4 is generated. |
| Access log | Structured Pino logs (`pino-pretty` in dev, JSON in prod) with `req.id`, method, path, status, redacted auth headers, and `trace_id` when tracing is active. |
| Metrics | Prometheus exposition at `http://localhost:6060/metrics` (`http_server_requests_total`, `http_server_request_duration_seconds`, and Node runtime collectors) labeled by matched route pattern. |
| Readiness | Live dependency check at `http://localhost:6060/ready` verifying PostgreSQL (`SELECT 1`) and Redis (`PING`, when configured). |
| Traces | OpenTelemetry spans for HTTP, Express, and `pg` queries preloaded via `src/instrument.ts`, exported when `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is set (Jaeger at `http://localhost:16686` in Compose). |

## Environment

| Name | Purpose |
| --- | --- |
| `NODE_ENV` | Runtime mode (`development`, `production`, `test`) |
| `DATABASE_URL` | PostgreSQL connection string (required) |
| `REDIS_URL` | Redis connection for caching and throttling; in-memory fallback when unset |
| `JWT_PRIVATE_KEY` | Base64-encoded PEM private key that signs tokens (required) |
| `JWT_PUBLIC_KEY` | Base64-encoded PEM public key that verifies tokens (required) |
| `PORT` | Public API port |
| `ADMIN_PORT` | Admin server port for metrics and readiness; must differ from `PORT` |
| `FRONTEND_URL` | Allowed frontend origin |
| `THROTTLE_LIMIT` | Global requests per minute per client |
| `OTEL_SERVICE_NAME` | Service name on exported traces |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | OTLP HTTP endpoint for traces; tracing export is off when unset |

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm start:dev` | Run the API in watch mode |
| `pnpm start:debug` | Run in watch mode with the debugger attached |
| `pnpm start` | Run the API once |
| `pnpm build` | Compile to `dist/` |
| `pnpm start:prod` | Run the compiled build |
| `pnpm keys:generate` | Generate an RS256 key pair |
| `pnpm db:seed` | Seed the database |
| `pnpm openapi` | Regenerate `openapi.json` |
| `pnpm openapi:check` | Fail if `openapi.json` is out of date |
| `pnpm type-check` | Type-check without emitting |
| `pnpm lint` | Lint `src`, `test` and `scripts` |
| `pnpm format` | Format with Prettier |
| `pnpm test` | Unit tests |
| `pnpm test:watch` | Unit tests in watch mode |
| `pnpm test:cov` | Unit tests with coverage |
| `pnpm test:debug` | Unit tests under the Node inspector |
| `pnpm test:e2e` | HTTP end-to-end tests (no Docker needed) |
| `pnpm test:integration` | Integration tests against Postgres and Redis via Testcontainers |
| `pnpm bench` | Build and run the HTTP benchmark |

## Benchmark

Measured locally on Node `v22.19.0` (Windows, single host running client + compiled `dist/` Nest HTTP pipeline, 20 concurrent workers, RS256 verification enabled on authenticated routes) via `pnpm bench`:

| Endpoint | Requests | Throughput | p50 | p95 | p99 | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /api/health` | 1,000 | 176 req/s | 88.3 ms | 278.3 ms | 550.2 ms | Unauthenticated, full middleware + metrics + envelope |
| `GET /api/users?limit=20&offset=0` | 500 | 139 req/s | 134.2 ms | 198.6 ms | 224.8 ms | RS256 JWT + `RolesGuard` + `PageQueryDto` validation |
| `GET /api/stats/users/series?period=day` | 500 | 141 req/s | 130.1 ms | 247.3 ms | 280.6 ms | **1 repository read** across all 500 requests (99.8% cache hit rate) |

These figures predate token revocation, which adds a cache lookup to every authenticated request. Re-run with `pnpm bench`.

## Conventions

Controller → service → repository → Prisma, acyclic `common/security`, and DTOs as the validation and OpenAPI source. After changing a DTO or route, run `pnpm openapi` here, then `pnpm contract` in `../frontend` to regenerate its typed contract.
